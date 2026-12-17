import { assert, describe, it } from "@effect/vitest";

import {
  TREYAM_BROWSER_TOOL_INSTRUCTIONS,
  TREYAM_DEVICE_TOOL_INSTRUCTIONS,
  TREYAM_ORCHESTRATION_INSTRUCTIONS,
  treyamAcpPromptWithInstructions,
  treyamOrchestrationPrompt,
  treyamOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("TREYAM device instructions", () => {
  it.each([
    ["device", "## TREYAM devices"],
    ["browser", "## TREYAM browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        treyamOrchestrationPrompt({
          prompt: "Check the login screen.",
          hasTreyamMcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? TREYAM_DEVICE_TOOL_INSTRUCTIONS
          : TREYAM_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        treyamOrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(treyamOrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(treyamOrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, TREYAM_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      treyamOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasTreyamMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), TREYAM_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasTreyamMcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = treyamAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = treyamAcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## TREYAM browser"), hasBrowserTools);
      assert.equal(
        treyamAcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        treyamAcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## TREYAM browser",
      );
    }
    assert.include(withDevices, TREYAM_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      treyamAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(
      treyamAcpPromptWithInstructions({ prompt: "Hi.", state }),
      "## TREYAM devices",
    );
    const withProxy = treyamAcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(treyamAcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});
