import { hasQuestionLine } from "@t3tools/shared/questionLines";
import { msg, useMessages } from "gt-react-native";
import { type ReactNode, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";

export function AssistantQuestionMenu({
  children,
  onAsk,
}: {
  readonly children: ReactNode;
  readonly onAsk: (() => Promise<boolean>) | undefined;
}) {
  const m = useMessages();
  if (!onAsk) return children;

  return (
    <Menu
      shouldOpenOnLongPress
      actions={[
        {
          id: "ask-as-questions",
          title: m(msg("Ask as questions")),
          image: "questionmark.bubble",
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "ask-as-questions") void onAsk();
      }}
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
  const [hidden, setHidden] = useState(false);
  const hasQuestion = useMemo(() => hasQuestionLine(text), [text]);
  if (!hasQuestion || hidden) return null;

  async function ask() {
    setHidden(true);
    if (!(await onAsk())) setHidden(false);
  }

  return (
    <View className="mt-2">
      <Button
        size="compact"
        icon="questionmark.bubble"
        label={m(msg("Ask as questions"))}
        onPress={() => void ask()}
      />
    </View>
  );
}
