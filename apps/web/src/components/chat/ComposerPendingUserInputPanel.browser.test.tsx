import {
  flattenPendingUserInputQuestions,
  planPendingUserInputResponses,
} from "@t3tools/client-runtime/state/pending-user-input";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import type { PendingUserInput } from "../../session-logic";
import type { ChatComposerHandle } from "./ChatComposer";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { useChatShortcuts } from "./useChatShortcuts";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt: PendingUserInput = {
  requestId: RuntimeRequestId.make("question-shortcuts"),
  createdAt: "2026-10-31T00:00:00.000Z",
  dismissible: false,
  responseCapability: "live",
  questions: [
    {
      id: "question",
      header: "Rollout",
      question: "How should this ship?",
      options: [{ label: "Incremental", description: "One module at a time" }],
      multiSelect: true,
    },
  ],
};

function panel(onToggleOption: (questionId: string, optionValue: string) => boolean) {
  const steps = flattenPendingUserInputQuestions([prompt]);
  return (
    <ComposerPendingUserInputPanel
      steps={steps}
      cwd={undefined}
      threadRef={threadRef}
      isResponding={false}
      draftsByCard={new Map()}
      navigation={{}}
      responsePlan={planPendingUserInputResponses(steps, new Map())}
      questionIndex={0}
      onToggleOption={onToggleOption}
      onAdvance={vi.fn()}
      onDismiss={vi.fn()}
      onJump={vi.fn()}
      onSend={vi.fn()}
      onDismissAll={vi.fn()}
    />
  );
}

it.each<{ focus: string; control: ReactNode; toggles: boolean }>([
  { focus: "a page button", control: <button type="button" aria-label="Focused" />, toggles: true },
  {
    focus: "a dialog",
    control: (
      <div role="dialog">
        <button type="button" aria-label="Focused" />
      </div>
    ),
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus toggles an option: $toggles",
  async ({ control, toggles }) => {
    const onToggleOption = vi.fn(() => true);
    await using screen = await render(
      <>
        {control}
        {panel(onToggleOption)}
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    screen.getByLabelText("Focused").element().focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
  },
);

it("picks an option with Alt+1 from the answer box while keeping bare digits typing", async () => {
  const onToggleOption = vi.fn(() => true);
  await using screen = await render(
    <>
      <button type="button" aria-label="Outside" />
      <div contentEditable data-testid="composer-editor" role="textbox" aria-label="Answer" />
      {panel(onToggleOption)}
    </>,
  );
  const optionButton = screen.getByRole("button", { name: /Incremental/ });
  await expect.element(optionButton.getByText(/^1$/)).toBeVisible();

  screen.getByLabelText("Answer").element().focus();
  await expect.element(optionButton.getByText(/^(?:⌥|Alt\+)1$/)).toBeVisible();

  await userEvent.keyboard("{Alt>}1{/Alt}");
  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(screen.getByLabelText("Answer").element().textContent).toBe("");

  await userEvent.keyboard("{Meta>}1{/Meta}{Alt>}{Shift>}1{/Shift}{/Alt}1");
  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(screen.getByLabelText("Answer").element().textContent).toBe("1");

  screen.getByLabelText("Outside").element().focus();
  await expect.element(optionButton.getByText(/^1$/)).toBeVisible();
});

it.each<{ focus: string; html: string; nested?: boolean; typed: string; toggles: boolean }>([
  {
    focus: "a file editor",
    html: '<div data-focus contenteditable="true"></div>',
    typed: "1",
    toggles: false,
  },
])(
  "digit shortcut with focus in $focus inside a shadow root toggles an option: $toggles",
  async ({ html, nested, typed, toggles }) => {
    const onToggleOption = vi.fn(() => true);
    await using screen = await render(
      <>
        <div data-testid="shadow-host" />
        {panel(onToggleOption)}
      </>,
    );
    await expect.element(screen.getByText("Incremental")).toBeVisible();
    let root = screen.getByTestId("shadow-host").element().attachShadow({ mode: "open" });
    if (nested)
      root = root.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
    root.innerHTML = html;
    const focused = root.querySelector<HTMLElement>("[data-focus]")!;
    focused.focus();

    await userEvent.keyboard("1");

    expect(onToggleOption.mock.calls).toEqual(toggles ? [["question", "Incremental"]] : []);
    expect("value" in focused ? focused.value : focused.textContent).toBe(typed);
  },
);

type Question = {
  header: string;
  question: string;
  options: { label: string; description: string; preview?: string }[];
};

const renderPanel = (questions: Question[], questionIndex = 0) => {
  const steps = flattenPendingUserInputQuestions([
    {
      requestId: RuntimeRequestId.make("question-direction"),
      createdAt: "2026-10-23T00:00:00.000Z",
      dismissible: false,
      responseCapability: "live",
      questions: questions.map((question, index) => ({
        ...question,
        id: `question-${index}`,
        multiSelect: false,
      })),
    },
  ]);
  return render(
    <ComposerPendingUserInputPanel
      steps={steps}
      cwd={undefined}
      threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") }}
      isResponding={false}
      draftsByCard={new Map()}
      navigation={{}}
      questionIndex={questionIndex}
      responsePlan={planPendingUserInputResponses(steps, new Map())}
      onToggleOption={() => true}
      onAdvance={() => {}}
      onJump={() => {}}
      onSend={() => {}}
      onDismiss={() => {}}
      onDismissAll={() => {}}
    />,
  );
};

it("reads a mostly Hebrew question set right to left", async () => {
  await using screen = await renderPanel([
    {
      header: "גישה",
      question: "איך לבצע את המיגרציה?",
      options: [
        {
          label: "React Server Components בכל המסכים של האפליקציה",
          description: "מסך אחד בכל פעם",
        },
        { label: "Keep it on React 18", description: "English only" },
      ],
    },
  ]);

  const text = (value: string) => screen.getByText(value, { exact: true });
  await expect.element(text("גישה")).toHaveStyle({ direction: "rtl" });
  await expect
    .element(text("React Server Components בכל המסכים של האפליקציה"))
    .toHaveStyle({ direction: "rtl" });
  await expect.element(text("מסך אחד בכל פעם")).toHaveStyle({ direction: "rtl" });
  await expect
    .element(screen.getByRole("button", { name: /React Server/ }))
    .toHaveStyle({ direction: "rtl" });
  await expect.element(text("Keep it on React 18")).toHaveStyle({ direction: "ltr" });

  await screen.getByTitle("Hide the question and its options").click();
  await expect.element(text("איך לבצע את המיגרציה?")).toHaveStyle({ direction: "rtl" });
});

it("keeps one direction for the whole set when a single question is Hebrew", async () => {
  await using screen = await renderPanel(
    [
      {
        header: "Migration",
        question: "How should we move to React Server Components?",
        options: [
          { label: "Screen by screen", description: "Lower risk, each step tested alone." },
          { label: "Server Actions for all forms first", description: "Then the rest." },
        ],
      },
      {
        header: "גרסה",
        question: "בחר גרסה",
        options: [{ label: "גרסה 3 (חדשה!)", description: "!!!" }],
      },
    ],
    1,
  );

  await expect
    .element(screen.getByRole("button", { name: /גרסה 3/ }))
    .toHaveStyle({ direction: "ltr" });
  await expect
    .element(screen.getByText("גרסה 3 (חדשה!)", { exact: true }))
    .toHaveStyle({ direction: "rtl" });
});

it("shows an option's preview so the user can see what they are approving", async () => {
  await using screen = await renderPanel([
    {
      header: "Issue",
      question: "Approve this issue title and body?",
      options: [
        {
          label: "Approve",
          description: "File it as drafted.",
          preview: "Title: Login fails\n\nBody: A quote in the password breaks login.",
        },
        { label: "Cancel", description: "Do not file it." },
      ],
    },
  ]);

  await screen.getByRole("button", { name: /Approve/ }).hover();
  await expect
    .element(screen.getByText("A quote in the password breaks login.", { exact: false }))
    .toBeVisible();
});

function PanelWithChatShortcuts({
  composerKeys,
  onToggleOption,
}: {
  composerKeys: string[];
  onToggleOption: (questionId: string, optionValue: string) => boolean;
}) {
  useChatShortcuts({
    enabled: true,
    keybindings: [],
    scriptKeybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
      modelPickerOpen: false,
    }),
    threadFindActive: false,
    composerRef: {
      current: {
        insertTextAtEnd: (key: string) => {
          composerKeys.push(key);
          return true;
        },
      } as Partial<ChatComposerHandle> as ChatComposerHandle,
    },
    branchToolbarRef: { current: null },
    closeThreadFind: () => {},
    commands: {},
    fallback: () => undefined,
  });
  return (
    <>
      <div tabIndex={0} aria-label="Timeline">
        Timeline
      </div>
      {panel(onToggleOption)}
    </>
  );
}

it("lets active option digits answer the question before type-to-focus types into the composer", async () => {
  const composerKeys: string[] = [];
  const onToggleOption = vi.fn(() => true);
  await using screen = await render(
    <PanelWithChatShortcuts composerKeys={composerKeys} onToggleOption={onToggleOption} />,
  );
  await expect.element(screen.getByText("Incremental")).toBeVisible();

  await userEvent.click(screen.getByLabelText("Timeline"));
  await userEvent.keyboard("12a");

  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(composerKeys).toEqual(["2", "a"]);

  await userEvent.click(screen.getByTitle("Hide the question and its options"));
  await userEvent.click(screen.getByLabelText("Timeline"));
  await userEvent.keyboard("1");

  expect(onToggleOption.mock.calls).toEqual([["question", "Incremental"]]);
  expect(composerKeys).toEqual(["2", "a", "1"]);
});

it("shows the next question from the top after the previous one was scrolled", async () => {
  const tallQuestion = (index: number) => ({
    id: `tall-${index}`,
    header: `Topic ${index + 1}`,
    question: `Question ${index + 1} text`,
    options: Array.from({ length: 12 }, (_, option) => ({
      label: `Option ${index + 1}.${option + 1}`,
      description: "A description long enough to make the card taller than its scroll area.",
    })),
    multiSelect: false,
  });
  const tallPrompt: PendingUserInput = { ...prompt, questions: [tallQuestion(0), tallQuestion(1)] };
  const steps = flattenPendingUserInputQuestions([tallPrompt]);
  const tallPanel = (questionIndex: number) => (
    <div style={{ height: 400 }}>
      <ComposerPendingUserInputPanel
        steps={steps}
        cwd={undefined}
        threadRef={threadRef}
        isResponding={false}
        draftsByCard={new Map()}
        navigation={{}}
        responsePlan={planPendingUserInputResponses(steps, new Map())}
        onJump={vi.fn()}
        onSend={vi.fn()}
        onDismissAll={vi.fn()}
        questionIndex={questionIndex}
        onToggleOption={vi.fn(() => true)}
        onAdvance={vi.fn()}
        onDismiss={vi.fn()}
      />
    </div>
  );
  await using screen = await render(tallPanel(0));
  await expect.element(screen.getByText("Question 1 text")).toBeVisible();
  const viewport = document.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
  viewport.scrollTop = viewport.scrollHeight;
  expect(viewport.scrollTop).toBeGreaterThan(0);

  await screen.rerender(tallPanel(1));
  await expect.element(screen.getByText("Question 2 text")).toBeInTheDocument();

  const current = document.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  expect(current.scrollTop).toBe(0);
});
