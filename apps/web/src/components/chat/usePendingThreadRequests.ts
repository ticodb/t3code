import { useMessages, msg } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ThreadId,
  type UserInputAttachments,
} from "@t3tools/contracts";
import {
  derivePendingThreadRequests,
  questionAnswerModel,
  seedUserInputDraftAnswers,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useRef, useState, type RefObject, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  type ComposerThreadDraftState,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { composerDraftContentChanged } from "./composerSend.logic";
import {
  activeUserInputStepIndex,
  flattenPendingUserInputQuestions,
  moveToUserInputStep,
  planPendingUserInputResponses,
  sendReadyUserInputCards,
  type PendingUserInputNavigation,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  carryDisplacedCustomAnswerIntoPrompt,
  withdrawDisplacedCustomAnswerFromPrompt,
  derivePendingUserInputProgress,
  answerContextRecords,
  projectPendingUserInputAnswer,
  threadContextsReferencedByAnswer,
} from "../../pendingUserInput";
import {
  changeQuestionAttachmentPreparation,
  hasActiveVoiceInputForQuestionRequest,
  moveDraftAttachments,
  questionAttachmentDraftId,
  setQuestionAttachmentsAside,
  usePendingUserInputAnswers,
  usePendingUserInputNavigation,
  useQuestionAttachmentPreparation,
} from "../../questionAttachments";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  type PendingUserInput,
} from "../../session-logic";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { toastManager } from "../ui/toast";

import type { ChatComposerHandle } from "./ChatComposer";
import { returnPreparingComposerImagesFromThread } from "./preparingComposerImages";
import { notifyIfDraftWorkPending } from "./pendingDraftWork";

const EMPTY_PENDING_USER_INPUT_ANSWERS: Record<string, PendingUserInputDraftAnswer> = {};
const EMPTY_NAVIGATION: PendingUserInputNavigation = {};
const NO_PENDING_REQUESTS = { approvals: [], userInputs: [] } as const;
const NO_PENDING_APPROVALS: ReturnType<typeof derivePendingApprovals> = [];
const NO_USER_INPUT_RESPONSES: ReadonlyArray<RuntimeRequestId> = [];
const NO_PENDING_USER_INPUTS: ReturnType<typeof derivePendingUserInputs> = [];

interface PendingUserInputDraftScope {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId: ThreadId | null;
  readonly pendingUserInputs: ReadonlyArray<PendingUserInput>;
  readonly supportsQuestionAttachments: boolean;
}

function pendingUserInputDraftKeys(scope: PendingUserInputDraftScope) {
  const { environmentId, activeThreadId, pendingUserInputs } = scope;
  return activeThreadId
    ? pendingUserInputs.flatMap((card) =>
        card.questions.map((question) =>
          questionAttachmentDraftId(environmentId, activeThreadId, card.requestId, question.id),
        ),
      )
    : [];
}

const selectUserInputDrafts =
  (scope: PendingUserInputDraftScope) =>
  (state: ReturnType<typeof usePendingUserInputAnswers.getState>) =>
    Object.fromEntries(
      scope.pendingUserInputs.map((card) => {
        const key = userInputDraftKey(scope.environmentId, scope.activeThreadId, card.requestId);
        return [key, state[key]];
      }),
    );

const selectQuestionComposerDrafts =
  (keys: ReadonlyArray<string>) =>
  (state: { readonly draftsByThreadKey: Record<string, ComposerThreadDraftState> }) =>
    Object.fromEntries(keys.map((key) => [key, state.draftsByThreadKey[key]]));

const selectQuestionUploadsBlocked =
  (
    keys: ReadonlyArray<string>,
    questionComposerDrafts: Record<string, ComposerThreadDraftState | undefined>,
    environmentId: EnvironmentId,
  ) =>
  (state: ReturnType<typeof useAttachmentUploadStore.getState>) =>
    Object.fromEntries(
      keys.map((key) => {
        const draft = questionComposerDrafts[key];
        const attachments = draft ? [...draft.images, ...draft.files] : [];
        return [
          key,
          attachments.some((attachment) => {
            const upload = state.uploadsByImageId[attachment.id];
            return upload?.status !== "ready" || upload.environmentId !== environmentId;
          }),
        ];
      }),
    );

const selectQuestionPreparations =
  (keys: ReadonlyArray<string>) => (state: { readonly counts: Record<string, number> }) =>
    Object.fromEntries(keys.map((key) => [key, state.counts[key] ?? 0]));

function deriveActivePendingDraft(
  scope: PendingUserInputDraftScope,
  steps: ReturnType<typeof flattenPendingUserInputQuestions>,
  storedDrafts: ReturnType<ReturnType<typeof selectUserInputDrafts>>,
  navigation: PendingUserInputNavigation,
  questionComposerDrafts: Record<string, ComposerThreadDraftState | undefined>,
  questionUploadsBlocked: Record<string, boolean>,
  questionPreparations: Record<string, number>,
) {
  const { environmentId, activeThreadId, pendingUserInputs, supportsQuestionAttachments } = scope;
  const draftsByCard = new Map<RuntimeRequestId, Record<string, PendingUserInputDraftAnswer>>();
  if (activeThreadId) {
    for (const card of pendingUserInputs) {
      const requestKey = userInputDraftKey(environmentId, activeThreadId, card.requestId);
      const answers = seedUserInputDraftAnswers(card.questions, storedDrafts[requestKey] ?? {});
      draftsByCard.set(
        card.requestId,
        Object.fromEntries(
          card.questions.map((question) => {
            const key = questionAttachmentDraftId(
              environmentId,
              activeThreadId,
              card.requestId,
              question.id,
            );
            const draft = questionComposerDrafts[key];
            const attachmentCount = draft ? draft.images.length + draft.files.length : 0;
            return [
              question.id,
              {
                ...answers[question.id],
                attachmentCount,
                attachmentsBlocked:
                  (attachmentCount > 0 && !supportsQuestionAttachments) ||
                  (questionPreparations[key] ?? 0) > 0 ||
                  questionUploadsBlocked[key] === true,
              },
            ];
          }),
        ),
      );
    }
  }

  const activePendingQuestionIndex = activeUserInputStepIndex(steps, navigation);
  const activeStep = steps[activePendingQuestionIndex];
  const activePendingUserInput = activeStep?.card ?? null;
  const activePendingDraftAnswers =
    (activeStep && draftsByCard.get(activeStep.card.requestId)) ?? EMPTY_PENDING_USER_INPUT_ANSWERS;
  const activePendingProgress = activeStep
    ? derivePendingUserInputProgress(
        activeStep.card.questions,
        activePendingDraftAnswers,
        activeStep.questionIndex,
      )
    : null;
  return {
    steps,
    navigation,
    draftsByCard,
    activePendingUserInput,
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    activePendingProgress,
  };
}

/**
 * Question drafts change on every keystroke, so the composer subscribes to them rather than the chat view.
 */
export function usePendingUserInputDraft(scope: PendingUserInputDraftScope) {
  const { pendingUserInputs } = scope;
  const steps = flattenPendingUserInputQuestions(pendingUserInputs);
  const keys = pendingUserInputDraftKeys(scope);
  const navigationKey = userInputDraftKey(scope.environmentId, scope.activeThreadId, undefined);
  const navigation = usePendingUserInputNavigation(
    (state) => state[navigationKey] ?? EMPTY_NAVIGATION,
  );
  const storedDrafts = usePendingUserInputAnswers(useShallow(selectUserInputDrafts(scope)));
  const questionComposerDrafts = useComposerDraftStore(
    useShallow(selectQuestionComposerDrafts(keys)),
  );
  const questionUploadsBlocked = useAttachmentUploadStore(
    useShallow(selectQuestionUploadsBlocked(keys, questionComposerDrafts, scope.environmentId)),
  );
  const questionPreparations = useQuestionAttachmentPreparation(
    useShallow(selectQuestionPreparations(keys)),
  );
  return deriveActivePendingDraft(
    scope,
    steps,
    storedDrafts,
    navigation,
    questionComposerDrafts,
    questionUploadsBlocked,
    questionPreparations,
  );
}

// Request callbacks read drafts when called, so the chat view never subscribes to them.
function readPendingUserInputDraft(
  scope: PendingUserInputDraftScope,
  steps: ReturnType<typeof flattenPendingUserInputQuestions>,
) {
  const keys = pendingUserInputDraftKeys(scope);
  const navigationKey = userInputDraftKey(scope.environmentId, scope.activeThreadId, undefined);
  const questionComposerDrafts = selectQuestionComposerDrafts(keys)(
    useComposerDraftStore.getState(),
  );
  return deriveActivePendingDraft(
    scope,
    steps,
    usePendingUserInputAnswers.getState(),
    usePendingUserInputNavigation.getState()[navigationKey] ?? EMPTY_NAVIGATION,
    questionComposerDrafts,
    selectQuestionUploadsBlocked(
      keys,
      questionComposerDrafts,
      scope.environmentId,
    )(useAttachmentUploadStore.getState()),
    selectQuestionPreparations(keys)(useQuestionAttachmentPreparation.getState()),
  );
}

function makePendingCustomAnswerSetter(input: {
  readonly readActive: () => {
    activePendingUserInput: PendingUserInput | null;
    activePendingRequestKey: string;
  };
  readonly writePrompt: (prompt: string) => void;
  readonly withdrawRestoredAnswer: (key: string, value: string) => void;
  readonly setPendingUserInputAnswersByRequestId: (
    update: SetStateAction<Record<string, Record<string, PendingUserInputDraftAnswer>>>,
  ) => void;
}) {
  return (questionId: string, value: string) => {
    const { activePendingUserInput, activePendingRequestKey } = input.readActive();
    if (!activePendingUserInput) {
      return;
    }
    const question = activePendingUserInput.questions.find((entry) => entry.id === questionId);
    if (!question || question.allowCustomAnswer === false) {
      return;
    }
    input.writePrompt(value);
    input.withdrawRestoredAnswer(`${activePendingRequestKey}:${questionId}`, value);
    input.setPendingUserInputAnswersByRequestId((existing) => ({
      ...existing,
      [activePendingRequestKey]: {
        ...existing[activePendingRequestKey],
        [questionId]: setPendingUserInputCustomAnswer(
          question,
          existing[activePendingRequestKey]?.[questionId],
          value,
        ),
      },
    }));
    // Resetting selection before rendering can re-enter Lexical with stale skill-token offsets.
  };
}

export function usePendingThreadRequests(input: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadId: ThreadId | null;
  readonly serverProjection: ThreadStructure | null;
  readonly supportsQuestionAttachments: boolean;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly setComposerDraftPrompt: (target: ScopedThreadRef | DraftId, prompt: string) => void;
  readonly promptRef: { current: string };
  readonly composerRef: RefObject<ChatComposerHandle | null>;
  readonly setThreadError: (threadId: ThreadId, error: string | null) => void;
}) {
  const m = useMessages();
  const {
    environmentId,
    activeThreadId,
    serverProjection,
    supportsQuestionAttachments,
    composerDraftTarget,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError,
  } = input;
  const respondToThreadApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToThreadUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissThreadUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const userInputBatchesInFlight = useRef(new Set<string>());
  // In the order the text went into the thread draft, which is how a copy is found again.
  const displacedAnswers = useRef<
    Array<{
      readonly draft: string;
      readonly key: string;
      readonly text: string;
      readonly attachmentIds: ReadonlyArray<string>;
      readonly questionTarget: ReturnType<typeof questionAttachmentDraftId> | null;
    }>
  >([]);
  // This hook outlives a thread switch, and each thread has its own draft.
  const displacedDraftKey =
    typeof composerDraftTarget === "string"
      ? composerDraftTarget
      : `${composerDraftTarget.environmentId}:${composerDraftTarget.threadId}`;
  const [respondingRequestIds, setRespondingRequestIds] = useState<RuntimeRequestId[]>([]);
  const [respondingUserInputBatches, setRespondingUserInputBatches] = useState<
    ReadonlyMap<string, ReadonlyArray<RuntimeRequestId>>
  >(new Map());
  const setPendingUserInputAnswersByRequestId = usePendingUserInputAnswers.setState;
  const pendingRequests =
    serverProjection !== null && serverProjection.thread.id === activeThreadId
      ? derivePendingThreadRequests(serverProjection)
      : NO_PENDING_REQUESTS;
  // The projection changes on every streamed event, so shared empties keep the
  // composer and approval panel from re-rendering while nothing is pending.
  const pendingApprovals =
    pendingRequests.approvals.length === 0
      ? NO_PENDING_APPROVALS
      : derivePendingApprovals(pendingRequests.approvals);
  const pendingUserInputs =
    pendingRequests.userInputs.length === 0
      ? NO_PENDING_USER_INPUTS
      : derivePendingUserInputs(pendingRequests.userInputs);
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const navigationKey = userInputDraftKey(environmentId, activeThreadId, undefined);
  const respondingUserInputRequestIds =
    respondingUserInputBatches.get(navigationKey) ?? NO_USER_INPUT_RESPONSES;
  const draftScope = {
    environmentId,
    activeThreadId,
    pendingUserInputs,
    supportsQuestionAttachments,
  };
  const steps = flattenPendingUserInputQuestions(pendingUserInputs);
  const readDraft = () => readPendingUserInputDraft(draftScope, steps);
  const readActive = () => {
    const navigation = usePendingUserInputNavigation.getState()[navigationKey] ?? EMPTY_NAVIGATION;
    const activePendingUserInput = steps[activeUserInputStepIndex(steps, navigation)]?.card ?? null;
    return {
      activePendingUserInput,
      activePendingRequestKey: userInputDraftKey(
        environmentId,
        activeThreadId,
        activePendingUserInput?.requestId,
      ),
    };
  };
  const runUserInputBatch = async (
    requestIds: ReadonlyArray<RuntimeRequestId>,
    run: () => Promise<unknown>,
  ) => {
    if (requestIds.length === 0 || userInputBatchesInFlight.current.has(navigationKey)) return;
    userInputBatchesInFlight.current.add(navigationKey);
    setRespondingUserInputBatches((current) => new Map(current).set(navigationKey, requestIds));
    return run().finally(() => {
      userInputBatchesInFlight.current.delete(navigationKey);
      setRespondingUserInputBatches((current) => {
        const next = new Map(current);
        next.delete(navigationKey);
        return next;
      });
    });
  };
  const activePendingApproval = pendingApprovals[0] ?? null;

  const onRespondToApproval = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ) => {
    if (!activeThreadId || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    if (
      pendingApprovals.find((approval) => approval.requestId === requestId)?.responseCapability !==
      "live"
    )
      return;

    setRespondingRequestIds((existing) =>
      existing.includes(requestId) ? existing : [...existing, requestId],
    );
    const result = await respondToThreadApproval({
      environmentId,
      input: {
        threadId: activeThreadId,
        requestId,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThreadId,
        thrownErrorMessage(error, m) ?? m(msg("Failed to submit approval decision.")),
      );
    }
    setRespondingRequestIds((existing) => existing.filter((id) => id !== requestId));
    return result;
  };
  const onRespondToApprovalStable = useStableCallback(onRespondToApproval);

  const onRespondToUserInput = async (
    requestId: RuntimeRequestId,
    answers: Record<string, unknown>,
  ) => {
    if (!activeThreadId || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    const pendingInput = pendingUserInputs.find((input) => input.requestId === requestId);
    if (!pendingInput || pendingInput.responseCapability === "not_resumable") return;
    if (
      hasActiveVoiceInputForQuestionRequest(
        environmentId,
        activeThreadId,
        requestId,
        pendingInput.questions,
      )
    )
      return;
    const answerDraftKey = userInputDraftKey(environmentId, activeThreadId, requestId);
    const answerDraftBeforePreparation = usePendingUserInputAnswers.getState()[answerDraftKey];
    const attachmentsByQuestionId = new Map<string, UserInputAttachments[string]>();
    const providerAnswers = { ...answers };
    const threadDraft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    const pick =
      typeof composerDraftTarget !== "string" &&
      threadDraft?.modelSelectionExplicit &&
      threadDraft.activeProvider
        ? threadDraft.modelSelectionByProvider[threadDraft.activeProvider]
        : undefined;
    const questionDrafts = pendingInput.questions.map((question) => {
      const target = questionAttachmentDraftId(
        environmentId,
        activeThreadId,
        requestId,
        question.id,
      );
      const draft = useComposerDraftStore.getState().getComposerDraft(target);
      return { question, target, draft };
    });
    for (const { question, target, draft } of questionDrafts) {
      if ((useQuestionAttachmentPreparation.getState().counts[target] ?? 0) > 0) return;
      // A skipped optional question has no entry and must not gain an undefined one.
      if (Object.hasOwn(answers, question.id)) {
        providerAnswers[question.id] = projectPendingUserInputAnswer(
          answers[question.id],
          answerContextRecords(draft, threadDraft),
        );
      }
      const attachments = draft ? [...draft.images, ...draft.files] : [];
      if (attachments.length === 0) continue;
      await refreshExpiredAttachmentUploads({
        environmentId,
        images: attachments,
        draftTarget: target,
      });
      if (
        composerDraftContentChanged(
          draft,
          useComposerDraftStore.getState().getComposerDraft(target),
        )
      ) {
        setThreadError(
          activeThreadId,
          m(msg("Answer changed while preparing attachments. Review it and send again.")),
        );
        return;
      }
      const uploaded = getUploadedAttachments({ environmentId, images: attachments });
      if (!uploaded) {
        setThreadError(
          activeThreadId,
          m(msg("Wait for attachments to finish uploading, or remove failed uploads.")),
        );
        return;
      }
      attachmentsByQuestionId.set(question.id, uploaded as UserInputAttachments[string]);
    }
    if (
      usePendingUserInputAnswers.getState()[answerDraftKey] !== answerDraftBeforePreparation ||
      questionDrafts.some(
        ({ target, draft }) =>
          (useQuestionAttachmentPreparation.getState().counts[target] ?? 0) > 0 ||
          composerDraftContentChanged(
            draft,
            useComposerDraftStore.getState().getComposerDraft(target),
          ),
      )
    ) {
      setThreadError(
        activeThreadId,
        m(msg("Answer changed while preparing attachments. Review it and send again.")),
      );
      return;
    }
    if (questionDrafts.some(({ target }) => notifyIfDraftWorkPending(target, m))) return;
    const result = await respondToThreadUserInput({
      environmentId,
      input: {
        threadId: activeThreadId,
        requestId,
        answers: providerAnswers,
        ...questionAnswerModel(pendingInput, serverProjection?.thread.modelSelection, pick),
        ...(attachmentsByQuestionId.size > 0
          ? { attachmentsByQuestionId: Object.fromEntries(attachmentsByQuestionId) }
          : {}),
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThreadId,
        thrownErrorMessage(error, m) ?? m(msg("Failed to submit user input.")),
      );
    }
    return result;
  };

  const dismissUserInput = async (requestId: RuntimeRequestId) => {
    if (!activeThreadId || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;

    const result = await dismissThreadUserInput({
      environmentId,
      input: { threadId: activeThreadId, requestId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThreadId,
        thrownErrorMessage(error, m) ?? m(msg("Failed to dismiss the question.")),
      );
    }
    return result;
  };
  const onDismissUserInput = useStableCallback((requestId: RuntimeRequestId) =>
    runUserInputBatch([requestId], () => dismissUserInput(requestId)),
  );
  const onDismissAllUserInputs = useStableCallback(() =>
    runUserInputBatch(
      pendingUserInputs.map((card) => card.requestId),
      async () => {
        for (const card of pendingUserInputs) {
          if (card.dismissible) await dismissUserInput(card.requestId);
        }
      },
    ),
  );

  const moveToStep = (index: number) => {
    const { navigation, draftsByCard } = readDraft();
    const next = moveToUserInputStep(navigation, steps, draftsByCard, index);
    if (next !== navigation) usePendingUserInputNavigation.setState({ [navigationKey]: next });
  };
  const onJumpToPendingUserInputQuestion = useStableCallback(moveToStep);

  const onSelectActivePendingUserInputOption = (questionId: string, optionValue: string) => {
    const { activePendingUserInput, activePendingRequestKey } = readActive();
    const question = activePendingUserInput?.questions.find((entry) => entry.id === questionId);
    if (!activePendingUserInput || !question) return false;
    // The option replaces the custom answer. Anything typed there is the user's text, so it
    // goes back to the thread draft instead of vanishing, with what was attached to it.
    const displacedAnswer = readDraft().activePendingDraftAnswers[questionId]?.customAnswer;
    const currentPrompt =
      useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const nextPrompt = carryDisplacedCustomAnswerIntoPrompt(currentPrompt, displacedAnswer);
    const questionTarget = activeThreadId
      ? questionAttachmentDraftId(
          environmentId,
          activeThreadId,
          activePendingUserInput.requestId,
          questionId,
        )
      : null;
    // The answer can be attachments alone, so they leave the question with or without text.
    // Without room for them the option is not taken: they would be sent with it.
    const attachmentIds =
      activeThreadId && questionTarget
        ? setQuestionAttachmentsAside(questionTarget, composerDraftTarget, {
            environmentId,
            threadId: activeThreadId,
          })
        : [];
    if (attachmentIds === null) {
      toastManager.add({
        type: "error",
        title: m(msg("The attachment limit has been reached.")),
        data: { threadRef: activeThreadId ? { environmentId, threadId: activeThreadId } : null },
      });
      return false;
    }
    if (nextPrompt !== currentPrompt || attachmentIds.length > 0) {
      if (nextPrompt !== currentPrompt) setComposerDraftPrompt(composerDraftTarget, nextPrompt);
      displacedAnswers.current.push({
        draft: displacedDraftKey,
        key: `${activePendingRequestKey}:${questionId}`,
        text: displacedAnswer ?? "",
        questionTarget,
        attachmentIds,
      });
      if (nextPrompt !== currentPrompt) {
        toastManager.add({
          type: "info",
          title: m(msg("Your typed text was set aside")),
          description: m(msg("It will be back in the composer once the question is answered.")),
          data: { threadRef: activeThreadId ? { environmentId, threadId: activeThreadId } : null },
        });
      }
      if (questionTarget) {
        const store = useComposerDraftStore.getState();
        store.addThreadContexts(
          composerDraftTarget,
          threadContextsReferencedByAnswer(
            displacedAnswer ?? "",
            store.getComposerDraft(questionTarget)?.threadContexts ?? [],
          ),
          { appendReference: false },
        );
      }
    }
    setPendingUserInputAnswersByRequestId((existing) => ({
      ...existing,
      [activePendingRequestKey]: {
        ...existing[activePendingRequestKey],
        [questionId]: togglePendingUserInputOptionSelection(
          question,
          existing[activePendingRequestKey]?.[questionId],
          optionValue,
        ),
      },
    }));
    promptRef.current = "";
    composerRef.current?.resetCursorState({ cursor: 0 });
    return true;
  };
  const onSelectActivePendingUserInputOptionStable = useStableCallback(
    onSelectActivePendingUserInputOption,
  );

  const writePrompt = useStableCallback((prompt: string) => {
    promptRef.current = prompt;
  });
  // Undo can put set-aside text back into the answer; left in the draft too, it is sent twice.
  const withdrawRestoredAnswer = useStableCallback((key: string, value: string) => {
    const entries = displacedAnswers.current;
    const index = entries.findLastIndex(
      (entry) =>
        entry.draft === displacedDraftKey &&
        entry.key === key &&
        entry.text.trim() === value.trim(),
    );
    const displaced = entries[index];
    if (displaced === undefined) return;
    const later = entries
      .slice(index + 1)
      .filter((entry) => entry.draft === displaced.draft)
      .map((entry) => entry.text);
    displacedAnswers.current = entries.filter((entry) => entry !== displaced);
    const currentPrompt =
      useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)?.prompt ?? "";
    const nextPrompt = withdrawDisplacedCustomAnswerFromPrompt(
      currentPrompt,
      displaced.text,
      later,
    );
    if (nextPrompt !== currentPrompt) setComposerDraftPrompt(composerDraftTarget, nextPrompt);
    if (activeThreadId && displaced.questionTarget && displaced.attachmentIds.length > 0) {
      const questionTarget = displaced.questionTarget;
      const ids = new Set(displaced.attachmentIds);
      const moved = moveDraftAttachments(composerDraftTarget, questionTarget, ids);
      for (const id of moved) ids.delete(id);
      // Images set aside while preparing finish, or are still preparing, in the thread draft.
      if (ids.size > 0) {
        const thread = { environmentId, threadId: activeThreadId };
        for (const id of moveDraftAttachments(thread, questionTarget, ids)) ids.delete(id);
        const preparing = returnPreparingComposerImagesFromThread(thread, questionTarget, ids);
        changeQuestionAttachmentPreparation(questionTarget, preparing.length);
      }
    }
  });
  const onChangeActivePendingUserInputCustomAnswer = makePendingCustomAnswerSetter({
    readActive,
    writePrompt,
    withdrawRestoredAnswer,
    setPendingUserInputAnswersByRequestId,
  });

  const onSendPendingUserInputAnswers = useStableCallback(() => {
    const { draftsByCard } = readDraft();
    const plan = planPendingUserInputResponses(steps, draftsByCard);
    return runUserInputBatch(
      plan.ready.map(({ card }) => card.requestId),
      () =>
        sendReadyUserInputCards(plan, (card, answers) =>
          onRespondToUserInput(card.requestId, answers),
        ),
    );
  });

  const onAdvanceActivePendingUserInput = () => {
    if (userInputBatchesInFlight.current.has(navigationKey)) return;
    const { activePendingUserInput, activePendingProgress, activePendingQuestionIndex } =
      readDraft();
    if (!activePendingProgress || activePendingUserInput?.responseCapability === "not_resumable")
      return;
    if (
      activeThreadId &&
      activePendingProgress.activeQuestion &&
      activePendingUserInput &&
      notifyIfDraftWorkPending(
        questionAttachmentDraftId(
          environmentId,
          activeThreadId,
          activePendingUserInput.requestId,
          activePendingProgress.activeQuestion.id,
        ),
        m,
      )
    )
      return;
    if (activePendingQuestionIndex === steps.length - 1) {
      void onSendPendingUserInputAnswers();
    } else if (activePendingProgress.canAdvance) {
      moveToStep(activePendingQuestionIndex + 1);
    }
  };
  const onAdvanceActivePendingUserInputStable = useStableCallback(onAdvanceActivePendingUserInput);
  const onPreviousActivePendingUserInputQuestion = useStableCallback(() => {
    const index = readDraft().activePendingQuestionIndex;
    moveToStep(index - 1);
  });

  return {
    pendingApprovals,
    pendingUserInputs,
    activePendingApproval,
    activePendingUserInput,
    respondingUserInputRequestIds,
    respondingRequestIds,
    onRespondToApproval: onRespondToApprovalStable,
    onDismissUserInput,
    onDismissAllUserInputs,
    onJumpToPendingUserInputQuestion,
    onSendPendingUserInputAnswers,
    onSelectActivePendingUserInputOption: onSelectActivePendingUserInputOptionStable,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onAdvanceActivePendingUserInputStable,
    onPreviousActivePendingUserInputQuestion,
  };
}
