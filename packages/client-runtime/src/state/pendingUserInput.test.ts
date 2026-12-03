import { RuntimeRequestId } from "@t3tools/contracts";
import type { ThreadPendingUserInput } from "./threadRequests.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildPendingUserInputAnswers,
  flattenPendingUserInputQuestions,
  moveToUserInputStep,
  pendingUserInputStepStatus,
  pendingUserInputHeaderCardLabel,
  planPendingUserInputResponses,
  sendReadyUserInputCards,
  isPendingUserInputOptionSelected,
  resolvePendingUserInputAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "./pendingUserInput.ts";

const singleSelectQuestion = {
  id: "scope",
  header: "Scope",
  question: "What should the plan target first?",
  options: [
    { label: "Orchestration-first", description: "Focus on orchestration first" },
    { label: "Node.js", description: "Reuse TypeScript" },
  ],
  multiSelect: false,
} as const;

const nativeChoiceQuestion = {
  id: "result",
  header: "Result",
  question: "Which result should be used?",
  options: [
    { value: " first\t", label: "Result", description: "First result" },
    { value: "second", label: "Result", description: "Second result" },
  ],
  allowCustomAnswer: false,
  multiSelect: false,
} as const;

describe("resolvePendingUserInputAnswer", () => {
  it("preserves exact editor text, including a deliberately cleared answer", () => {
    const question = { ...singleSelectQuestion, initialAnswer: "  Proposed message\n" };
    expect(resolvePendingUserInputAnswer(question, { customAnswer: question.initialAnswer })).toBe(
      question.initialAnswer,
    );
    expect(resolvePendingUserInputAnswer(question, { customAnswer: "  Edited message\n\n" })).toBe(
      "  Edited message\n\n",
    );
    expect(resolvePendingUserInputAnswer(question, { customAnswer: "" })).toBe("");
    expect(resolvePendingUserInputAnswer(question, { customAnswer: " \n" })).toBe(" \n");
    expect(
      setPendingUserInputCustomAnswer(
        question,
        { selectedOptionValues: ["Orchestration-first"] },
        "",
      ),
    ).toEqual({ customAnswer: "" });
  });

  it("prefers a custom answer over selected options", () => {
    expect(
      resolvePendingUserInputAnswer(singleSelectQuestion, {
        selectedOptionValues: ["Orchestration-first"],
        customAnswer: "Keep the existing envelope for one release",
      }),
    ).toBe("Keep the existing envelope for one release");
  });

  it("does not replace a required choice with a custom answer", () => {
    expect(
      resolvePendingUserInputAnswer(nativeChoiceQuestion, {
        selectedOptionValues: ["second"],
        customAnswer: "Use another result",
      }),
    ).toBe("second");
  });

  it("does not submit labels or unknown values when an option has a value", () => {
    expect(
      resolvePendingUserInputAnswer(nativeChoiceQuestion, {
        selectedOptionValues: ["Result", "unknown"],
      }),
    ).toBeNull();
  });

  it("matches a label only for an option without a value", () => {
    expect(
      resolvePendingUserInputAnswer(singleSelectQuestion, { selectedOptionValues: [" Node.js "] }),
    ).toBe("Node.js");
  });

  it("lets an optional text question stay blank", () => {
    const textQuestion = { id: "notes", options: [] };
    expect(resolvePendingUserInputAnswer({ ...textQuestion, required: false }, undefined)).toBe("");
    expect(
      resolvePendingUserInputAnswer({ ...textQuestion, required: false }, { customAnswer: " " }),
    ).toBe("");
    expect(resolvePendingUserInputAnswer(textQuestion, { customAnswer: " " })).toBeNull();
    expect(
      resolvePendingUserInputAnswer({ ...textQuestion, required: true }, { customAnswer: "" }),
    ).toBeNull();
  });

  it("accepts ready attachment-only answers while preserving selected options", () => {
    expect(resolvePendingUserInputAnswer(singleSelectQuestion, { attachmentCount: 1 })).toBe("");
    expect(
      resolvePendingUserInputAnswer(singleSelectQuestion, {
        attachmentCount: 1,
        selectedOptionValues: ["Node.js"],
      }),
    ).toBe("Node.js");
    expect(
      resolvePendingUserInputAnswer(singleSelectQuestion, {
        attachmentCount: 1,
        attachmentsBlocked: true,
      }),
    ).toBeNull();
    expect(
      resolvePendingUserInputAnswer(
        { ...singleSelectQuestion, allowCustomAnswer: false },
        { attachmentCount: 1 },
      ),
    ).toBeNull();
  });
});

describe("togglePendingUserInputOptionSelection", () => {
  it("selects and removes options with the same label independently", () => {
    const question = { ...nativeChoiceQuestion, multiSelect: true };
    const firstSelected = togglePendingUserInputOptionSelection(question, undefined, " first\t");
    const bothSelected = togglePendingUserInputOptionSelection(question, firstSelected, "second");

    expect(buildPendingUserInputAnswers([question], { result: bothSelected })).toEqual({
      result: [" first\t", "second"],
    });

    const secondSelected = togglePendingUserInputOptionSelection(
      question,
      bothSelected,
      " first\t",
    );
    expect(buildPendingUserInputAnswers([question], { result: secondSelected })).toEqual({
      result: ["second"],
    });
  });

  it("submits raw option values and leaves the draft alone for an unknown option", () => {
    const first = togglePendingUserInputOptionSelection(
      nativeChoiceQuestion,
      undefined,
      " first\t",
    );
    expect(isPendingUserInputOptionSelected(nativeChoiceQuestion, first, " first\t")).toBe(true);
    expect(isPendingUserInputOptionSelected(nativeChoiceQuestion, first, "second")).toBe(false);
    expect(buildPendingUserInputAnswers([nativeChoiceQuestion], { result: first })).toEqual({
      result: " first\t",
    });
    expect(togglePendingUserInputOptionSelection(nativeChoiceQuestion, first, "Result")).toBe(
      first,
    );
  });
});

describe("setPendingUserInputCustomAnswer", () => {
  it("rejects arbitrary text when the provider only accepts offered options", () => {
    expect(setPendingUserInputCustomAnswer(nativeChoiceQuestion, undefined, "Other")).toEqual({});
    expect(
      buildPendingUserInputAnswers([nativeChoiceQuestion], { result: { customAnswer: "Other" } }),
    ).toBeNull();
    expect(
      buildPendingUserInputAnswers([nativeChoiceQuestion], {
        result: { selectedOptionValues: ["second"], customAnswer: "stale draft" },
      }),
    ).toEqual({ result: "second" });
  });
});

const compatQuestion = {
  id: "compat",
  header: "Compat",
  question: "How strict should compatibility be?",
  options: [{ label: "Keep current envelope", description: "Preserve current wire format" }],
  multiSelect: false,
} as const;

describe("buildPendingUserInputAnswers", () => {
  it("returns a canonical answer map for complete prompts", () => {
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, compatQuestion], {
        scope: { selectedOptionValues: ["Orchestration-first"] },
        compat: { customAnswer: "Keep the current envelope for one release window" },
      }),
    ).toEqual({
      scope: "Orchestration-first",
      compat: "Keep the current envelope for one release window",
    });
  });

  it("answers a multi-select question with no options checked as an empty list", () => {
    const extrasQuestion = {
      id: "extras",
      header: "Extras",
      question: "Which extras do you want?",
      options: [{ label: "Lint" }, { label: "Tests" }, { label: "CI" }],
      multiSelect: true,
    } as const;
    const uncheckedAgain = togglePendingUserInputOptionSelection(
      extrasQuestion,
      togglePendingUserInputOptionSelection(extrasQuestion, undefined, "Lint"),
      "Lint",
    );
    const scope = { selectedOptionValues: ["Node.js"] };

    expect(buildPendingUserInputAnswers([singleSelectQuestion, extrasQuestion], { scope })).toEqual(
      { scope: "Node.js", extras: [] },
    );
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, extrasQuestion], {
        scope,
        extras: uncheckedAgain,
      }),
    ).toEqual({ scope: "Node.js", extras: [] });
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, extrasQuestion], { extras: {} }),
    ).toBeNull();
    expect(
      buildPendingUserInputAnswers([singleSelectQuestion, { ...extrasQuestion, required: true }], {
        scope,
      }),
    ).toBeNull();
  });

  it("omits an unselected optional single choice and keeps explicit false and empty choices", () => {
    const extras = {
      id: "extras",
      options: [
        { label: "true", value: "true" },
        { label: "false", value: "false" },
      ],
      allowCustomAnswer: false,
      required: false,
    };
    const mode = {
      id: "mode",
      options: [
        { label: '""', value: "" },
        { label: "fast", value: "fast" },
      ],
      allowCustomAnswer: false,
      required: false,
    };

    expect(buildPendingUserInputAnswers([extras, mode], {})).toEqual({});
    expect(
      buildPendingUserInputAnswers([extras, mode], {
        extras: { selectedOptionValues: ["false"] },
        mode: { selectedOptionValues: [""] },
      }),
    ).toEqual({ extras: "false", mode: "" });
    expect(
      buildPendingUserInputAnswers([extras, mode], { extras: { attachmentsBlocked: true } }),
    ).toBeNull();
    expect(buildPendingUserInputAnswers([{ ...extras, required: undefined }, mode], {})).toBeNull();
  });
});

it.each([
  ["single-select", singleSelectQuestion, ["Orchestration-first"], '"Orchestration-first"'],
  [
    "multi-select",
    {
      ...singleSelectQuestion,
      multiSelect: true,
      options: [{ label: "Server" }, { label: "Web" }],
    },
    ["Server", "Web"],
    '["Server","Web"]',
  ],
])("sends a %s answer to a question with the id __proto__", (_kind, question, selected, json) => {
  const answers = buildPendingUserInputAnswers(
    [
      { ...question, id: "__proto__" },
      { ...singleSelectQuestion, id: "name" },
    ],
    {
      ["__proto__"]: { selectedOptionValues: selected },
      name: { selectedOptionValues: ["Orchestration-first"] },
    },
  );

  expect(JSON.stringify(answers)).toBe(`{"__proto__":${json},"name":"Orchestration-first"}`);
});

const messageCard = (
  id: string,
  day: number,
  questions: ThreadPendingUserInput["questions"],
  context?: string,
): ThreadPendingUserInput => ({
  requestId: RuntimeRequestId.make(id),
  createdAt: `2026-10-0${day}T00:00:00.000Z`,
  responseCapability: "message",
  dismissible: true,
  questions,
  ...(context ? { context } : {}),
});
const codexCard = messageCard("codex", 1, [singleSelectQuestion, nativeChoiceQuestion]);
const askUserCard = messageCard(
  "ask-user",
  2,
  [
    { ...singleSelectQuestion, required: false },
    { ...nativeChoiceQuestion, required: false, multiSelect: true },
    { ...nativeChoiceQuestion, id: "notes", required: false, options: [] },
  ],
  "From [retry plan](docs/retry-plan.md) and `README.md`",
);
const anotherAskUserCard = messageCard("another-ask-user", 3, askUserCard.questions);

describe("pending user input stepper", () => {
  it("flattens cards by creation time and preserves order and identity within cards", () => {
    const steps = flattenPendingUserInputQuestions([askUserCard, codexCard]);

    expect(
      steps.map(({ card, cardIndex, question, questionIndex, optional }) => [
        card.requestId,
        cardIndex,
        question.id,
        questionIndex,
        optional,
      ]),
    ).toEqual([
      ["codex", 0, "scope", 0, false],
      ["codex", 0, "result", 1, false],
      ["ask-user", 1, "scope", 0, true],
      ["ask-user", 1, "result", 1, true],
      ["ask-user", 1, "notes", 2, true],
    ]);
    expect(new Set(steps.map(({ key }) => key)).size).toBe(steps.length);
    expect(steps[2]?.card.context).toBe(askUserCard.context);
    expect(steps[2]?.contextLabel).toBe("From retry plan and README.md");
  });

  it("only adds a card number to the header for a contextless card among several cards", () => {
    const [contextless, , withContext] = flattenPendingUserInputQuestions([askUserCard, codexCard]);
    expect(pendingUserInputHeaderCardLabel(contextless!, false)).toBeNull();
    expect(pendingUserInputHeaderCardLabel(contextless!, true)).toBe("Card 1");
    expect(pendingUserInputHeaderCardLabel(withContext!, true)).toBeNull();
  });

  it("sends one response per ready card in order and holds partially answered Codex cards", async () => {
    const steps = flattenPendingUserInputQuestions([anotherAskUserCard, codexCard, askUserCard]);
    expect(planPendingUserInputResponses(steps, new Map())).toEqual({
      ready: [],
      blocked: [],
      answerCount: 0,
      messageCount: 0,
    });
    const drafts = new Map([
      [codexCard.requestId, { scope: { selectedOptionValues: ["Node.js"] } }],
      [askUserCard.requestId, { scope: { selectedOptionValues: ["Orchestration-first"] } }],
      [
        anotherAskUserCard.requestId,
        {
          scope: { customAnswer: "Start with web" },
          result: { selectedOptionValues: [" first\t", "second"] },
        },
      ],
    ]);
    const plan = planPendingUserInputResponses(steps, drafts);
    expect(plan.answerCount).toBe(3);
    expect(plan.messageCount).toBe(2);
    expect(plan.blocked.map(({ card }) => card.requestId)).toEqual([codexCard.requestId]);
    const respond = vi.fn<Parameters<typeof sendReadyUserInputCards>[1]>(async () => {});
    await sendReadyUserInputCards(plan, respond);
    expect(respond.mock.calls).toEqual([
      [askUserCard, { scope: "Orchestration-first" }],
      [anotherAskUserCard, { scope: "Start with web", result: [" first\t", "second"] }],
    ]);
    expect(drafts.get(codexCard.requestId)).toEqual({
      scope: { selectedOptionValues: ["Node.js"] },
    });
    const next = planPendingUserInputResponses(
      flattenPendingUserInputQuestions([codexCard]),
      new Map([
        [
          codexCard.requestId,
          { ...drafts.get(codexCard.requestId), result: { selectedOptionValues: ["second"] } },
        ],
      ]),
    );
    expect(next.ready).toEqual([
      { card: codexCard, answers: { scope: "Node.js", result: "second" } },
    ]);
  });

  it("marks only optional questions actually passed as skipped, even with reused question ids", () => {
    const steps = flattenPendingUserInputQuestions([codexCard, askUserCard, anotherAskUserCard]);
    const drafts = new Map();
    let navigation = moveToUserInputStep({}, steps, drafts, 2);
    navigation = moveToUserInputStep(navigation, steps, drafts, 5);
    const states = steps.map((step) => pendingUserInputStepStatus(step, drafts, navigation).state);
    expect(states).toEqual(["open", "open", "skipped", "open", "open", "open", "open", "open"]);
  });

  it("counts an uploaded attachment as an answer and waits when an optional upload is pending", () => {
    const steps = flattenPendingUserInputQuestions([askUserCard]);
    const result = (pending: boolean) =>
      planPendingUserInputResponses(
        steps,
        new Map([
          [
            askUserCard.requestId,
            {
              scope: { selectedOptionValues: ["Node.js"] },
              notes: { attachmentCount: 1, attachmentsBlocked: pending },
            },
          ],
        ]),
      );
    expect(result(true).ready).toEqual([]);
    expect(result(false).ready).toEqual([
      { card: askUserCard, answers: { scope: "Node.js", notes: "" } },
    ]);
  });
});
