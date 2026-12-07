import type { RuntimeRequestId } from "@t3tools/contracts";
import { mFallback, msg, part, plural, type M } from "gt-i18n";
import type { Nodes } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { ThreadPendingUserInput } from "./threadRequests.ts";

/** The question fields answer handling reads. Web and mobile question types both fit it. */
export interface PendingUserInputQuestion {
  readonly id: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly value?: string | undefined }>;
  readonly multiSelect?: boolean | undefined;
  readonly minSelections?: number | undefined;
  readonly allowCustomAnswer?: boolean | undefined;
  readonly initialAnswer?: string | undefined;
  readonly required?: boolean | undefined;
}

export interface PendingUserInputDraftAnswer {
  readonly selectedOptionValues?: ReadonlyArray<string>;
  readonly customAnswer?: string;
  readonly attachmentCount?: number;
  readonly attachmentsBlocked?: boolean;
}

export type PendingUserInputAnswer = string | ReadonlyArray<string>;

function normalizeDraftAnswer(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Provider option values stay exact, including whitespace. Only options without a value match by label.
function resolvePendingUserInputOptionValue(
  question: PendingUserInputQuestion,
  value: string,
): string | null {
  if (question.options.some((option) => option.value === value)) {
    return value;
  }

  const label = value.trim();
  return label.length > 0 &&
    question.options.some((option) => option.value === undefined && option.label.trim() === label)
    ? label
    : null;
}

/** The draft's selections that name an offered option, deduplicated, in selection order. */
export function normalizeSelectedOptionValues(
  question: PendingUserInputQuestion,
  value: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (!Array.isArray(value)) {
    return [];
  }

  return Array.from(
    new Set(
      value
        .map((entry) => resolvePendingUserInputOptionValue(question, entry))
        .filter((entry): entry is string => entry !== null),
    ),
  );
}

/** The answer to submit for one question, or null while it is unanswered. */
export function resolvePendingUserInputAnswer(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
): PendingUserInputAnswer | null {
  if (draft?.attachmentsBlocked) return null;
  // Text or attachments cannot stand in for a required minimum of checked options.
  const selectionsRequired =
    question.multiSelect === true &&
    question.required === true &&
    question.minSelections !== undefined;
  const customAnswer =
    question.allowCustomAnswer === false
      ? null
      : question.initialAnswer !== undefined
        ? (draft?.customAnswer ?? null)
        : normalizeDraftAnswer(draft?.customAnswer);
  if (customAnswer !== null && customAnswer.length > 0 && !selectionsRequired) {
    return customAnswer;
  }
  if (question.required === false && question.options.length === 0) {
    return "";
  }

  const selectedOptionValues = normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  const fallback =
    customAnswer ??
    (question.allowCustomAnswer !== false && (draft?.attachmentCount ?? 0) > 0 ? "" : null);
  if (question.multiSelect) {
    // Checking nothing answers "none of these" unless the provider requires a choice.
    if (selectedOptionValues.length === 0) {
      return selectionsRequired ? null : (fallback ?? (question.required ? null : []));
    }
    return selectedOptionValues.length >= (question.minSelections ?? 1)
      ? selectedOptionValues
      : null;
  }
  return selectedOptionValues[0] ?? fallback;
}

export function setPendingUserInputCustomAnswer(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  customAnswer: string,
): PendingUserInputDraftAnswer {
  if (question.allowCustomAnswer === false) {
    return draft ?? {};
  }

  const selectedOptionValues =
    question.initialAnswer !== undefined || customAnswer.trim().length > 0
      ? undefined
      : normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  return {
    customAnswer,
    ...(selectedOptionValues && selectedOptionValues.length > 0 ? { selectedOptionValues } : {}),
  };
}

export function isPendingUserInputOptionSelected(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  optionValue: string,
): boolean {
  if (question.allowCustomAnswer !== false && normalizeDraftAnswer(draft?.customAnswer)) {
    return false;
  }

  const resolvedOptionValue = resolvePendingUserInputOptionValue(question, optionValue);
  return (
    resolvedOptionValue !== null &&
    normalizeSelectedOptionValues(question, draft?.selectedOptionValues).includes(
      resolvedOptionValue,
    )
  );
}

/** Toggles an offered option. An unknown option returns the same draft. */
export function togglePendingUserInputOptionSelection(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  optionValue: string,
): PendingUserInputDraftAnswer {
  const resolvedOptionValue = resolvePendingUserInputOptionValue(question, optionValue);
  if (resolvedOptionValue === null) {
    return draft ?? {};
  }

  if (question.multiSelect) {
    const selectedOptionValues = normalizeSelectedOptionValues(
      question,
      draft?.selectedOptionValues,
    );
    const nextSelectedOptionValues = selectedOptionValues.includes(resolvedOptionValue)
      ? selectedOptionValues.filter((value) => value !== resolvedOptionValue)
      : [...selectedOptionValues, resolvedOptionValue];

    return {
      customAnswer: "",
      ...(nextSelectedOptionValues.length > 0
        ? { selectedOptionValues: nextSelectedOptionValues }
        : {}),
    };
  }

  return {
    customAnswer: "",
    selectedOptionValues: [resolvedOptionValue],
  };
}

/**
 * The answers to submit keyed by question id, or null while a question still needs one.
 * An optional single choice left unselected is skipped: it gets no entry.
 */
export function buildPendingUserInputAnswers(
  questions: ReadonlyArray<PendingUserInputQuestion>,
  draftAnswers: Record<string, PendingUserInputDraftAnswer>,
): Record<string, PendingUserInputAnswer> | null {
  const entries: Array<[string, PendingUserInputAnswer]> = [];

  for (const question of questions) {
    const draft = draftAnswers[question.id];
    const answer = resolvePendingUserInputAnswer(question, draft);
    if (answer === null) {
      if (question.required === false && !draft?.attachmentsBlocked) continue;
      return null;
    }
    entries.push([question.id, answer]);
  }

  return Object.fromEntries(entries);
}

const questionMarkdown = unified().use(remarkParse);

export function questionPlainText(markdown: string): string {
  return questionMarkdown
    .parse(markdown)
    .children.map(function text(node: Nodes): string {
      if ("children" in node) return node.children.map(text).join("");
      if ("alt" in node) return node.alt ?? "";
      return "value" in node && node.type !== "html" ? node.value : "";
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function flattenPendingUserInputQuestions(cards: ReadonlyArray<ThreadPendingUserInput>) {
  return [...cards]
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .flatMap((card, cardIndex) => {
      const contextLabel = card.context ? questionPlainText(card.context) : "";
      return card.questions.map((question, questionIndex) => ({
        card,
        cardIndex,
        contextLabel,
        question,
        questionIndex,
        optional: question.required === false,
        key: JSON.stringify([card.requestId, question.id]),
      }));
    });
}

export type PendingUserInputStep = ReturnType<typeof flattenPendingUserInputQuestions>[number];
export type PendingUserInputDraftsByCard = ReadonlyMap<
  RuntimeRequestId,
  Record<string, PendingUserInputDraftAnswer>
>;

// Message-mode payloads omit unanswered optional questions, including empty text and choices.
function resolveStepperAnswer(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  messageMode: boolean,
) {
  const answer = resolvePendingUserInputAnswer(question, draft);
  if (answer === null) return null;
  if (typeof answer !== "string") return answer.length > 0 ? answer : null;
  if (answer.trim().length > 0 || (draft?.attachmentCount ?? 0) > 0) return answer;
  return !messageMode && question.initialAnswer !== undefined && draft?.customAnswer !== undefined
    ? answer
    : null;
}

function isMessageCard(card: ThreadPendingUserInput) {
  return card.responseCapability === "message";
}

export function planPendingUserInputResponses(
  steps: ReadonlyArray<PendingUserInputStep>,
  draftsByCard: PendingUserInputDraftsByCard,
) {
  const ready: Array<{
    card: ThreadPendingUserInput;
    answers: Record<string, PendingUserInputAnswer>;
  }> = [];
  const blocked: PendingUserInputStep[] = [];
  let answerCount = 0;
  let messageCount = 0;
  for (const step of steps) {
    const { card } = step;
    if (step.questionIndex !== 0 || card.responseCapability === "not_resumable") {
      continue;
    }
    const drafts = draftsByCard.get(card.requestId) ?? {};
    const messageMode = isMessageCard(card);
    if (steps.length === 1 && !messageMode) {
      const answers = buildPendingUserInputAnswers(card.questions, drafts);
      if (answers) {
        ready.push({ card, answers });
        answerCount += Object.keys(answers).length;
      }
      continue;
    }
    const entries: Array<[string, PendingUserInputAnswer]> = [];
    let missingRequired = false;
    let attachmentsBlocked = false;
    for (const question of card.questions) {
      const draft = drafts[question.id];
      const answer = resolveStepperAnswer(question, draft, messageMode);
      if (answer !== null) entries.push([question.id, answer]);
      else if (question.required !== false) missingRequired = true;
      attachmentsBlocked ||= draft?.attachmentsBlocked === true;
    }
    if (entries.length === 0) continue;
    if (missingRequired) blocked.push(step);
    if (missingRequired || attachmentsBlocked) continue;

    ready.push({ card, answers: Object.fromEntries(entries) });
    answerCount += entries.length;
    if (messageMode) messageCount += 1;
  }
  return { ready, blocked, answerCount, messageCount };
}

export type PendingUserInputResponsePlan = ReturnType<typeof planPendingUserInputResponses>;

export async function sendReadyUserInputCards(
  plan: PendingUserInputResponsePlan,
  respond: (
    card: ThreadPendingUserInput,
    answers: Record<string, PendingUserInputAnswer>,
  ) => Promise<unknown>,
) {
  for (const { card, answers } of plan.ready) await respond(card, answers);
}

export interface PendingUserInputNavigation {
  readonly active?: { readonly key: string; readonly requestId: RuntimeRequestId } | undefined;
  readonly skipped?: Readonly<Record<string, RuntimeRequestId>>;
}

export function activeUserInputStepIndex(
  steps: ReadonlyArray<PendingUserInputStep>,
  navigation: PendingUserInputNavigation,
) {
  return Math.max(
    0,
    steps.findIndex((step) => step.key === navigation.active?.key),
  );
}

export function moveToUserInputStep(
  navigation: PendingUserInputNavigation,
  steps: ReadonlyArray<PendingUserInputStep>,
  drafts: PendingUserInputDraftsByCard,
  index: number,
): PendingUserInputNavigation {
  const target = steps[index];
  const currentIndex = activeUserInputStepIndex(steps, navigation);
  if (!target || index === currentIndex) return navigation;
  const active = { key: target.key, requestId: target.card.requestId };
  const current = steps[currentIndex];
  if (current?.optional && index > currentIndex) {
    const answer = resolveStepperAnswer(
      current.question,
      drafts.get(current.card.requestId)?.[current.question.id],
      isMessageCard(current.card),
    );
    if (answer === null) {
      return {
        active,
        skipped: { ...navigation.skipped, [current.key]: current.card.requestId },
      };
    }
  }
  return { ...navigation, active };
}

function pendingUserInputStepAnswer(
  step: PendingUserInputStep,
  drafts: PendingUserInputDraftsByCard,
) {
  const draft = drafts.get(step.card.requestId)?.[step.question.id];
  const answer = resolveStepperAnswer(step.question, draft, isMessageCard(step.card));
  if (answer === null) return null;
  const optionLabel = (value: string) =>
    step.question.options.find((option) => (option.value ?? option.label.trim()) === value)
      ?.label ?? value;
  if (typeof answer !== "string") return answer.map(optionLabel).join(", ");
  return answer === draft?.customAnswer?.trim() ? answer : optionLabel(answer);
}

function pendingUserInputCardLabel(step: PendingUserInputStep, resolve: M = mFallback) {
  return step.contextLabel || resolve(msg`Card ${{ n: step.cardIndex + 1 }}`);
}

export function pendingUserInputHeaderCardLabel(
  step: PendingUserInputStep,
  multipleCards: boolean,
  resolve: M = mFallback,
) {
  return multipleCards && !step.card.context ? pendingUserInputCardLabel(step, resolve) : null;
}

export function pendingUserInputStepLabel(n: number, total: number, resolve: M = mFallback) {
  return resolve(msg`Question ${{ n }} of ${{ total }}`);
}

export function pendingUserInputStepStatus(
  step: PendingUserInputStep,
  drafts: PendingUserInputDraftsByCard,
  navigation: PendingUserInputNavigation,
  resolve: M = mFallback,
) {
  const answer = pendingUserInputStepAnswer(step, drafts);
  if (answer !== null) {
    return { state: "answered", label: answer || resolve(msg("Answered")) } as const;
  }
  return step.optional && navigation.skipped?.[step.key]
    ? ({ state: "skipped", label: resolve(msg("Skipped")) } as const)
    : ({
        state: "open",
        label: resolve(msg({ context: "unanswered question status" })`Open`),
      } as const);
}

export function pendingUserInputGroupLabel(step: PendingUserInputStep, resolve: M = mFallback) {
  const n = step.card.questions.length;
  const count = resolve(
    msg`${plural(
      { n },
      {
        one: part`${{ n }} question`,
        other: part`${{ n }} questions`,
      },
    )}`,
  );
  return `${pendingUserInputCardLabel(step, resolve)} · ${count}`;
}

export function pendingUserInputSendLabel(n: number, resolve: M = mFallback) {
  return n === 0
    ? resolve(msg("Answer to send"))
    : resolve(
        msg`${plural(
          { n },
          {
            one: part`Send ${{ n }} answer`,
            other: part`Send ${{ n }} answers`,
          },
        )}`,
      );
}

export function pendingUserInputSendHints(
  plan: PendingUserInputResponsePlan,
  resolve: M = mFallback,
) {
  const hints = plan.blocked.map((step) => {
    const card = pendingUserInputCardLabel(step, resolve);
    return { key: step.key, text: resolve(msg`${{ card }}: answer every question to send it`) };
  });
  if (plan.messageCount > 1) {
    hints.unshift({
      key: "messages",
      text: resolve(msg`Sends ${{ n: plan.messageCount }} messages, one per card`),
    });
  }
  return hints;
}
