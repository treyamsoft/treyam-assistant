import { OrchestratorMcpFailure, ProjectId } from "@treyam/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProjectMemory from "../../../project/ProjectMemory.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    ProjectMemory.ProjectMemory,
  ],
};

const projectId = Schema.optionalKey(
  ProjectId.annotate({ description: "Defaults to the calling thread's project." }),
);
const path = Schema.String.annotate({
  description: "Document path such as /MEMORY.md or /topics/release.md.",
});
const ifVersion = Schema.String.annotate({
  description: `The version from your last read or write of this document, or "${ProjectMemory.NEW_DOC_VERSION}" to create it.`,
});
const WriteResult = Schema.Struct({ path: Schema.String, version: Schema.String });

const MemoryListTool = Tool.make("treyam_memory_list", {
  ...shared,
  description: `List the project's memory: notes every thread in this project shares, kept across threads. ${ProjectMemory.MEMORY_INDEX_PATH} indexes them, one document per subject. List before starting work, and read what bears on it.`,
  parameters: Schema.Struct({
    projectId,
    prefix: Schema.optionalKey(
      Schema.String.annotate({ description: "A folder such as /topics/. Defaults to all." }),
    ),
    includePreview: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Add each document's description or first line." }),
    ),
  }),
  success: Schema.Struct({
    documents: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        sizeBytes: Schema.Number,
        updatedAt: Schema.NullOr(Schema.String),
        preview: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const MemoryReadTool = Tool.make("treyam_memory_read", {
  ...shared,
  description: "Read one project memory document, with the version to pass when you change it.",
  parameters: Schema.Struct({ projectId, path }),
  success: Schema.Struct({
    path: Schema.String,
    content: Schema.String,
    version: Schema.String,
    updatedAt: Schema.NullOr(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const MemoryWriteTool = Tool.make("treyam_memory_write", {
  ...shared,
  description: `Create or replace a whole project memory document. Save lasting facts and decisions a later thread would otherwise ask the user again, not what the repository or this thread already records. Start a new document with front matter (name, one-line description), keep it under 4 KB, and add a line for it to ${ProjectMemory.MEMORY_INDEX_PATH}. A stale version fails: read again and merge.`,
  parameters: Schema.Struct({ projectId, path, content: Schema.String, ifVersion }),
  success: WriteResult,
}).annotate(Tool.Destructive, true);

const MemoryAppendTool = Tool.make("treyam_memory_append", {
  ...shared,
  description: "Add text on a new line at the end of a project memory document.",
  parameters: Schema.Struct({ projectId, path, content: Schema.String, ifVersion }),
  success: WriteResult,
}).annotate(Tool.Destructive, false);

const MemoryReplaceTool = Tool.make("treyam_memory_replace", {
  ...shared,
  description:
    "Replace text that occurs exactly once in a project memory document. An empty `newText` deletes it.",
  parameters: Schema.Struct({
    projectId,
    path,
    oldText: Schema.String,
    newText: Schema.String,
    ifVersion,
  }),
  success: WriteResult,
}).annotate(Tool.Destructive, true);

const MemoryDeleteTool = Tool.make("treyam_memory_delete", {
  ...shared,
  description: `Delete a project memory document, and remove its line from ${ProjectMemory.MEMORY_INDEX_PATH}.`,
  parameters: Schema.Struct({ projectId, path, ifVersion }),
  success: Schema.Struct({ deleted: Schema.String }),
}).annotate(Tool.Destructive, true);

export const MemoryToolkit = Toolkit.make(
  MemoryListTool,
  MemoryReadTool,
  MemoryWriteTool,
  MemoryAppendTool,
  MemoryReplaceTool,
  MemoryDeleteTool,
);
