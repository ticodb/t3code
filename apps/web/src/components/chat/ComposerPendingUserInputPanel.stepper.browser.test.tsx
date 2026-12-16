import {
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  type OrchestrationV2Command,
  NodeId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { planPendingUserInputResponses } from "@t3tools/client-runtime/state/pending-user-input";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { useRef } from "react";
import { expect, it } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { answerRpc, ENVIRONMENT_ID, installFakeConnection } from "../../../test/fakeEnvironment";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ComposerBanner } from "./ComposerBanner";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { usePendingThreadRequests, usePendingUserInputDraft } from "./usePendingThreadRequests";
import "~/index.css";

const threadRef = {
  environmentId: ENVIRONMENT_ID,
  threadId: ThreadId.make("thread"),
};
const questions = [
  { header: "Rollout", question: "How should we roll out the retry policy?" },
  { header: "Traffic", question: "Which traffic should get the first rollout?" },
  { header: "Limits", question: "How many attempts should the client make?" },
  { header: "Timing", question: "What delay should we use between attempts?" },
  { header: "Fallback", question: "Which fallback should we use?" },
  { header: "Monitoring", question: "What should we watch during rollout?" },
  { header: "Alerts", question: "Which alerts need a new threshold?" },
  { header: "Ownership", question: "Who should be on call for the rollout?" },
  { header: "Review", question: "When should we review the results?" },
];
const fixture = makeThreadProjectionFixture();
const requestIds = ["retry", "monitoring"].map((id) => RuntimeRequestId.make(id));
const projection = {
  ...fixture,
  thread: { ...fixture.thread, id: threadRef.threadId },
  runtimeRequests: requestIds.toReversed().map((id) => ({
    id,
    nodeId: NodeId.make(id),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "user_input" as const,
    status: "pending" as const,
    responseCapability: { type: "message" as const },
    createdAt:
      id === "retry" ? fixture.thread.createdAt : DateTime.add(fixture.updatedAt, { seconds: 1 }),
    resolvedAt: null,
  })),
  turnItems: requestIds.map((id, ordinal) => ({
    id: TurnItemId.make(id),
    threadId: threadRef.threadId,
    runId: null,
    nodeId: NodeId.make(id),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: fixture.updatedAt,
    completedAt: fixture.updatedAt,
    updatedAt: fixture.updatedAt,
    type: "user_input_request" as const,
    requestId: id,
    ...(ordinal === 0 ? { context: "From [retry-plan.md](docs/retry-plan.md:12)" } : {}),
    questions: questions
      .slice(ordinal === 0 ? 0 : 5, ordinal === 0 ? 5 : 9)
      .map((question, index) => ({
        ...question,
        id: `question-${index}`,
        required: false,
        multiSelect: true,
        options: [
          {
            label: ordinal === 0 ? "Incremental" : "Retry rate",
            value: "first",
            description:
              ordinal === 0 ? "Start with one workspace" : "Watch the share of requests that retry",
          },
          {
            label: ordinal === 0 ? "All at once" : "Error rate",
            value: "second",
            description:
              ordinal === 0 ? "Enable it for everyone" : "Watch the share of requests that fail",
          },
        ],
      })),
  })),
} satisfies OrchestrationV2ThreadProjection;

function StepperFixture() {
  const composerRef = useRef(null);
  const promptRef = useRef("");
  const scope = {
    environmentId: threadRef.environmentId,
    activeThreadId: threadRef.threadId,
    supportsQuestionAttachments: false,
  };
  const requests = usePendingThreadRequests({
    ...scope,
    serverProjection: projection,
    composerDraftTarget: threadRef,
    setComposerDraftPrompt: () => {},
    composerRef,
    promptRef,
    setThreadError: () => {},
  });
  const { steps, draftsByCard, navigation, activePendingQuestionIndex } = usePendingUserInputDraft({
    ...scope,
    pendingUserInputs: requests.pendingUserInputs,
  });
  return (
    <div className="bg-background p-4 text-foreground" data-testid="question-stepper">
      <div className="mx-auto max-w-[680px]">
        <ComposerBanner.Root detached variant="info">
          <ComposerPendingUserInputPanel
            steps={steps}
            cwd="/workspace/render"
            threadRef={threadRef}
            isResponding={requests.respondingUserInputRequestIds.length > 0}
            draftsByCard={draftsByCard}
            navigation={navigation}
            questionIndex={activePendingQuestionIndex}
            responsePlan={planPendingUserInputResponses(steps, draftsByCard)}
            onToggleOption={requests.onSelectActivePendingUserInputOption}
            onAdvance={requests.onAdvanceActivePendingUserInputStable}
            onJump={requests.onJumpToPendingUserInputQuestion}
            onSend={requests.onSendPendingUserInputAnswers}
            onDismiss={requests.onDismissUserInput}
            onDismissAll={requests.onDismissAllUserInputs}
          />
        </ComposerBanner.Root>
      </div>
    </div>
  );
}

it("steps through and sends two cards, and shows every question in the overview", async () => {
  await page.viewport(800, 940);
  using _connection = await installFakeConnection([
    {
      id: threadRef.threadId,
      title: "Questions",
      runs: [],
      items: [],
    },
  ]);
  const replies: OrchestrationV2Command[] = [];
  const responses = Promise.withResolvers<void>();
  const dismissals = Promise.withResolvers<void>();
  using _dispatch = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        replies.push(command);
        if (replies.length === 2) responses.resolve();
        if (replies.length === 4) dismissals.resolve();
        return { sequence: 1 };
      }),
  );
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
    Effect.succeed({ entries: [null] }),
  );
  using _entries = answerRpc(WS_METHODS.projectsSearchEntries, () =>
    Effect.succeed({
      entries: [{ path: "docs/retry-plan.md", kind: "file" }],
      truncated: false,
    }),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <StepperFixture />
    </AppAtomRegistryProvider>,
  );
  const count = (index: number) => screen.getByText(`Question ${index} of 9`, { exact: true });
  const pip = (index: number) =>
    screen.getByRole("button", { name: new RegExp(`^Question ${index} of 9 ·`) });
  await expect.element(count(1)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Rollout", exact: true })).toBeVisible();
  if (import.meta.env.VITE_CAPTURE_QUESTION_STEPPER === "header") {
    await commands.resetPointer();
    await screen.getByTestId("question-stepper").screenshot({
      path: "../../../../../.t3/question-stepper-header-light.png",
      animations: "disabled",
    });
  }
  await expect.element(screen.getByRole("button", { name: "Answer to send" })).toBeDisabled();
  expect(screen.container.querySelectorAll("[data-question-step]")).toHaveLength(9);
  expect(parseFloat(getComputedStyle(pip(6).element()).marginInlineStart)).toBeGreaterThan(0);

  const openedFile = Promise.withResolvers<ReturnType<typeof selectActiveRightPanelSurface>>();
  using _panel = {
    [Symbol.dispose]: useRightPanelStore.subscribe(({ byThreadKey }) => {
      const surface = selectActiveRightPanelSurface(byThreadKey, threadRef);
      if (surface?.kind === "file") openedFile.resolve(surface);
    }),
  };
  await screen.getByRole("link", { name: /retry-plan\.md/ }).click();
  expect(await openedFile.promise).toMatchObject({
    kind: "file",
    relativePath: "docs/retry-plan.md",
  });
  await userEvent.keyboard("1");
  await expect.element(pip(1)).toHaveAttribute("data-question-step", "answered");
  await expect.element(screen.getByRole("button", { name: "Send 1 answer" })).toBeEnabled();
  await pip(2).click();
  await screen.getByRole("button", { name: "Next question" }).click();
  await expect.element(pip(2)).toHaveAttribute("data-question-step", "skipped");
  await pip(5).click();
  await screen.getByRole("button", { name: "Next question" }).click();
  await expect.element(count(6)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Monitoring.*Card 2/ })).toBeVisible();
  await userEvent.keyboard("1");
  await expect.element(pip(6)).toHaveAttribute("data-question-step", "answered");
  await screen.getByRole("button", { name: "Previous question" }).click();
  await expect.element(count(5)).toBeVisible();
  await expect.element(screen.getByText("Sends 2 messages, one per card")).toBeVisible();

  const capture = import.meta.env.VITE_CAPTURE_QUESTION_STEPPER === "1";
  const screenshot = (name: string) =>
    screen.getByTestId("question-stepper").screenshot({
      path: `../../../../../.t3/${name}.png`,
      animations: "disabled",
    });
  if (capture) {
    await commands.resetPointer();
    await screenshot("question-stepper-light");
    document.documentElement.classList.add("dark");
    try {
      await screenshot("question-stepper-dark");
    } finally {
      document.documentElement.classList.remove("dark");
    }
  }

  await screen.getByRole("button", { name: "All questions" }).click();
  await expect.element(screen.getByText("From retry-plan.md · 5 questions")).toBeVisible();
  await expect.element(screen.getByText("Card 2 · 4 questions")).toBeVisible();
  for (const question of questions) {
    await expect
      .element(screen.getByRole("button", { name: new RegExp(question.question.slice(0, -1)) }))
      .toBeInTheDocument();
  }
  await expect
    .element(screen.getByRole("button", { name: /2 Which traffic.*Skipped/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /1 How should we.*Incremental/ }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /9 When should we.*Open/ }))
    .toBeVisible();
  if (capture) {
    await commands.resetPointer();
    await screenshot("question-overview");
  }
  await screen.getByRole("button", { name: /9 When should we/ }).click();
  await expect.element(count(9)).toBeVisible();

  await screen.getByRole("button", { name: "Send 2 answers" }).click();
  await responses.promise;
  expect(replies).toMatchObject(
    requestIds.map((requestId) => ({
      type: "runtime-request.respond",
      threadId: threadRef.threadId,
      requestId,
      answers: { "question-0": ["first"] },
    })),
  );
  await screen.getByRole("button", { name: "Dismiss all" }).click();
  await dismissals.promise;
  expect(replies.slice(2)).toMatchObject(
    requestIds.map((requestId) => ({
      type: "thread.user-input.dismiss",
      threadId: threadRef.threadId,
      requestId,
    })),
  );
});
