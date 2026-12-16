import { useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import {
  askAsQuestionsLabel,
  assistantQuestionMenu,
  useAskAsQuestions,
} from "./assistantQuestionActions.logic";

export function AssistantQuestionMenu({
  children,
  onAsk,
}: {
  readonly children: ReactNode;
  readonly onAsk: (() => Promise<boolean>) | undefined;
}) {
  const m = useMessages();
  const menu = assistantQuestionMenu(onAsk, m);
  if (!menu) return children;

  return (
    <Menu
      shouldOpenOnLongPress={menu.shouldOpenOnLongPress}
      actions={menu.actions}
      onPressAction={(event) => void menu.onPressAction(event)}
    >
      <Pressable>{children}</Pressable>
    </Menu>
  );
}

export function AskAsQuestionsChip({
  text,
  onAsk,
}: {
  readonly text: string;
  readonly onAsk: () => Promise<boolean>;
}) {
  const m = useMessages();
  const ask = useAskAsQuestions(text, onAsk);
  if (!ask) return null;

  return (
    <View className="mt-2">
      <Button
        size="compact"
        icon="questionmark.bubble"
        label={m(askAsQuestionsLabel)}
        onPress={() => void ask()}
      />
    </View>
  );
}
