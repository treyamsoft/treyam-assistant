// oxlint-disable effecttsgo/node-builtin-import -- a multipart boundary is a synchronous helper
import * as NodeCrypto from "node:crypto";

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  type ArtifactStore,
  ArtifactStorageError,
  failureForStatus,
  normalizeArtifactPath,
  sha256Hex,
} from "./ArtifactStore.ts";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const TIMEOUT = Duration.minutes(2);
const DRIVE_ID = /^[\w-]{10,200}$/u;

/** Yields a current OAuth access token; see `GoogleDriveOAuth.makeAccessTokenSource`. */
export type AccessToken = Effect.Effect<Redacted.Redacted<string>, ArtifactStorageError>;

const FileId = Schema.Struct({ id: Schema.String });
const FileList = Schema.Struct({ files: Schema.Array(FileId) });
const decodeFileId = Schema.decodeUnknownEffect(Schema.fromJsonString(FileId));
const decodeFileList = Schema.decodeUnknownEffect(Schema.fromJsonString(FileList));

const fail = (
  operation: string,
  fields: Pick<ArtifactStorageError, "reason" | "status" | "detail"> & { cause?: unknown },
) => new ArtifactStorageError({ backend: "google_drive", operation, ...fields });

/** Drive's `q` language quotes strings with `'` and escapes with `\`. */
const quote = (value: string) => `'${value.replace(/[\\']/gu, (c) => `\\${c}`)}'`;

const multipart = (metadata: unknown, bytes: Uint8Array, contentType: string) => {
  const boundary = `treyam-${NodeCrypto.randomUUID()}`;
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.byteLength + bytes.byteLength + tail.byteLength);
  body.set(head, 0);
  body.set(bytes, head.byteLength);
  body.set(tail, head.byteLength + bytes.byteLength);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
};

const makeClient = Effect.fn("GoogleDriveStore.makeClient")(function* (accessToken: AccessToken) {
  const httpClient = yield* HttpClient.HttpClient;
  return Effect.fn("GoogleDrive.call")(function* (
    operation: string,
    build: HttpClientRequest.HttpClientRequest,
    okStatuses: ReadonlyArray<number> = [],
  ) {
    const token = yield* accessToken;
    const response = yield* httpClient
      .execute(build.pipe(HttpClientRequest.bearerToken(Redacted.value(token))))
      .pipe(
        // Drive queries hold file names; keep them out of client spans.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeout(TIMEOUT),
        Effect.mapError((cause) =>
          fail(operation, {
            reason: "failed",
            status: null,
            detail: "Could not reach Google Drive.",
            cause,
          }),
        ),
      );
    if ((response.status >= 200 && response.status < 300) || okStatuses.includes(response.status)) {
      return response;
    }
    const reason = failureForStatus(response.status);
    return yield* fail(operation, {
      reason,
      status: response.status,
      detail:
        reason === "unauthenticated"
          ? "Google Drive access expired. Connect Google Drive again."
          : reason === "forbidden"
            ? "Google Drive refused access. TREYAM can only use files it created."
            : reason === "not-found"
              ? "That file is no longer in Google Drive."
              : `Google Drive answered HTTP ${response.status}.`,
    });
  });
});

const readId = (operation: string, text: Effect.Effect<string, HttpClientError.HttpClientError>) =>
  text.pipe(
    Effect.flatMap(decodeFileId),
    Effect.map((file) => file.id),
    Effect.mapError((cause) =>
      fail(operation, {
        reason: "failed",
        status: 200,
        detail: "Unexpected Drive response.",
        cause,
      }),
    ),
  );

const findOrCreateFolder = Effect.fn("GoogleDriveStore.findOrCreateFolder")(function* (
  call: Effect.Success<ReturnType<typeof makeClient>>,
  input: {
    readonly name: string;
    readonly parentId: string;
    readonly appProperties?: Readonly<Record<string, string>>;
  },
) {
  const filters = [
    `mimeType = ${quote(FOLDER_MIME)}`,
    "trashed = false",
    `${quote(input.parentId)} in parents`,
    ...Object.entries(input.appProperties ?? {}).map(
      ([key, value]) => `appProperties has { key=${quote(key)} and value=${quote(value)} }`,
    ),
  ];
  if (input.appProperties === undefined) filters.push(`name = ${quote(input.name)}`);
  const found = yield* call(
    "find folder",
    HttpClientRequest.get(`${API}/files`).pipe(
      HttpClientRequest.setUrlParams({
        q: filters.join(" and "),
        fields: "files(id)",
        pageSize: "1",
        spaces: "drive",
      }),
    ),
  );
  const existing = yield* found.text.pipe(
    Effect.flatMap(decodeFileList),
    Effect.mapError((cause) =>
      fail("find folder", {
        reason: "failed",
        status: 200,
        detail: "Unexpected Drive response.",
        cause,
      }),
    ),
  );
  if (existing.files[0] !== undefined) return existing.files[0].id;
  const created = yield* call(
    "create folder",
    HttpClientRequest.post(`${API}/files`).pipe(
      HttpClientRequest.setUrlParams({ fields: "id" }),
      HttpClientRequest.bodyJsonUnsafe({
        name: input.name,
        mimeType: FOLDER_MIME,
        parents: [input.parentId],
        ...(input.appProperties === undefined ? {} : { appProperties: input.appProperties }),
      }),
    ),
  );
  return yield* readId("create folder", created.text);
});

/**
 * The project's folder, `My Drive/TREYAM/<project name>`, found by project id so a renamed
 * folder is still found. Store the returned id as the project's `folderId`.
 */
export const ensureProjectFolder = Effect.fn("GoogleDriveStore.ensureProjectFolder")(
  function* (input: {
    readonly accessToken: AccessToken;
    readonly projectId: string;
    readonly projectName: string;
  }) {
    const call = yield* makeClient(input.accessToken);
    const rootId = yield* findOrCreateFolder(call, {
      name: "TREYAM",
      parentId: "root",
      appProperties: { treyamRoot: "1" },
    });
    return yield* findOrCreateFolder(call, {
      name: input.projectName,
      parentId: rootId,
      appProperties: { treyamProjectId: input.projectId },
    });
  },
);

/**
 * Library files under the project's Drive folder, mirroring their path as subfolders so they
 * read naturally in Drive. Refs are Drive file ids, so renames and moves in Drive keep working.
 */
export const make = Effect.fn("GoogleDriveStore.make")(function* (input: {
  readonly accessToken: AccessToken;
  readonly folderId: string;
}) {
  const call = yield* makeClient(input.accessToken);
  const folderIds = new Map<string, string>([["", input.folderId]]);
  const folderLock = yield* Semaphore.make(1);

  // One at a time, so two uploads into a new folder do not create it twice.
  const folderFor = Effect.fn("GoogleDriveStore.folderFor")(function* (
    directory: ReadonlyArray<string>,
  ) {
    let parentId = input.folderId;
    for (let depth = 1; depth <= directory.length; depth++) {
      const key = directory.slice(0, depth).join("/");
      const known = folderIds.get(key);
      if (known !== undefined) {
        parentId = known;
        continue;
      }
      parentId = yield* findOrCreateFolder(call, { name: directory[depth - 1]!, parentId });
      folderIds.set(key, parentId);
    }
    return parentId;
  }, folderLock.withPermits(1));

  const refusedRef = (operation: string, ref: string) =>
    fail(operation, {
      reason: "invalid-path",
      status: null,
      detail: `'${ref}' is not a Drive file id.`,
    });

  const put: ArtifactStore["put"] = Effect.fn("GoogleDriveStore.put")(function* (artifact) {
    const normalized = normalizeArtifactPath(artifact.path);
    if (normalized === undefined) {
      return yield* fail("put", {
        reason: "invalid-path",
        status: null,
        detail: `'${artifact.path}' is not a valid library path.`,
      });
    }
    const segments = normalized.slice(1).split("/");
    const name = segments.at(-1)!;
    const metadata = { name, appProperties: { treyamPath: normalized } };
    let ref: string;
    if (artifact.existingRef !== undefined) {
      if (!DRIVE_ID.test(artifact.existingRef))
        return yield* refusedRef("put", artifact.existingRef);
      const upload = multipart(metadata, artifact.bytes, artifact.contentType);
      const response = yield* call(
        "update file",
        HttpClientRequest.patch(`${UPLOAD_API}/files/${artifact.existingRef}`).pipe(
          HttpClientRequest.setUrlParams({ uploadType: "multipart", fields: "id" }),
          HttpClientRequest.bodyUint8Array(upload.body, upload.contentType),
        ),
      );
      ref = yield* readId("update file", response.text);
    } else {
      const parentId = yield* folderFor(segments.slice(0, -1));
      const upload = multipart(
        { ...metadata, parents: [parentId] },
        artifact.bytes,
        artifact.contentType,
      );
      const response = yield* call(
        "upload file",
        HttpClientRequest.post(`${UPLOAD_API}/files`).pipe(
          HttpClientRequest.setUrlParams({ uploadType: "multipart", fields: "id" }),
          HttpClientRequest.bodyUint8Array(upload.body, upload.contentType),
        ),
      );
      ref = yield* readId("upload file", response.text);
    }
    return { ref, sizeBytes: artifact.bytes.byteLength, sha256: sha256Hex(artifact.bytes) };
  });

  const get: ArtifactStore["get"] = Effect.fn("GoogleDriveStore.get")(function* (ref) {
    if (!DRIVE_ID.test(ref)) return yield* refusedRef("get", ref);
    const response = yield* call(
      "download file",
      HttpClientRequest.get(`${API}/files/${ref}`).pipe(
        HttpClientRequest.setUrlParams({ alt: "media" }),
      ),
    );
    const body = yield* response.arrayBuffer.pipe(
      Effect.mapError((cause) =>
        fail("download file", {
          reason: "failed",
          status: 200,
          detail: "Download was cut off.",
          cause,
        }),
      ),
    );
    return new Uint8Array(body);
  });

  // Trash rather than delete: the user can still restore it from Drive for 30 days.
  const remove: ArtifactStore["remove"] = Effect.fn("GoogleDriveStore.remove")(function* (ref) {
    if (!DRIVE_ID.test(ref)) return yield* refusedRef("remove", ref);
    yield* call(
      "trash file",
      HttpClientRequest.patch(`${API}/files/${ref}`).pipe(
        HttpClientRequest.setUrlParams({ fields: "id" }),
        HttpClientRequest.bodyJsonUnsafe({ trashed: true }),
      ),
      [404],
    );
  });

  return { kind: "google_drive", put, get, remove } satisfies ArtifactStore;
});
