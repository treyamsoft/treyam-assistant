import { OrchestratorMcpFailure, ProjectId, SecretRef } from "@treyam/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as GoogleDriveConnect from "../../../project/GoogleDriveConnect.ts";
import * as ProjectLibrary from "../../../project/ProjectLibrary.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    ProjectLibrary.ProjectLibrary,
    FileSystem.FileSystem,
    Path.Path,
  ],
};

const projectId = Schema.optionalKey(
  ProjectId.annotate({ description: "Defaults to the calling thread's project." }),
);
const path = Schema.String.annotate({
  description: "Library path such as /reports/q3.pdf.",
});
const LibraryFile = Schema.Struct({
  path: Schema.String,
  sizeBytes: Schema.Number,
  contentType: Schema.String,
  updatedAt: Schema.String,
  storage: ProjectLibrary.LibraryStorageKind,
  sourceThreadId: Schema.optionalKey(Schema.String),
});
const StorageSummary = Schema.Struct({
  kind: ProjectLibrary.LibraryStorageKind,
  location: Schema.String,
});

const LibraryListTool = Tool.make("treyam_library_list", {
  ...shared,
  description:
    "List the project's library: files the user uploaded and outputs threads saved for them, shared by every thread in the project.",
  parameters: Schema.Struct({
    projectId,
    prefix: Schema.optionalKey(
      Schema.String.annotate({ description: "A folder such as /reports/. Defaults to all." }),
    ),
  }),
  success: Schema.Struct({ files: Schema.Array(LibraryFile), storage: StorageSummary }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const LibraryReadTool = Tool.make("treyam_library_read", {
  ...shared,
  description:
    "Read a text file from the project library (up to 256 KB). For other files use treyam_library_download.",
  parameters: Schema.Struct({ projectId, path }),
  success: Schema.Struct({ file: LibraryFile, content: Schema.String }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const LibraryDownloadTool = Tool.make("treyam_library_download", {
  ...shared,
  description:
    "Copy a project library file into your workspace, such as a PDF or image to work with.",
  parameters: Schema.Struct({
    projectId,
    path,
    saveTo: Schema.String.annotate({
      description: "File path inside your workspace, absolute or relative to it.",
    }),
  }),
  success: Schema.Struct({ file: LibraryFile, savedTo: Schema.String }),
}).annotate(Tool.Destructive, false);

const LibrarySaveTool = Tool.make("treyam_library_save", {
  ...shared,
  description:
    "Save a file to the project library so the user and later threads can find it: a report, export, or other output the user asked for, not scratch work. Pass `content` for text, or `sourceFile` for a file in your workspace. An existing path is replaced.",
  parameters: Schema.Struct({
    projectId,
    path,
    content: Schema.optionalKey(Schema.String),
    sourceFile: Schema.optionalKey(
      Schema.String.annotate({
        description: "File path inside your workspace, absolute or relative to it.",
      }),
    ),
    contentType: Schema.optionalKey(
      Schema.String.annotate({ description: "MIME type. Defaults from the file extension." }),
    ),
  }),
  success: LibraryFile,
}).annotate(Tool.Destructive, true);

const LibraryDeleteTool = Tool.make("treyam_library_delete", {
  ...shared,
  description:
    "Delete a file from the project library. Only when the user asks; in Google Drive it goes to the trash.",
  parameters: Schema.Struct({ projectId, path }),
  success: Schema.Struct({ deleted: Schema.String }),
}).annotate(Tool.Destructive, true);

const secretField = SecretRef.annotate({ description: "A `secretRef` from `request_secret`." });

const LibraryStorageSetTool = Tool.make("treyam_library_set_storage", {
  ...shared,
  dependencies: [...shared.dependencies, SecretRequests.SecretRequests],
  description:
    "Choose where this project's library files are stored, only when the user asks: `local` (this device, the default), `s3` (any S3-compatible bucket: AWS, Cloudflare R2, Backblaze B2, MinIO), or `google_drive` (a folder TREYAM creates in the user's Drive, through the user's own Google OAuth client and refresh token). Ask for every secret with `request_secret`. Existing files move to the new storage; if one cannot be moved, nothing changes.",
  parameters: Schema.Struct({
    projectId,
    storage: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("local") }),
      Schema.Struct({
        kind: Schema.Literal("s3"),
        endpoint: Schema.String.annotate({
          description:
            "Such as https://s3.eu-west-1.amazonaws.com or https://<account>.r2.cloudflarestorage.com.",
        }),
        region: Schema.String.annotate({ description: "Such as eu-west-1, or auto for R2." }),
        bucket: Schema.String,
        prefix: Schema.optionalKey(
          Schema.String.annotate({ description: "Key prefix inside the bucket, such as treyam/." }),
        ),
        accessKeyId: Schema.String,
        secretAccessKey: secretField,
      }),
      Schema.Struct({
        kind: Schema.Literal("google_drive"),
        clientId: Schema.String,
        clientSecret: secretField,
        refreshToken: secretField,
      }),
    ]),
  }),
  success: Schema.Struct({ storage: StorageSummary, moved: Schema.Number }),
}).annotate(Tool.Destructive, true);

const LibraryGoogleDriveConnectTool = Tool.make("treyam_library_connect_google_drive", {
  ...shared,
  dependencies: [
    ...shared.dependencies,
    SecretRequests.SecretRequests,
    GoogleDriveConnect.GoogleDriveConnect,
  ],
  description:
    "Move this project's library to the user's Google Drive by having them sign in to Google, only when the user asks. Needs the user's own Google OAuth client of type Desktop app (Google Cloud console, APIs & Services, Credentials, with the Google Drive API enabled). First call with `clientId` and `clientSecret` (from `request_secret`): send the user the returned `authorizationUrl` to open. Then call again with no client fields to wait for them to allow access; the files then move to Drive. If the user's browser is on another computer, the page after allowing access will not load: ask them to paste that page's whole address and pass it as `callbackUrl`.",
  parameters: Schema.Struct({
    projectId,
    clientId: Schema.optionalKey(Schema.String),
    clientSecret: Schema.optionalKey(secretField),
    callbackUrl: Schema.optionalKey(
      Schema.String.annotate({
        description: "The address the user's browser showed after they allowed access.",
      }),
    ),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["open_link", "waiting", "connected"]),
    authorizationUrl: Schema.optionalKey(Schema.String),
    storage: Schema.optionalKey(StorageSummary),
    moved: Schema.optionalKey(Schema.Number),
  }),
}).annotate(Tool.Destructive, true);

export const LibraryToolkit = Toolkit.make(
  LibraryListTool,
  LibraryReadTool,
  LibraryDownloadTool,
  LibrarySaveTool,
  LibraryDeleteTool,
  LibraryStorageSetTool,
  LibraryGoogleDriveConnectTool,
);
