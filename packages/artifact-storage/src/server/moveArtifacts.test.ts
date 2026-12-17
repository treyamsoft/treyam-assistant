import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as HubDiskStore from "./HubDiskStore.ts";
import { moveArtifacts } from "./moveArtifacts.ts";

it.layer(NodeServices.layer)("moveArtifacts", (it) => {
  it.effect("removes the old copy only after the new ref is committed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const from = yield* HubDiskStore.make({
        root: yield* fs.makeTempDirectoryScoped(),
        projectId: "p1",
      });
      const to = yield* HubDiskStore.make({
        root: yield* fs.makeTempDirectoryScoped(),
        projectId: "p1",
      });
      const put = (path: string) =>
        from.put({ path, bytes: new TextEncoder().encode(path), contentType: "text/plain" });
      const a = yield* put("/a.md");
      const b = yield* put("/b.md");
      const files = [
        { path: "/a.md", ref: a.ref, contentType: "text/plain" },
        { path: "/b.md", ref: b.ref, contentType: "text/plain" },
        { path: "/gone.md", ref: "p1/gone.md", contentType: "text/plain" },
      ];

      const results = yield* moveArtifacts({
        from,
        to,
        files,
        commit: (file) =>
          file.path === "/b.md" ? Effect.fail("row update failed" as const) : Effect.void,
      });

      assert.deepStrictEqual(
        results.map((result) => [result.file.path, result._tag]),
        [
          ["/a.md", "Moved"],
          ["/b.md", "Failed"],
          ["/gone.md", "Failed"],
        ],
      );
      assert.strictEqual(new TextDecoder().decode(yield* to.get(a.ref)), "/a.md");
      assert.strictEqual((yield* Effect.flip(from.get(a.ref))).reason, "not-found");
      // A failed commit keeps the old copy and drops the half-made new one.
      assert.strictEqual(new TextDecoder().decode(yield* from.get(b.ref)), "/b.md");
      assert.strictEqual((yield* Effect.flip(to.get(b.ref))).reason, "not-found");
    }),
  );
});
