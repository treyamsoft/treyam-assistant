import { normalizeArtifactPath } from "@treyam/artifact-storage/server/ArtifactStore";
import * as GoogleDriveOAuth from "@treyam/artifact-storage/server/GoogleDriveOAuth";
import * as GoogleDriveStore from "@treyam/artifact-storage/server/GoogleDriveStore";
import { makeArtifactStore } from "@treyam/artifact-storage/server/makeArtifactStore";
import type { ProjectId } from "@treyam/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

/** Whole files pass through memory on their way to a backend, so keep them bounded. */
export const LIBRARY_FILE_MAX_BYTES = 50 * 1024 * 1024;
const LIBRARY_FILES_MAX = 5000;
const PATH_MAX_LENGTH = 300;
const PATH_MAX_DEPTH = 10;
// Names every OS can hold, so a library copied to Windows or Drive keeps its paths.
const UNPORTABLE = /[<>:"|?*]|[. ]$/u;

export const LibraryStorageKind = Schema.Literals(["local", "s3", "google_drive"]);
export type LibraryStorageKind = typeof LibraryStorageKind.Type;

const StoredSetting = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("local") }),
  Schema.Struct({
    kind: Schema.Literal("s3"),
    endpoint: Schema.String,
    region: Schema.String,
    bucket: Schema.String,
    prefix: Schema.optionalKey(Schema.String),
    accessKeyId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("google_drive"),
    clientId: Schema.String,
    folderId: Schema.String,
  }),
]);
type StoredSetting = typeof StoredSetting.Type;
const SettingJson = Schema.fromJsonString(StoredSetting);

const StoredSecrets = Schema.fromJsonString(
  Schema.Struct({
    secretAccessKey: Schema.optionalKey(Schema.String),
    clientSecret: Schema.optionalKey(Schema.String),
    refreshToken: Schema.optionalKey(Schema.String),
  }),
);

const IndexEntry = Schema.Struct({
  ref: Schema.String,
  backend: LibraryStorageKind,
  sizeBytes: Schema.Number,
  sha256: Schema.String,
  contentType: Schema.String,
  updatedAt: Schema.String,
  sourceThreadId: Schema.optionalKey(Schema.String),
});
type IndexEntry = typeof IndexEntry.Type;
const IndexJson = Schema.fromJsonString(
  Schema.Struct({ files: Schema.Record(Schema.String, IndexEntry) }),
);
const decodeIndex = Schema.decodeEffect(IndexJson);
const encodeIndex = Schema.encodeEffect(IndexJson);
const decodeSetting = Schema.decodeEffect(SettingJson);
const encodeSetting = Schema.encodeEffect(SettingJson);
const decodeSecrets = Schema.decodeEffect(StoredSecrets);
const encodeSecrets = Schema.encodeEffect(StoredSecrets);

/** What a caller passes to switch storage. Secrets arrive resolved and are kept in the secret store. */
export type LibraryStorageInput =
  | { readonly kind: "local" }
  | {
      readonly kind: "s3";
      readonly endpoint: string;
      readonly region: string;
      readonly bucket: string;
      readonly prefix?: string;
      readonly accessKeyId: string;
      readonly secretAccessKey: Redacted.Redacted<string>;
    }
  | {
      readonly kind: "google_drive";
      readonly clientId: string;
      readonly clientSecret: Redacted.Redacted<string>;
      readonly refreshToken: Redacted.Redacted<string>;
    };

export interface LibraryStorageSummary {
  readonly kind: LibraryStorageKind;
  /** Where files go, with no secrets: a bucket URL, a Drive folder id, or "this device". */
  readonly location: string;
}

export interface LibraryFile {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly contentType: string;
  readonly updatedAt: string;
  readonly storage: LibraryStorageKind;
  readonly sourceThreadId?: string;
}

export class ProjectLibraryError extends Schema.TaggedError<ProjectLibraryError>()(
  "ProjectLibraryError",
  {
    reason: Schema.Literals([
      "invalid_path",
      "not_found",
      "too_large",
      "too_many",
      "storage_refused",
      "storage_unreachable",
    ]),
    message: Schema.String,
  },
) {}

export class ProjectLibraryStorageError extends Schema.TaggedError<ProjectLibraryStorageError>()(
  "ProjectLibraryStorageError",
  { cause: Schema.Defect() },
) {}

type LibraryEffect<A> = Effect.Effect<A, ProjectLibraryError | ProjectLibraryStorageError>;

export class ProjectLibrary extends Context.Service<
  ProjectLibrary,
  {
    readonly list: (
      projectId: ProjectId,
      options: { readonly prefix?: string | undefined },
    ) => LibraryEffect<ReadonlyArray<LibraryFile>>;
    readonly read: (
      projectId: ProjectId,
      path: string,
    ) => LibraryEffect<{ readonly file: LibraryFile; readonly bytes: Uint8Array }>;
    /** Adds the file, or replaces the one at `path` (Drive keeps the old one as a revision). */
    readonly save: (
      projectId: ProjectId,
      input: {
        readonly path: string;
        readonly bytes: Uint8Array;
        readonly contentType?: string | undefined;
        readonly sourceThreadId?: string | undefined;
      },
    ) => LibraryEffect<LibraryFile>;
    readonly remove: (projectId: ProjectId, path: string) => LibraryEffect<void>;
    readonly storage: (projectId: ProjectId) => LibraryEffect<LibraryStorageSummary>;
    /**
     * Copies every file to the new storage, then switches. If any copy fails nothing switches
     * and the copies already made are removed, so the library is never split across two places.
     */
    readonly setStorage: (
      projectId: ProjectId,
      input: LibraryStorageInput,
      projectName: string,
    ) => LibraryEffect<{ readonly storage: LibraryStorageSummary; readonly moved: number }>;
  }
>()("treyam/project/ProjectLibrary") {}

const invalid = (reason: ProjectLibraryError["reason"], message: string) =>
  new ProjectLibraryError({ reason, message });

/** `/a/b.pdf` or `a/b.pdf` to `/a/b.pdf`, or what is wrong with it. */
const normalizeLibraryPath = (raw: string): Effect.Effect<string, ProjectLibraryError> => {
  const trimmed = raw.trim();
  const normalized = normalizeArtifactPath(trimmed.startsWith("/") ? trimmed : `/${trimmed}`);
  const segments = normalized?.slice(1).split("/") ?? [];
  if (
    normalized === undefined ||
    normalized.length > PATH_MAX_LENGTH ||
    segments.length > PATH_MAX_DEPTH ||
    segments.some((segment) => UNPORTABLE.test(segment))
  ) {
    return Effect.fail(
      invalid(
        "invalid_path",
        `"${raw}" is not a library path. Use folders and a file name, such as /reports/q3.pdf, without < > : " | ? * or a trailing dot or space.`,
      ),
    );
  }
  return Effect.succeed(normalized);
};

const CONTENT_TYPES: Record<string, string> = {
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const contentTypeFor = (path: string) =>
  CONTENT_TYPES[path.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";

const summaryOf = (setting: StoredSetting): LibraryStorageSummary => {
  switch (setting.kind) {
    case "local":
      return { kind: "local", location: "this device" };
    case "s3":
      return {
        kind: "s3",
        location: `${setting.endpoint.replace(/\/+$/u, "")}/${setting.bucket}/${setting.prefix ?? ""}`,
      };
    case "google_drive":
      return { kind: "google_drive", location: `Google Drive folder ${setting.folderId}` };
  }
};

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const httpClient = yield* HttpClient.HttpClient;
  const root = path.join(config.stateDir, "project-library");
  // Index updates read, change and rewrite one file; they must not interleave.
  const lock = yield* Semaphore.make(1);
  const encoder = new TextEncoder();

  const local = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError((cause) => new ProjectLibraryStorageError({ cause })));
  const projectKey = (projectId: ProjectId) => encodeURIComponent(projectId);
  const indexFile = (projectId: ProjectId) =>
    path.join(root, "index", `${projectKey(projectId)}.json`);
  const settingFile = (projectId: ProjectId) =>
    path.join(root, "storage", `${projectKey(projectId)}.json`);
  // Secret names allow no path separators, so name them by a hash of the project id.
  const secretName = (projectId: ProjectId) =>
    local(digest.digest(Digest.sha256, encoder.encode(projectId))).pipe(
      Effect.map((bytes) => `project-library-${Hex.encode(bytes).slice(0, 32)}`),
    );

  const writeAtomic = (file: string, text: string) =>
    local(
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
        const temp = `${file}.tmp`;
        yield* fileSystem.writeFileString(temp, text);
        yield* fileSystem.rename(temp, file);
      }),
    );

  const readText = Effect.fn("ProjectLibrary.readText")(function* (file: string) {
    const exists = yield* local(fileSystem.exists(file));
    if (!exists) return Option.none<string>();
    return Option.some(yield* local(fileSystem.readFileString(file)));
  });

  const readIndex = (projectId: ProjectId) =>
    readText(indexFile(projectId)).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed<Record<string, IndexEntry>>({}),
          onSome: (text) =>
            local(decodeIndex(text)).pipe(Effect.map((index) => ({ ...index.files }))),
        }),
      ),
    );
  const writeIndex = (projectId: ProjectId, files: Record<string, IndexEntry>) =>
    encodeIndex({ files }).pipe(
      local,
      Effect.flatMap((text) => writeAtomic(indexFile(projectId), text)),
    );

  const readSetting = (projectId: ProjectId) =>
    readText(settingFile(projectId)).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed<StoredSetting>({ kind: "local" }),
          onSome: (text) => local(decodeSetting(text)),
        }),
      ),
    );

  const readSecrets = Effect.fn("ProjectLibrary.readSecrets")(function* (projectId: ProjectId) {
    const stored = yield* local(secrets.get(yield* secretName(projectId)));
    if (Option.isNone(stored)) return {};
    return yield* local(decodeSecrets(new TextDecoder().decode(stored.value)));
  });

  const fromStorageError = (error: {
    readonly reason: string;
    readonly detail: string;
  }): ProjectLibraryError =>
    error.reason === "not-found"
      ? invalid("not_found", error.detail)
      : error.reason === "failed" || error.reason === "rate-limited"
        ? invalid("storage_unreachable", error.detail)
        : invalid("storage_refused", error.detail);

  const storeFor = Effect.fn("ProjectLibrary.storeFor")(function* (
    projectId: ProjectId,
    setting: StoredSetting,
    secretValues: {
      readonly secretAccessKey?: string;
      readonly clientSecret?: string;
      readonly refreshToken?: string;
    },
  ) {
    const missingSecret = () =>
      invalid(
        "storage_refused",
        "This project's storage credentials are missing. Set the project's library storage again.",
      );
    const backendConfig =
      setting.kind === "local"
        ? ({ kind: "hub", root: path.join(root, "files") } as const)
        : setting.kind === "s3"
          ? secretValues.secretAccessKey === undefined
            ? yield* missingSecret()
            : ({
                ...setting,
                secretAccessKey: Redacted.make(secretValues.secretAccessKey),
              } as const)
          : ({ kind: "google_drive", folderId: setting.folderId } as const);
    const googleAccessToken =
      setting.kind === "google_drive"
        ? secretValues.clientSecret === undefined || secretValues.refreshToken === undefined
          ? yield* missingSecret()
          : yield* GoogleDriveOAuth.makeAccessTokenSource({
              client: {
                clientId: setting.clientId,
                clientSecret: Redacted.make(secretValues.clientSecret),
                redirectUri: "",
              },
              refreshToken: Redacted.make(secretValues.refreshToken),
            })
        : Effect.die("Google Drive is not this project's storage.");
    return yield* makeArtifactStore({
      config: backendConfig,
      projectId: projectKey(projectId),
      googleAccessToken,
    });
  });

  const currentStore = Effect.fn("ProjectLibrary.currentStore")(function* (projectId: ProjectId) {
    const setting = yield* readSetting(projectId);
    const store = yield* storeFor(
      projectId,
      setting,
      setting.kind === "local" ? {} : yield* readSecrets(projectId),
    );
    return { setting, store };
  });

  const toFile = (filePath: string, entry: IndexEntry): LibraryFile => ({
    path: filePath,
    sizeBytes: entry.sizeBytes,
    sha256: entry.sha256,
    contentType: entry.contentType,
    updatedAt: entry.updatedAt,
    storage: entry.backend,
    ...(entry.sourceThreadId === undefined ? {} : { sourceThreadId: entry.sourceThreadId }),
  });

  const provide = <A, E>(
    effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>,
  ) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );

  const list: ProjectLibrary["Service"]["list"] = Effect.fn("ProjectLibrary.list")(
    function* (projectId, options) {
      const prefix =
        options.prefix === undefined ||
        options.prefix.trim() === "" ||
        options.prefix.trim() === "/"
          ? "/"
          : `${yield* normalizeLibraryPath(options.prefix.trim().replace(/\/+$/u, ""))}/`;
      const files = yield* readIndex(projectId);
      return Object.keys(files)
        .filter((filePath) => filePath.startsWith(prefix))
        .toSorted()
        .map((filePath) => toFile(filePath, files[filePath]!));
    },
  );

  const read: ProjectLibrary["Service"]["read"] = Effect.fn("ProjectLibrary.read")(
    function* (projectId, rawPath) {
      const filePath = yield* normalizeLibraryPath(rawPath);
      const entry = (yield* readIndex(projectId))[filePath];
      if (entry === undefined) {
        return yield* invalid(
          "not_found",
          `${filePath} is not in the library. List the library to see what is there.`,
        );
      }
      const { store } = yield* provide(currentStore(projectId));
      const bytes = yield* store.get(entry.ref).pipe(Effect.mapError(fromStorageError));
      return { file: toFile(filePath, entry), bytes };
    },
  );

  const save: ProjectLibrary["Service"]["save"] = Effect.fn("ProjectLibrary.save")(
    function* (projectId, input) {
      const filePath = yield* normalizeLibraryPath(input.path);
      if (input.bytes.byteLength > LIBRARY_FILE_MAX_BYTES) {
        return yield* invalid(
          "too_large",
          `A library file holds at most ${LIBRARY_FILE_MAX_BYTES / 1024 / 1024} MB.`,
        );
      }
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const files = yield* readIndex(projectId);
          const existing = files[filePath];
          if (existing === undefined && Object.keys(files).length >= LIBRARY_FILES_MAX) {
            return yield* invalid(
              "too_many",
              `A project library holds at most ${LIBRARY_FILES_MAX} files. Delete some first.`,
            );
          }
          const { setting, store } = yield* provide(currentStore(projectId));
          const contentType = input.contentType ?? contentTypeFor(filePath);
          const stored = yield* store
            .put({
              path: filePath,
              bytes: input.bytes,
              contentType,
              ...(existing !== undefined && existing.backend === setting.kind
                ? { existingRef: existing.ref }
                : {}),
            })
            .pipe(Effect.mapError(fromStorageError));
          const entry: IndexEntry = {
            ref: stored.ref,
            backend: setting.kind,
            sizeBytes: stored.sizeBytes,
            sha256: stored.sha256,
            contentType,
            updatedAt: DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis)),
            ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
          };
          files[filePath] = entry;
          yield* writeIndex(projectId, files);
          return toFile(filePath, entry);
        }),
      );
    },
  );

  const remove: ProjectLibrary["Service"]["remove"] = Effect.fn("ProjectLibrary.remove")(
    function* (projectId, rawPath) {
      const filePath = yield* normalizeLibraryPath(rawPath);
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const files = yield* readIndex(projectId);
          const entry = files[filePath];
          if (entry === undefined) {
            return yield* invalid("not_found", `${filePath} is not in the library.`);
          }
          const { store } = yield* provide(currentStore(projectId));
          yield* store.remove(entry.ref).pipe(Effect.mapError(fromStorageError));
          delete files[filePath];
          yield* writeIndex(projectId, files);
        }),
      );
    },
  );

  const storage: ProjectLibrary["Service"]["storage"] = (projectId) =>
    readSetting(projectId).pipe(Effect.map(summaryOf), Effect.withSpan("ProjectLibrary.storage"));

  const setStorage: ProjectLibrary["Service"]["setStorage"] = Effect.fn(
    "ProjectLibrary.setStorage",
  )(function* (projectId, input, projectName) {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* provide(currentStore(projectId));
        const nextSecrets =
          input.kind === "s3"
            ? { secretAccessKey: Redacted.value(input.secretAccessKey) }
            : input.kind === "google_drive"
              ? {
                  clientSecret: Redacted.value(input.clientSecret),
                  refreshToken: Redacted.value(input.refreshToken),
                }
              : {};
        const nextSetting: StoredSetting =
          input.kind === "local"
            ? { kind: "local" }
            : input.kind === "s3"
              ? {
                  kind: "s3",
                  endpoint: input.endpoint,
                  region: input.region,
                  bucket: input.bucket,
                  ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
                  accessKeyId: input.accessKeyId,
                }
              : {
                  kind: "google_drive",
                  clientId: input.clientId,
                  folderId: yield* provide(
                    GoogleDriveOAuth.makeAccessTokenSource({
                      client: {
                        clientId: input.clientId,
                        clientSecret: input.clientSecret,
                        redirectUri: "",
                      },
                      refreshToken: input.refreshToken,
                    }).pipe(
                      Effect.flatMap((accessToken) =>
                        GoogleDriveStore.ensureProjectFolder({
                          accessToken,
                          projectId,
                          projectName,
                        }),
                      ),
                    ),
                  ).pipe(Effect.mapError(fromStorageError)),
                };
        const next = yield* provide(storeFor(projectId, nextSetting, nextSecrets));
        const files = yield* readIndex(projectId);
        const previousRefreshToken =
          before.setting.kind === "google_drive"
            ? (yield* readSecrets(projectId)).refreshToken
            : undefined;
        // Same place, new credentials: copying would overwrite each file and then delete it.
        const samePlace =
          before.setting.kind === nextSetting.kind &&
          summaryOf(before.setting).location === summaryOf(nextSetting).location;
        const copied: Array<readonly [string, IndexEntry, IndexEntry]> = [];
        const undo = Effect.forEach(copied, ([, , entry]) =>
          next.remove(entry.ref).pipe(Effect.ignore),
        );
        for (const [filePath, entry] of samePlace ? [] : Object.entries(files)) {
          const moved = yield* Effect.gen(function* () {
            const bytes = yield* before.store.get(entry.ref);
            const stored = yield* next.put({
              path: filePath,
              bytes,
              contentType: entry.contentType,
            });
            return { ...entry, ref: stored.ref, backend: nextSetting.kind } satisfies IndexEntry;
          }).pipe(
            Effect.mapError(fromStorageError),
            Effect.tapError(() => undo),
          );
          copied.push([filePath, entry, moved]);
        }
        // Credentials first: a setting that names secrets it cannot find would lock the library.
        const name = yield* secretName(projectId);
        if (input.kind === "local") {
          yield* local(secrets.remove(name)).pipe(Effect.ignore);
        } else {
          const secretText = yield* local(encodeSecrets(nextSecrets));
          yield* local(secrets.set(name, encoder.encode(secretText)));
        }
        yield* writeAtomic(settingFile(projectId), yield* local(encodeSetting(nextSetting)));
        if (!samePlace) {
          yield* writeIndex(
            projectId,
            Object.fromEntries(copied.map(([filePath, , entry]) => [filePath, entry])),
          );
        }
        // Everything now points at the new storage; old copies only cost space if this fails.
        yield* Effect.forEach(copied, ([, entry]) =>
          before.store.remove(entry.ref).pipe(Effect.ignore),
        );
        if (previousRefreshToken !== undefined && input.kind !== "google_drive") {
          // Leaving Drive: drop the grant so the stored token stops working anywhere.
          yield* provide(GoogleDriveOAuth.revoke(Redacted.make(previousRefreshToken))).pipe(
            Effect.ignore,
          );
        }
        return { storage: summaryOf(nextSetting), moved: copied.length };
      }),
    );
  });

  return ProjectLibrary.of({ list, read, save, remove, storage, setStorage });
});

export const layer = Layer.effect(ProjectLibrary, make);
