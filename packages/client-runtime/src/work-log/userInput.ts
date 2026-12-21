import {
  type OrchestrationV2TurnItem,
  type UserInputAttachmentAnswerPayload,
} from "@t3tools/contracts";
import { questionAnswerEntries } from "@t3tools/shared/questionAnswers";
import { mSource, msg, part, plural, type M } from "gt-i18n";

export type UserInputRequestItem = Extract<OrchestrationV2TurnItem, { type: "user_input_request" }>;
type MessageQuestionCard = UserInputRequestItem & { readonly responseMode: "message" };

export function isMessageQuestionCard(item: OrchestrationV2TurnItem): item is MessageQuestionCard {
  return item.type === "user_input_request" && item.responseMode === "message";
}

export function isDismissedQuestionCard(
  item: OrchestrationV2TurnItem,
): item is MessageQuestionCard & {
  readonly status: "cancelled";
  readonly questionAnswer?: undefined;
} {
  return isMessageQuestionCard(item) && item.status === "cancelled" && !item.questionAnswer;
}

export function dismissedQuestionCountMessage(count: number) {
  return msg`${plural(
    { count },
    {
      one: part`Dismissed ${{ count }} question`,
      other: part`Dismissed ${{ count }} questions`,
    },
  )}`;
}

export function userInputRequestQuestions(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "user_input_request" ? item.questions : undefined;
}

export function getQuestionAnswerHistory(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mSource,
) {
  const entries = questionAnswerEntries(answer, questions).map(({ noneSelected, ...entry }) => ({
    ...entry,
    text: noneSelected ? resolve(msg("None selected")) : entry.text,
  }));
  const preview =
    entries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" · ") ||
    entries.flatMap((entry) => entry.attachments.map((file) => file.name)).join(", ");
  return { entries, preview: preview.replace(/\s+/g, " ").trim() };
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}
