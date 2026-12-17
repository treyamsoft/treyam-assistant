import * as Schema from "effect/Schema";

/**
 * Where a project's library files and memory documents live. `hub` is the Hub's own store (a
 * directory on the Hub host); `s3` is any S3-compatible bucket the user brings (AWS S3,
 * Cloudflare R2, Backblaze B2, MinIO, Wasabi); `google_drive` is a folder in the user's Drive.
 */
export const StorageBackendKind = Schema.Literals(["hub", "s3", "google_drive"]);
export type StorageBackendKind = typeof StorageBackendKind.Type;

export const HubStorageConfig = Schema.Struct({
  kind: Schema.Literal("hub"),
  root: Schema.String,
});
export type HubStorageConfig = typeof HubStorageConfig.Type;

export const S3StorageConfig = Schema.Struct({
  kind: Schema.Literal("s3"),
  /** e.g. `https://s3.eu-west-1.amazonaws.com` or `https://<account>.r2.cloudflarestorage.com`. */
  endpoint: Schema.String,
  /** `auto` for R2. */
  region: Schema.String,
  bucket: Schema.String,
  /** Prepended to every key, so several Hubs or apps can share one bucket. */
  prefix: Schema.optionalKey(Schema.String),
  accessKeyId: Schema.String,
  secretAccessKey: Schema.RedactedFromValue(Schema.String),
});
export type S3StorageConfig = typeof S3StorageConfig.Type;

export const GoogleDriveStorageConfig = Schema.Struct({
  kind: Schema.Literal("google_drive"),
  /** The project's folder, created by `GoogleDriveStore.ensureProjectFolder`. */
  folderId: Schema.String,
});
export type GoogleDriveStorageConfig = typeof GoogleDriveStorageConfig.Type;

export const StorageBackendConfig = Schema.Union([
  HubStorageConfig,
  S3StorageConfig,
  GoogleDriveStorageConfig,
]);
export type StorageBackendConfig = typeof StorageBackendConfig.Type;

export const STORAGE_BACKEND_LABELS: Record<StorageBackendKind, string> = {
  hub: "TREYAM Hub",
  s3: "S3-compatible bucket",
  google_drive: "Google Drive",
};
