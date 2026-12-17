// oxlint-disable effecttsgo/node-builtin-import -- a unique temporary file name is a synchronous helper
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";

import {
  type ArtifactStore,
  ArtifactStorageError,
  normalizeArtifactPath,
  sha256Hex,
} from "./ArtifactStore.ts";

/**
 * The Hub's default store: `<root>/<projectId>/<path>`. Refs are `<projectId>/<path>`, so a ref
 * from another project, or one that climbs out of the root, is refused rather than read.
 */
export const make = Effect.fn("HubDiskStore.make")(function* (input: {
  readonly root: string;
  readonly projectId: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectPrefix = `${input.projectId}/`;

  const fail = (operation: string, detail: string, cause?: unknown) =>
    new ArtifactStorageError({
      backend: "hub",
      operation,
      reason: "invalid-path",
      status: null,
      detail,
      ...(cause === undefined ? {} : { cause }),
    });
  const fromPlatform = (operation: string) => (cause: PlatformError.PlatformError) =>
    new ArtifactStorageError({
      backend: "hub",
      operation,
      reason: cause.reason._tag === "NotFound" ? "not-found" : "failed",
      status: null,
      detail: cause.message,
      cause,
    });

  const fileForRef = (
    operation: string,
    ref: string,
  ): Effect.Effect<string, ArtifactStorageError> => {
    const relative = ref.startsWith(projectPrefix) ? ref.slice(projectPrefix.length - 1) : "";
    const normalized = normalizeArtifactPath(relative);
    return normalized === undefined
      ? Effect.fail(fail(operation, `'${ref}' is not a file of project ${input.projectId}.`))
      : Effect.succeed(path.join(input.root, input.projectId, ...normalized.slice(1).split("/")));
  };

  const put: ArtifactStore["put"] = Effect.fn("HubDiskStore.put")(
    function* (artifact) {
      const normalized = normalizeArtifactPath(artifact.path);
      if (normalized === undefined) {
        return yield* fail("put", `'${artifact.path}' is not a valid library path.`);
      }
      const ref = `${input.projectId}${normalized}`;
      const file = yield* fileForRef("put", ref);
      // Write beside the target and rename, so a reader never sees half a file.
      const temporary = `${file}.${NodeCrypto.randomUUID()}.partial`;
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFile(temporary, artifact.bytes);
      yield* fs
        .rename(temporary, file)
        .pipe(Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)));
      return { ref, sizeBytes: artifact.bytes.byteLength, sha256: sha256Hex(artifact.bytes) };
    },
    Effect.catchTags({ PlatformError: (cause) => Effect.fail(fromPlatform("put")(cause)) }),
  );

  const get: ArtifactStore["get"] = (ref) =>
    fileForRef("get", ref).pipe(
      Effect.flatMap((file) => fs.readFile(file).pipe(Effect.mapError(fromPlatform("get")))),
      Effect.withSpan("HubDiskStore.get"),
    );

  const remove: ArtifactStore["remove"] = (ref) =>
    fileForRef("remove", ref).pipe(
      Effect.flatMap((file) =>
        fs.remove(file, { force: true }).pipe(Effect.mapError(fromPlatform("remove"))),
      ),
      Effect.withSpan("HubDiskStore.remove"),
    );

  return { kind: "hub", put, get, remove } satisfies ArtifactStore;
});
