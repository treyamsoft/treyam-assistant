import { OrchestratorMcpFailure, type ProjectId, type SecretRef } from "@treyam/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

import * as GoogleDriveConnect from "../../../project/GoogleDriveConnect.ts";
import * as ProjectLibrary from "../../../project/ProjectLibrary.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, resolveProjectId, unavailable } from "../../threadAccess.ts";
import { LibraryToolkit } from "./tools.ts";

const TEXT_READ_MAX_BYTES = 256 * 1024;
// Long enough for a sign-in, short enough that the tool call does not look hung.
const CONSENT_WAIT = Duration.minutes(2);

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const failed = (
  error: ProjectLibrary.ProjectLibraryError | ProjectLibrary.ProjectLibraryStorageError,
) => (error._tag === "ProjectLibraryStorageError" ? unavailable() : invalid(error.message));

/** The caller's project, or the one it names, after checking that it exists here. */
const libraryOf = Effect.fn("mcp.libraryOf")(function* (requested: ProjectId | undefined) {
  const caller = yield* loadCaller();
  const projectId = yield* resolveProjectId(caller, requested);
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) {
    return yield* invalid(`Project "${projectId}" was not found.`);
  }
  return {
    projectId,
    project: project.value,
    thread: caller.caller,
    library: yield* ProjectLibrary.ProjectLibrary,
  };
});

/**
 * A path inside the calling thread's workspace, resolved through symlinks, so a library file
 * can only come from or land in files the thread could already touch.
 */
const workspaceFile = Effect.fn("mcp.library.workspaceFile")(function* (
  context: Effect.Success<ReturnType<typeof libraryOf>>,
  raw: string,
  mustExist: boolean,
) {
  if (context.thread === undefined) {
    return yield* invalid("File paths need a TREYAM thread; pass `content` instead.");
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = context.thread.worktreePath ?? context.project.workspaceRoot;
  const realRoot = yield* fs.realPath(workspace).pipe(Effect.mapError(unavailable));
  const target = path.resolve(workspace, raw);
  const outside = invalid(`${raw} is outside your workspace (${workspace}).`);
  const inside = (candidate: string) =>
    candidate === realRoot || candidate.startsWith(`${realRoot}${path.sep}`);
  const exists = yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false));
  if (!exists) {
    if (mustExist) return yield* invalid(`${raw} does not exist.`);
    const parent = yield* fs
      .realPath(path.dirname(target))
      .pipe(Effect.mapError(() => invalid(`The folder for ${raw} does not exist.`)));
    if (!inside(parent)) return yield* outside;
    return path.join(parent, path.basename(target));
  }
  const real = yield* fs.realPath(target).pipe(Effect.mapError(unavailable));
  if (!inside(real)) return yield* outside;
  return real;
});

const isText = (contentType: string) =>
  contentType.startsWith("text/") || /(?:json|xml|yaml|javascript|svg)/u.test(contentType);

const consumeSecret = Effect.fn("mcp.library.consumeSecret")(function* (
  ref: SecretRef,
  projectId: ProjectId,
) {
  const secretRequests = yield* SecretRequests.SecretRequests;
  const value = yield* secretRequests
    .consume({ ref, projectId })
    .pipe(Effect.mapError((error) => invalid(error.message)));
  return Redacted.make(value);
});

const linkedCallers = { refused: "change this environment's project library" } as const;

export const layer = McpToolAccess.toLayer(LibraryToolkit, {
  treyam_library_list: McpToolAccess.reads(({ projectId, prefix }) =>
    Effect.gen(function* () {
      const { projectId: id, library } = yield* libraryOf(projectId);
      const files = yield* library.list(id, { prefix }).pipe(Effect.mapError(failed));
      const storage = yield* library.storage(id).pipe(Effect.mapError(failed));
      return { files: files.map(({ sha256: _sha256, ...file }) => file), storage };
    }),
  ),
  treyam_library_read: McpToolAccess.reads(({ projectId, path }) =>
    Effect.gen(function* () {
      const { projectId: id, library } = yield* libraryOf(projectId);
      const { file, bytes } = yield* library.read(id, path).pipe(Effect.mapError(failed));
      const binary = invalid(
        `${file.path} is ${file.contentType}, ${file.sizeBytes} bytes. Use treyam_library_download to copy it into your workspace.`,
      );
      if (!isText(file.contentType) || bytes.byteLength > TEXT_READ_MAX_BYTES) {
        return yield* binary;
      }
      const content = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        catch: () => binary,
      });
      const { sha256: _sha256, ...summary } = file;
      return { file: summary, content };
    }),
  ),
  treyam_library_download: McpToolAccess.writes(
    ({ projectId, path, saveTo }) =>
      Effect.gen(function* () {
        const context = yield* libraryOf(projectId);
        const target = yield* workspaceFile(context, saveTo, false);
        const { file, bytes } = yield* context.library
          .read(context.projectId, path)
          .pipe(Effect.mapError(failed));
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFile(target, bytes).pipe(Effect.mapError(unavailable));
        const { sha256: _sha256, ...summary } = file;
        return { file: summary, savedTo: target };
      }),
    { linkedCallers },
  ),
  treyam_library_save: McpToolAccess.writes(
    ({ projectId, path, content, sourceFile, contentType }) =>
      Effect.gen(function* () {
        const context = yield* libraryOf(projectId);
        if ((content === undefined) === (sourceFile === undefined)) {
          return yield* invalid("Pass exactly one of `content` or `sourceFile`.");
        }
        const bytes =
          sourceFile === undefined
            ? new TextEncoder().encode(content)
            : yield* workspaceFile(context, sourceFile, true).pipe(
                Effect.flatMap((file) =>
                  Effect.gen(function* () {
                    const fs = yield* FileSystem.FileSystem;
                    const info = yield* fs.stat(file).pipe(Effect.mapError(unavailable));
                    if (info.type !== "File") return yield* invalid(`${sourceFile} is not a file.`);
                    if (Number(info.size) > ProjectLibrary.LIBRARY_FILE_MAX_BYTES) {
                      return yield* invalid(
                        `${sourceFile} is larger than the library's ${ProjectLibrary.LIBRARY_FILE_MAX_BYTES / 1024 / 1024} MB limit.`,
                      );
                    }
                    return yield* fs.readFile(file).pipe(Effect.mapError(unavailable));
                  }),
                ),
              );
        const saved = yield* context.library
          .save(context.projectId, {
            path,
            bytes,
            contentType,
            sourceThreadId: context.thread?.id,
          })
          .pipe(Effect.mapError(failed));
        const { sha256: _sha256, ...summary } = saved;
        return summary;
      }),
    { linkedCallers },
  ),
  treyam_library_delete: McpToolAccess.writes(
    ({ projectId, path }) =>
      Effect.gen(function* () {
        const { projectId: id, library } = yield* libraryOf(projectId);
        yield* library.remove(id, path).pipe(Effect.mapError(failed));
        return { deleted: path };
      }),
    { linkedCallers },
  ),
  treyam_library_set_storage: McpToolAccess.writes(
    ({ projectId, storage }) =>
      Effect.gen(function* () {
        const context = yield* libraryOf(projectId);
        const id = context.projectId;
        const input: ProjectLibrary.LibraryStorageInput =
          storage.kind === "local"
            ? { kind: "local" }
            : storage.kind === "s3"
              ? {
                  kind: "s3",
                  endpoint: storage.endpoint,
                  region: storage.region,
                  bucket: storage.bucket,
                  ...(storage.prefix === undefined ? {} : { prefix: storage.prefix }),
                  accessKeyId: storage.accessKeyId,
                  secretAccessKey: yield* consumeSecret(storage.secretAccessKey, id),
                }
              : {
                  kind: "google_drive",
                  clientId: storage.clientId,
                  clientSecret: yield* consumeSecret(storage.clientSecret, id),
                  refreshToken: yield* consumeSecret(storage.refreshToken, id),
                };
        return yield* context.library
          .setStorage(id, input, context.project.title)
          .pipe(Effect.mapError(failed));
      }),
    { linkedCallers },
  ),
  treyam_library_connect_google_drive: McpToolAccess.writes(
    ({ projectId, clientId, clientSecret, callbackUrl }) =>
      Effect.gen(function* () {
        const context = yield* libraryOf(projectId);
        const id = context.projectId;
        const connect = yield* GoogleDriveConnect.GoogleDriveConnect;
        const connectFailed = (error: GoogleDriveConnect.GoogleDriveConnectError) =>
          invalid(error.message);
        if (clientId !== undefined || clientSecret !== undefined) {
          if (clientId === undefined || clientSecret === undefined) {
            return yield* invalid("Pass both `clientId` and `clientSecret` to start.");
          }
          const started = yield* connect
            .start(id, { clientId, clientSecret: yield* consumeSecret(clientSecret, id) })
            .pipe(Effect.mapError(connectFailed));
          return { status: "open_link", authorizationUrl: started.authorizationUrl } as const;
        }
        const result = yield* connect
          .finish(id, { ...(callbackUrl === undefined ? {} : { callbackUrl }), wait: CONSENT_WAIT })
          .pipe(Effect.mapError(connectFailed));
        if (result._tag === "Waiting") {
          return { status: "waiting", authorizationUrl: result.authorizationUrl } as const;
        }
        const switched = yield* context.library
          .setStorage(id, { kind: "google_drive", ...result.grant }, context.project.title)
          .pipe(Effect.mapError(failed));
        return { status: "connected", ...switched } as const;
      }),
    { linkedCallers },
  ),
});
