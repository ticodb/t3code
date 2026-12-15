import {
  flattenPendingUserInputQuestions,
  planPendingUserInputResponses,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { PendingUserInput } from "@t3tools/client-runtime/work-log/thread-feed";

const harness = vi.hoisted(() => ({
  navigate: [] as Array<[string, object | undefined]>,
  openedUrls: [] as string[],
}));

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Pressable: (
    props: Children & {
      onPress?: () => void;
      accessibilityLabel?: string;
      className?: string;
    },
  ) => (
    <div onClick={props.onPress} aria-label={props.accessibilityLabel} className={props.className}>
      {props.children}
    </div>
  ),
}));
vi.mock("react-native-reanimated", () => {
  const animation = { duration: () => ({ easing: () => ({}) }) };
  return {
    default: { View: ({ children }: Children) => <div>{children}</div> },
    Easing: { out: () => () => 0, cubic: () => 0 },
    FadeInUp: animation,
    FadeOutDown: animation,
    useAnimatedStyle: () => ({}),
    useSharedValue: (value: number) => ({ value, set: () => {} }),
  };
});
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ smallIconSize: 16 }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("./QuestionAttachments", () => ({ QuestionAttachments: () => null }));
vi.mock("../files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
}));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: { markdown: string; onLinkPress?: (href: string) => void }) => (
    <p>
      {[...props.markdown.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, label, href]) => (
        <button key={href} type="button" onClick={() => props.onLinkPress?.(href!)}>
          {label}
        </button>
      ))}
    </p>
  ),
}));
vi.mock("../../state/entities", () => ({
  useLiveThreadLinkLabels: (markdown: string) => markdown,
}));
vi.mock("../../native/useOpenPullRequest", () => ({
  useOpenPullRequest: () => async (url: string) => {
    harness.openedUrls.push(url);
    return true;
  },
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: (name: string, params?: object) => harness.navigate.push([name, params]),
  }),
}));

import { PendingUserInputCard } from "./PendingUserInputCard";

function setup(
  questionMarkdown: string,
  context?: string,
  stepper?: { onStopThread?: () => void },
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.navigate = [];
  harness.openedUrls = [];

  const pendingUserInput: PendingUserInput = {
    requestId: "request-1" as RuntimeRequestId,
    responseCapability: "live",
    createdAt: "2026-10-09T00:00:00.000Z",
    dismissible: false,
    ...(context ? { context } : {}),
    questions: [
      {
        id: "question-1",
        header: "Review",
        question: questionMarkdown,
        options: [],
        allowCustomAnswer: false,
        multiSelect: false,
      },
    ],
  };
  const steps = flattenPendingUserInputQuestions(
    stepper
      ? [
          { ...pendingUserInput, dismissible: true },
          { ...pendingUserInput, dismissible: true, requestId: "request-2" as RuntimeRequestId },
        ]
      : [pendingUserInput],
  );
  const draftsByCard = new Map();
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <PendingUserInputCard
        environmentId={"env-1" as EnvironmentId}
        threadId={"thread-1" as ThreadId}
        workspaceRoot="/repo"
        canOperateThread
        userInput={{
          steps,
          draftsByCard,
          responsePlan: planPendingUserInputResponses(steps, draftsByCard),
          isResponding: false,
        }}
        maxHeight={{ value: 600 } as never}
        cardProgress={{ value: 1, set: () => {} } as never}
        cardCoverage={{ value: 0, set: () => {} } as never}
        collapsed={false}
        onToggleCollapsed={() => {}}
        onStopThread={stepper?.onStopThread}
        onSelectOption={() => true}
        onChangeCustomAnswer={() => {}}
        onSubmit={async () => {}}
        onDismiss={async () => {}}
      />,
    ),
  );
  return {
    container,
    async pressLink(label: string) {
      const link = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === label,
      );
      if (!link) throw new Error(`No link labelled ${label}`);
      await act(async () => link.click());
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

it("opens a workspace file link in a question in the thread's file viewer", async () => {
  using screen = setup("Should I update [probe.md](docs/probe.md:12)?");

  await screen.pressLink("probe.md");

  expect(harness.openedUrls).toEqual([]);
  expect(harness.navigate).toEqual([
    [
      "ThreadFile",
      { environmentId: "env-1", threadId: "thread-1", path: ["docs", "probe.md"], line: "12" },
    ],
  ]);
});

it("opens a workspace file link from the card context", async () => {
  using screen = setup("Should I update the plan?", "From [retry-plan.md](docs/retry-plan.md:3)");

  await screen.pressLink("retry-plan.md");

  expect(harness.navigate).toEqual([
    [
      "ThreadFile",
      { environmentId: "env-1", threadId: "thread-1", path: ["docs", "retry-plan.md"], line: "3" },
    ],
  ]);
});

it("gives stepper controls 44-point targets and only renders Stop with an active stop action", () => {
  using running = setup("Choose a rollout", undefined, { onStopThread: () => {} });
  const target = (label: string) =>
    running.container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  const dot = running.container.querySelector<HTMLElement>('[aria-label^="Question 1 of 2"]')!;
  expect([...dot.classList]).toEqual(expect.arrayContaining(["h-[44px]", "w-[44px]"]));
  expect([...target("Stop").classList]).toEqual(expect.arrayContaining(["h-[44px]", "w-[44px]"]));
  for (const label of ["All questions", "Dismiss all"]) {
    expect(target(label).classList.contains("min-h-[44px]")).toBe(true);
    expect(target(label).classList.contains("px-6")).toBe(true);
  }

  using idle = setup("Choose a rollout", undefined, {});
  expect(idle.container.querySelector('[aria-label="Stop"]')).toBeNull();
});
