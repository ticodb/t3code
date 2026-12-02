import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { AskAsQuestionsChip, AssistantQuestionMenu } from "./AssistantQuestionActions";

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    children,
    onPressAction,
    shouldOpenOnLongPress,
  }: {
    actions: Array<{ id: string; title: string }>;
    children: ReactNode;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    shouldOpenOnLongPress: boolean;
  }) => (
    <div data-long-press={shouldOpenOnLongPress}>
      {children}
      {actions.map(({ id, title }) => (
        <button
          key={id}
          type="button"
          onClick={() => onPressAction({ nativeEvent: { event: id } })}
        >
          {title}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));

it("offers the long-press action on any reply and suggests it for a question", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onAsk = vi.fn(async () => true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const buttons = () => [...container.querySelectorAll("button")];

  try {
    await act(async () => {
      root.render(
        <>
          <AssistantQuestionMenu onAsk={onAsk}>Earlier reply</AssistantQuestionMenu>
          <AskAsQuestionsChip text="An earlier reply." onAsk={onAsk} />
          <AskAsQuestionsChip text="1. Should we ship?" onAsk={onAsk} />
        </>,
      );
    });
    expect(buttons().map((button) => button.textContent)).toEqual([
      "Ask as questions",
      "Ask as questions",
    ]);
    expect(buttons()[0]?.closest("[data-long-press=true]")).not.toBeNull();
    await act(async () => buttons()[0]?.click());
    await act(async () => buttons()[1]?.click());
    expect(onAsk).toHaveBeenCalledTimes(2);
    expect(buttons()).toHaveLength(1);

    await act(async () => {
      root.render(<AssistantQuestionMenu onAsk={undefined}>Earlier reply</AssistantQuestionMenu>);
    });
    expect(buttons()).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
  }
});
