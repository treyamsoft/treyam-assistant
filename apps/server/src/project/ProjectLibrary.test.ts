import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@treyam/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectLibrary from "./ProjectLibrary.ts";

/** An S3 bucket in memory, keyed by request path. `failPutsAfter` refuses later uploads. */
const bucket = { objects: new Map<string, Uint8Array>(), failPutsAfter: Infinity };
const fakeS3 = HttpClient.make((request) =>
  Effect.sync(() => {
    const key = decodeURIComponent(new URL(request.url).pathname);
    const respond = (status: number, body?: Uint8Array) =>
      HttpClientResponse.fromWeb(request, new Response(body?.slice() ?? null, { status }));
    if (request.method === "PUT") {
      if (bucket.failPutsAfter-- <= 0) return respond(500);
      bucket.objects.set(
        key,
        request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array(),
      );
      return respond(200);
    }
    if (request.method === "DELETE") {
      bucket.objects.delete(key);
      return respond(204);
    }
    const object = bucket.objects.get(key);
    return object === undefined ? respond(404) : respond(200, object);
  }),
);

const layer = ProjectLibrary.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "treyam-project-library-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeS3)),
);

const s3 = (accessKeyId: string) =>
  ({
    kind: "s3",
    endpoint: "https://s3.example.test",
    region: "auto",
    bucket: "library",
    accessKeyId,
    secretAccessKey: Redacted.make("secret"),
  }) as const;

const text = (value: string) => new TextEncoder().encode(value);
const decoded = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("ProjectLibrary", () => {
  it.layer(layer)((it) => {
    it.effect("keeps files per project on this device by default", () =>
      Effect.gen(function* () {
        const library = yield* ProjectLibrary.ProjectLibrary;
        const a = ProjectId.make("library-a");
        const b = ProjectId.make("library-b");
        const saved = yield* library.save(a, { path: "reports/Q3 plan.md", bytes: text("v1") });
        expect(saved).toMatchObject({
          path: "/reports/Q3 plan.md",
          contentType: "text/markdown",
          sizeBytes: 2,
          storage: "local",
        });
        yield* library.save(a, { path: "/reports/Q3 plan.md", bytes: text("v2") });
        expect(decoded((yield* library.read(a, "/reports/Q3 plan.md")).bytes)).toBe("v2");
        expect(yield* library.list(b, {})).toEqual([]);
        expect((yield* library.list(a, { prefix: "/reports/" })).map((file) => file.path)).toEqual([
          "/reports/Q3 plan.md",
        ]);

        for (const bad of ["../escape.md", "/a/b:c.md", "/trailing. ", "/a//b"]) {
          const error = yield* Effect.flip(library.save(a, { path: bad, bytes: text("x") }));
          expect(error._tag === "ProjectLibraryError" && error.reason).toBe("invalid_path");
        }

        yield* library.remove(a, "/reports/Q3 plan.md");
        const gone = yield* Effect.flip(library.read(a, "/reports/Q3 plan.md"));
        expect(gone._tag === "ProjectLibraryError" && gone.reason).toBe("not_found");
      }),
    );

    it.effect("moves every file when storage changes, or none if one fails", () =>
      Effect.gen(function* () {
        const library = yield* ProjectLibrary.ProjectLibrary;
        const project = ProjectId.make("library-move");
        yield* library.save(project, { path: "/a.md", bytes: text("a") });
        yield* library.save(project, { path: "/b.md", bytes: text("b") });

        bucket.failPutsAfter = 1;
        const refused = yield* Effect.flip(library.setStorage(project, s3("key-1"), "Move"));
        expect(refused._tag === "ProjectLibraryError" && refused.reason).toBe(
          "storage_unreachable",
        );
        expect(bucket.objects.size).toBe(0);
        expect((yield* library.storage(project)).kind).toBe("local");
        expect(decoded((yield* library.read(project, "/a.md")).bytes)).toBe("a");

        bucket.failPutsAfter = Infinity;
        const switched = yield* library.setStorage(project, s3("key-1"), "Move");
        expect(switched).toEqual({
          moved: 2,
          storage: { kind: "s3", location: "https://s3.example.test/library/" },
        });
        expect(bucket.objects.size).toBe(2);
        expect((yield* library.list(project, {})).map((file) => file.storage)).toEqual([
          "s3",
          "s3",
        ]);
        expect(decoded((yield* library.read(project, "/b.md")).bytes)).toBe("b");

        // New keys for the same bucket only replace the credentials.
        expect((yield* library.setStorage(project, s3("key-2"), "Move")).moved).toBe(0);
        expect(decoded((yield* library.read(project, "/a.md")).bytes)).toBe("a");

        yield* library.setStorage(project, { kind: "local" }, "Move");
        expect(bucket.objects.size).toBe(0);
        expect(decoded((yield* library.read(project, "/a.md")).bytes)).toBe("a");
      }),
    );
  });
});
