import { act } from "react";
import { expect, it } from "vite-plus/test";
import { renderHook } from "../../../test/renderHook";
import { mSource as m } from "gt-react-native";
import {
  askAsQuestionsLabel,
  assistantQuestionMenu,
  useAskAsQuestions,
} from "./assistantQuestionActions.logic";

it("offers the long-press action on any reply and suggests it for a question", async () => {
  let askCount = 0;
  const ask = async () => {
    askCount += 1;
    return true;
  };
  const menu = assistantQuestionMenu(ask);
  expect(menu?.shouldOpenOnLongPress).toBe(true);
  expect(menu?.actions[0]?.title).toBe("Ask as questions");
  expect(m(askAsQuestionsLabel)).toBe("Ask as questions");
  expect(assistantQuestionMenu(undefined)).toBeNull();

  await using screen = await renderHook(
    (text: string) => useAskAsQuestions(text, ask),
    "An earlier reply.",
  );
  expect(screen.current).toBeNull();
  await screen.rerender("1. Should we ship?");
  expect(screen.current).not.toBeNull();
  await menu?.onPressAction({ nativeEvent: { event: menu.actions[0]!.id } });
  await act(async () => screen.current?.());
  expect(askCount).toBe(2);
  expect(screen.current).toBeNull();
  expect(assistantQuestionMenu(ask)?.actions).toHaveLength(1);
});
