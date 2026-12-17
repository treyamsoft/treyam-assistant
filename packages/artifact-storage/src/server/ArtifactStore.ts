// oxlint-disable effecttsgo/node-builtin-import -- sha256 of an in-memory buffer is a synchronous helper
import * as NodeCrypto from "node:crypto";

import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { StorageBackendKind } from "../shared/definition.ts";

export const ArtifactStorageFailure = Schema.Literals([
  "invalid-path",
  "not-found",
  "unauthenticated",
  "forbidden",
  "rate-limited",
  "failed",
]);
export type ArtifactStorageFailure = typeof ArtifactStorageFailure.Type;

export class ArtifactStorageError extends Schema.TaggedError<ArtifactStorageError>()(
  "ArtifactStorageError",
  {
    backend: Schema.String,
    operation: Schema.String,
    reason: ArtifactStorageFailure,
    status: Schema.NullOr(Schema.Int),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `${this.backend} ${this.operation} failed: ${this.detail}`;
  }
}

export interface StoredArtifact {
  /** Opaque handle the backend reads back with: an object key or a Drive file id. */
  readonly ref: string;
  readonly sizeBytes: number;
  /** Lowercase hex. */
  readonly sha256: string;
}

export interface PutArtifactInput {
  /** Project-relative path such as `/notes/plan.md`; see {@link normalizeArtifactPath}. */
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
  /** Overwrite this earlier object in place (Drive keeps it as a revision) instead of adding one. */
  readonly existingRef?: string;
}

/** One project's view of one storage backend. Rows in `library_files` keep the returned refs. */
export interface ArtifactStore {
  readonly kind: StorageBackendKind;
  readonly put: (input: PutArtifactInput) => Effect.Effect<StoredArtifact, ArtifactStorageError>;
  readonly get: (ref: string) => Effect.Effect<Uint8Array, ArtifactStorageError>;
  /** Removing a ref that is already gone succeeds. Drive moves the file to its trash. */
  readonly remove: (ref: string) => Effect.Effect<void, ArtifactStorageError>;
}

const MAX_PATH_LENGTH = 1024;

/**
 * `/a/b.md` form with no empty, `.` or `..` segments and no control characters, or `undefined`.
 * Every backend maps this path onto its own namespace, so it must never escape the project.
 */
export function normalizeArtifactPath(path: string): string | undefined {
  if (!path.startsWith("/") || path.length > MAX_PATH_LENGTH) return undefined;
  if (/[\u0000-\u001f\u007f\\]/u.test(path)) return undefined;
  const segments = path.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return undefined;
  }
  return `/${segments.join("/")}`;
}

export const sha256Hex = (bytes: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

export const failureForStatus = (status: number): ArtifactStorageFailure =>
  status === 401
    ? "unauthenticated"
    : status === 403
      ? "forbidden"
      : status === 404
        ? "not-found"
        : status === 429
          ? "rate-limited"
          : "failed";
