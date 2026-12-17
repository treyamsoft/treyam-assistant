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
  description: "List the project library: files every thread in the project shares.",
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
  description: "Read a text file (up to 256 KB) from the project library.",
  parameters: Schema.Struct({ projectId, path }),
  success: Schema.Struct({ content: Schema.String }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const LibraryDownloadTool = Tool.make("treyam_library_download", {
  ...shared,
  description: "Copy a project library file into your workspace.",
  parameters: Schema.Struct({
    projectId,
    path,
    saveTo: Schema.String.annotate({
      description: "File path inside your workspace, absolute or relative to it.",
    }),
  }),
  success: Schema.Struct({ savedTo: Schema.String }),
}).annotate(Tool.Destructive, false);

const LibrarySaveTool = Tool.make("treyam_library_save", {
  ...shared,
  description:
    "Save a deliverable the user asked for to the project library, not scratch work. Pass `content` (text) or `sourceFile`. Replaces an existing path.",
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
  success: Schema.Struct({ path: Schema.String, sizeBytes: Schema.Number }),
}).annotate(Tool.Destructive, true);

const LibraryDeleteTool = Tool.make("treyam_library_delete", {
  ...shared,
  description: "Delete a project library file, only when the user asks.",
  parameters: Schema.Struct({ projectId, path }),
  success: Schema.Struct({ deleted: Schema.String }),
}).annotate(Tool.Destructive, true);

const secretField = SecretRef.annotate({ description: "A `secretRef` from `request_secret`." });

const LibraryStorageSetTool = Tool.make("treyam_library_set_storage", {
  ...shared,
  dependencies: [...shared.dependencies, SecretRequests.SecretRequests],
  description:
    "Only when the user asks, store this project's library on this device (`local`, the default) or in an S3-compatible bucket (AWS, R2, B2, MinIO). For Google Drive use treyam_library_connect_google_drive. Files move; if one cannot, nothing changes.",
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
    "Only when the user asks, move this project's library to their Google Drive. Needs their own Google OAuth client of type Desktop app with the Drive API enabled. Call with `clientId` and `clientSecret`, send the user `authorizationUrl`, then call with neither to wait for consent. If their browser is on another computer, pass the address it ended on as `callbackUrl`.",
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
