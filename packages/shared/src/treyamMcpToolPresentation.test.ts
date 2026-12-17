import { describe, expect, it } from "vite-plus/test";

import {
  TREYAM_MCP_TOOL_NAMES,
  resolveTreyamMcpSummaryAction,
  resolveTreyamMcpToolPresentation,
} from "./treyamMcpToolPresentation.ts";

describe("resolveTreyamMcpToolPresentation", () => {
  it("recognizes every TREYAM tool across provider prefixes and completion suffixes", () => {
    for (const tool of TREYAM_MCP_TOOL_NAMES) {
      const presentation = resolveTreyamMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__treyam__",
        "mcp__treyam__",
        "mcp__treyam__",
        "TREYAM-code.",
        "treyam.",
        "treyam-direct.",
        "mcp__treyam_direct__",
        "treyam/",
        "treyam:",
        "mcp_treyam_",
        "TREYAM ",
        "treyam · ",
      ]) {
        expect(resolveTreyamMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveTreyamMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });
});

describe("resolveTreyamMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveTreyamMcpSummaryAction("mcp__treyam__treyam_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveTreyamMcpSummaryAction("treyam_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveTreyamMcpSummaryAction("treyam_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveTreyamMcpSummaryAction("treyam_thread_configure", {})).toBe(
      "thread-configuration",
    );
    expect(resolveTreyamMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveTreyamMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});
