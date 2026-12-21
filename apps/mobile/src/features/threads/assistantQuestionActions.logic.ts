import { hasQuestionLine } from "@t3tools/shared/questionLines";
import { msg } from "gt-react-native";
import { useMemo, useState } from "react";
import type { MessageResolver } from "../../i18n/messages";
import { mSource } from "gt-react-native";

const askActionId = "ask-as-questions";
export const askAsQuestionsLabel = msg("Ask as questions");

export function assistantQuestionMenu(
  onAsk: (() => Promise<boolean>) | undefined,
  resolve: MessageResolver = mSource,
) {
  if (!onAsk) return null;
  return {
    shouldOpenOnLongPress: true,
    actions: [
      {
        id: askActionId,
        title: resolve(askAsQuestionsLabel),
        image: "questionmark.bubble",
      },
    ],
    onPressAction: ({ nativeEvent }: { nativeEvent: { event: string } }) => {
      if (nativeEvent.event === askActionId) return onAsk();
    },
  };
}

export function useAskAsQuestions(text: string, onAsk: () => Promise<boolean>) {
  const [hidden, setHidden] = useState(false);
  const hasQuestion = useMemo(() => hasQuestionLine(text), [text]);
  if (hidden || !hasQuestion) return null;

  return async () => {
    setHidden(true);
    if (!(await onAsk())) setHidden(false);
  };
}
