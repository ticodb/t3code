import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { buttonSizeClass, controlPillSizeClass } from "../../components/ui/controlSizeClasses";
import {
  openQuestionLink,
  questionStepClass,
  questionStepperActionSize,
  questionStopControl,
} from "./pendingUserInputCard.logic";

it.each([
  { source: "question", href: "docs/probe.md:12", name: "probe.md", line: "12" },
  { source: "context", href: "docs/retry-plan.md:3", name: "retry-plan.md", line: "3" },
])(
  "opens a workspace file link from the $source in the thread's file viewer",
  ({ href, name, line }) => {
    const navigation: unknown[] = [];
    const openedUrls: string[] = [];
    openQuestionLink(href, {
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      workspaceRoot: "/repo",
      navigate: (route, params) => navigation.push([route, params]),
      openPullRequest: async (url) => {
        openedUrls.push(url);
        return true;
      },
    });

    expect(openedUrls).toEqual([]);
    expect(navigation).toEqual([
      ["ThreadFile", { environmentId: "env-1", threadId: "thread-1", path: ["docs", name], line }],
    ]);
  },
);

it("gives stepper controls 44-point targets and only offers Stop with a stop action", () => {
  expect(questionStepClass.split(" ")).toEqual(expect.arrayContaining(["h-[44px]", "w-[44px]"]));
  const stop = questionStopControl(() => {}, true);
  expect(stop).not.toBeNull();
  expect(controlPillSizeClass(stop!.variant, undefined).split(" ")).toEqual(
    expect.arrayContaining(["h-[44px]", "w-[44px]"]),
  );
  expect(buttonSizeClass(questionStepperActionSize).split(" ")).toEqual(
    expect.arrayContaining(["min-h-[44px]", "px-6"]),
  );
  expect(questionStopControl(undefined, true)).toBeNull();
});
