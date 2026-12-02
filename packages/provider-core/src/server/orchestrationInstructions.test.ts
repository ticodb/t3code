import { assert, describe, it } from "@effect/vitest";

import {
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH,
  t3CodeOrchestrationInstructions,
  t3AcpPromptWithInstructions,
  t3OrchestrationPrompt,
  t3OrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";

describe("T3 device instructions", () => {
  it("route device work through device_open and give Claude the line that loads the tools", () => {
    for (const intent of [
      "`device_list`",
      "`device_open`",
      "`agent-device`",
      "ssh",
      "`hostId`",
      "`deviceId`",
    ]) {
      assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, intent);
    }
    // device_open rejects `id`, which is only device_list's field for the device.
    assert.notInclude(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "`id`");
    assert.notInclude(T3_CODE_DEVICE_TOOL_INSTRUCTIONS, "ToolSearch");
    const loadLine =
      " Load them with ToolSearch `select:mcp__t3-code__device_list,mcp__t3-code__device_open,mcp__t3-code__device_screenshot,mcp__t3-code__device_close`.";
    assert.include(T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH, loadLine);
    assert.equal(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH.replace(loadLine, ""),
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
    );
  });

  it("open the app before the returned command's snapshots, screenshots and input", () => {
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      "its snapshots, screenshots and input need `open <app>` first,",
    );
  });

  it("keep the failure rule from taking over or closing a session another thread holds", () => {
    // agent-device's DEVICE_IN_USE advice is to rerun with the owner's --session or close it first.
    assert.include(
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
      "follow its advice once, but never reuse or close another session unless the user explicitly asked; if it still fails,",
    );
  });

  it("reach OpenCode and Cursor only when the session holds device access", () => {
    assert.include(
      t3OrchestrationSystemPrompt(true, { hasDeviceTools: true, hasQuestionCards: false }),
      T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
    );
    assert.notInclude(
      t3OrchestrationSystemPrompt(true, { hasDeviceTools: false, hasQuestionCards: false }),
      "## T3 Code devices",
    );
    assert.isUndefined(
      t3OrchestrationSystemPrompt(false, { hasDeviceTools: true, hasQuestionCards: false }),
    );

    const firstRun = (hasDeviceTools: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools,
        hasQuestionCards: false,
        questionInstructionsDelivered: false,
        orchestrationDelivered: false,
        deviceInstructionsDelivered: false,
      });
    assert.include(firstRun(true), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(firstRun(false), "## T3 Code devices");

    const laterRun = (deviceInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: true,
        hasQuestionCards: false,
        questionInstructionsDelivered: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered,
      });
    assert.include(laterRun(false), T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.notInclude(laterRun(false), t3CodeOrchestrationInstructions().trim());
    assert.equal(laterRun(true), "Check the login screen.");

    // A provider's own guidance reaches a conversation that already had the rest.
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3OrchestrationPrompt({
        prompt: "Check the login screen.",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasQuestionCards: false,
        questionInstructionsDelivered: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), t3CodeOrchestrationInstructions().trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasQuestionCards: false,
    } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## T3 Code devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });
});

describe("T3 question card instructions", () => {
  const state = {
    interactionMode: "default",
    hasT3Mcp: true,
    hasDeviceTools: false,
    hasQuestionCards: false,
  } as const;

  it.each([true, false])(
    "offers ask_user to ACP, OpenCode, and Cursor with question cards %s",
    (hasQuestionCards) => {
      const tools = { ...state, hasQuestionCards };
      const instructions = [
        t3AcpPromptWithInstructions({ prompt: "Check the plan.", state: tools }),
        t3OrchestrationSystemPrompt(true, tools) ?? "",
        t3OrchestrationPrompt({
          ...tools,
          prompt: "Check the plan.",
          orchestrationDelivered: false,
          deviceInstructionsDelivered: false,
          questionInstructionsDelivered: false,
        }),
      ];
      for (const value of instructions) {
        assert.equal(value.includes("### Questions for the user"), hasQuestionCards);
        assert.equal(value.includes("`ask_user`"), hasQuestionCards);
        assert.notInclude(value, "`AskUserQuestion`");
      }
    },
  );

  it("reaches an existing Cursor or ACP thread when question cards are turned on", () => {
    const tools = { ...state, hasQuestionCards: true };
    assert.include(
      t3AcpPromptWithInstructions({
        prompt: "Check the plan.",
        state: tools,
        previousState: state,
      }),
      "`ask_user`",
    );
    const input = {
      ...tools,
      prompt: "Check the plan.",
      orchestrationDelivered: true,
      deviceInstructionsDelivered: false,
    };
    assert.include(
      t3OrchestrationPrompt({ ...input, questionInstructionsDelivered: false }),
      "`ask_user`",
    );
    assert.equal(
      t3OrchestrationPrompt({ ...input, questionInstructionsDelivered: true }),
      input.prompt,
    );
  });
});
