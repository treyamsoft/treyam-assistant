import * as Effect from "effect/Effect";

import type { ArtifactStorageError, ArtifactStore, StoredArtifact } from "./ArtifactStore.ts";

export interface ArtifactToMove {
  readonly path: string;
  readonly ref: string;
  readonly contentType: string;
}

export type MoveResult<E> =
  | { readonly _tag: "Moved"; readonly file: ArtifactToMove; readonly stored: StoredArtifact }
  | {
      readonly _tag: "Failed";
      readonly file: ArtifactToMove;
      readonly error: ArtifactStorageError | E;
    };

/**
 * Moves files to another backend when a project switches storage. Each file is copied, then
 * `commit` records the new ref (the `library_files` row), and only then is the old copy removed,
 * so a crash at any point leaves every file readable from one of the two backends. A file that
 * fails stays where it was and is reported; the rest carry on.
 */
export const moveArtifacts = Effect.fn("moveArtifacts")(function* <E>(input: {
  readonly from: ArtifactStore;
  readonly to: ArtifactStore;
  readonly files: ReadonlyArray<ArtifactToMove>;
  readonly commit: (file: ArtifactToMove, stored: StoredArtifact) => Effect.Effect<void, E>;
}) {
  const moveOne = Effect.fn("moveArtifacts.one")(function* (file: ArtifactToMove) {
    const bytes = yield* input.from.get(file.ref);
    const stored = yield* input.to.put({ path: file.path, bytes, contentType: file.contentType });
    yield* input
      .commit(file, stored)
      .pipe(Effect.tapError(() => input.to.remove(stored.ref).pipe(Effect.ignore)));
    // The new copy is committed; a leftover old copy wastes space but loses nothing.
    yield* input.from.remove(file.ref).pipe(Effect.ignore);
    return stored;
  });
  return yield* Effect.forEach(
    input.files,
    (file) =>
      moveOne(file).pipe(
        Effect.match({
          onSuccess: (stored): MoveResult<E> => ({ _tag: "Moved", file, stored }),
          onFailure: (error): MoveResult<E> => ({ _tag: "Failed", file, error }),
        }),
      ),
    { concurrency: 4 },
  );
});
