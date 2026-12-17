import { OrchestratorMcpFailure, type ProjectId } from "@treyam/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectMemory from "../../../project/ProjectMemory.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, resolveProjectId, unavailable } from "../../threadAccess.ts";
import { MemoryToolkit } from "./tools.ts";

const failed = (
  error: ProjectMemory.ProjectMemoryError | ProjectMemory.ProjectMemoryStorageError,
) =>
  error._tag === "ProjectMemoryStorageError"
    ? unavailable()
    : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

/** The caller's project, or the one it names, after checking that it exists here. */
const memoryOf = Effect.fn("mcp.memoryOf")(function* (requested: ProjectId | undefined) {
  const caller = yield* loadCaller();
  const projectId = yield* resolveProjectId(caller, requested);
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Project "${projectId}" was not found.`,
    });
  }
  return { projectId, memory: yield* ProjectMemory.ProjectMemory };
});

const linkedCallers = { refused: "change this environment's project memory" } as const;

export const layer = McpToolAccess.toLayer(MemoryToolkit, {
  treyam_memory_list: McpToolAccess.reads(({ projectId, prefix, includePreview }) =>
    Effect.gen(function* () {
      const { projectId: id, memory } = yield* memoryOf(projectId);
      const documents = yield* memory
        .list(id, { prefix, includePreview: includePreview === true })
        .pipe(Effect.mapError(failed));
      return { documents };
    }),
  ),
  treyam_memory_read: McpToolAccess.reads(({ projectId, path }) =>
    Effect.gen(function* () {
      const { projectId: id, memory } = yield* memoryOf(projectId);
      return yield* memory.read(id, path).pipe(Effect.mapError(failed));
    }),
  ),
  treyam_memory_write: McpToolAccess.writes(
    ({ projectId, path, content, ifVersion }) =>
      Effect.gen(function* () {
        const { projectId: id, memory } = yield* memoryOf(projectId);
        return yield* memory.write(id, path, content, ifVersion).pipe(Effect.mapError(failed));
      }),
    { linkedCallers },
  ),
  treyam_memory_append: McpToolAccess.writes(
    ({ projectId, path, content, ifVersion }) =>
      Effect.gen(function* () {
        const { projectId: id, memory } = yield* memoryOf(projectId);
        return yield* memory.append(id, path, content, ifVersion).pipe(Effect.mapError(failed));
      }),
    { linkedCallers },
  ),
  treyam_memory_replace: McpToolAccess.writes(
    ({ projectId, path, oldText, newText, ifVersion }) =>
      Effect.gen(function* () {
        const { projectId: id, memory } = yield* memoryOf(projectId);
        return yield* memory
          .replace(id, path, oldText, newText, ifVersion)
          .pipe(Effect.mapError(failed));
      }),
    { linkedCallers },
  ),
  treyam_memory_delete: McpToolAccess.writes(
    ({ projectId, path, ifVersion }) =>
      Effect.gen(function* () {
        const { projectId: id, memory } = yield* memoryOf(projectId);
        yield* memory.remove(id, path, ifVersion).pipe(Effect.mapError(failed));
        return { deleted: path };
      }),
    { linkedCallers },
  ),
});
