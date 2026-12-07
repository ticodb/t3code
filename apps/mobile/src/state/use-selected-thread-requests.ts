import * as Dialog from "../components/ui/Dialog";
import { msg } from "gt-react-native";
import { m } from "../i18n/messages";
import { useServerConfigs } from "./entities";
import {
  questionAttachmentDraftKey,
  questionAttachmentDraftPrefix,
  questionAttachmentPreparationAtom,
} from "./question-attachments";
import {
  appendUnsentQuestionAttachments,
  resolveQuestionImagePreparations,
} from "./question-attachment-preparation";
import { scopedThreadKey } from "../lib/scopedEntities";
import {
  clearComposerDraft,
  composerDraftsAtom,
  questionAttachmentDraftsAtom,
} from "./use-composer-drafts";
import {
  composerAttachmentUploadsAtom,
  composerAttachmentUploadBlockReason,
  composerAttachmentsStillUploading,
} from "./composer-attachment-uploads";
import { useAtomValue } from "@effect/atom-react";
import { useMemo, useRef, useState } from "react";

import {
  type EnvironmentId,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  type PendingThreadRequests,
  type ThreadUserInputQuestion,
  onThreadRequestsResolved,
  pruneResolvedUserInputDrafts,
  resolvedQuestionDraftKeys,
  seedUserInputDraftAnswers,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { threadEnvironment } from "./threads";
import {
  flattenPendingUserInputQuestions,
  planPendingUserInputResponses,
  sendReadyUserInputCards,
  type PendingUserInputAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import { appAtomRegistry } from "./atom-registry";
import { useSelectedThreadPendingRequests } from "./use-thread-detail";
import { useThreadSelection } from "./use-thread-selection";
import { useAtomCommand } from "./use-atom-command";
import { readEnvironmentScope } from "./session";

const EMPTY_PENDING_REQUESTS: PendingThreadRequests = { approvals: [], userInputs: [] };

const userInputDraftsByRequestKeyAtom = Atom.make<
  Record<string, Record<string, PendingUserInputDraftAnswer>>
>({}).pipe(Atom.keepAlive, Atom.withLabel("mobile:user-input-drafts"));

// Writes start from the suggested answer the user was looking at.
function seededDraft(
  drafts: Record<string, PendingUserInputDraftAnswer> | undefined,
  question: ThreadUserInputQuestion,
): PendingUserInputDraftAnswer | undefined {
  return seedUserInputDraftAnswers([question], drafts ?? {})[question.id];
}

function setUserInputDraftOption(
  requestKey: string,
  question: ThreadUserInputQuestion,
  value: string,
): void {
  const current = appAtomRegistry.get(userInputDraftsByRequestKeyAtom);
  appAtomRegistry.set(userInputDraftsByRequestKeyAtom, {
    ...current,
    [requestKey]: {
      ...current[requestKey],
      [question.id]: togglePendingUserInputOptionSelection(
        question,
        seededDraft(current[requestKey], question),
        value,
      ),
    },
  });
}

function setUserInputDraftCustomAnswer(
  requestKey: string,
  question: ThreadUserInputQuestion,
  customAnswer: string,
): void {
  const current = appAtomRegistry.get(userInputDraftsByRequestKeyAtom);
  appAtomRegistry.set(userInputDraftsByRequestKeyAtom, {
    ...current,
    [requestKey]: {
      ...current[requestKey],
      [question.id]: setPendingUserInputCustomAnswer(
        question,
        seededDraft(current[requestKey], question),
        customAnswer,
      ),
    },
  });
}

/** Drops a thread's answer and attachment drafts for every request outside `retainedDraftRequestIds`. */
function pruneResolvedRequestDrafts(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  retainedDraftRequestIds: ReadonlyArray<RuntimeRequestId>,
  unansweredRequestIds: ReadonlyArray<RuntimeRequestId> = [],
): void {
  const drafts = appAtomRegistry.get(userInputDraftsByRequestKeyAtom);
  const prunedDrafts = pruneResolvedUserInputDrafts(
    drafts,
    environmentId,
    threadId,
    retainedDraftRequestIds,
  );
  if (prunedDrafts !== drafts) appAtomRegistry.set(userInputDraftsByRequestKeyAtom, prunedDrafts);

  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  const attachmentDrafts = appAtomRegistry.get(questionAttachmentDraftsAtom(prefix));
  const counts = { ...appAtomRegistry.get(questionAttachmentPreparationAtom) };
  let changed = false;
  const resolved = resolvedQuestionDraftKeys(
    new Set([...Object.keys(attachmentDrafts), ...Object.keys(counts)]),
    prefix,
    retainedDraftRequestIds,
  );
  const discard = new Set(resolvedQuestionDraftKeys(resolved, prefix, unansweredRequestIds));
  const threadKey = scopedThreadKey(environmentId, threadId);
  for (const key of resolved) {
    resolveQuestionImagePreparations(key, discard.has(key) ? null : threadKey);
    if (attachmentDrafts[key]) clearComposerDraft(key);
    if (key in counts) {
      delete counts[key];
      changed = true;
    }
  }
  if (changed) appAtomRegistry.set(questionAttachmentPreparationAtom, counts);
}

/**
 * Stop cancels an open question and a provider timeout expires it; neither sent
 * its attachments, so they move to the thread's own draft before pruning.
 */
function returnUnsentAttachmentsToThreadDraft(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  unansweredRequestIds: ReadonlyArray<RuntimeRequestId>,
): void {
  if (unansweredRequestIds.length === 0) return;
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  const drafts = appAtomRegistry.get(questionAttachmentDraftsAtom(prefix));
  const otherRequestKeys = new Set(
    resolvedQuestionDraftKeys(Object.keys(drafts), prefix, unansweredRequestIds),
  );
  const attachments = Object.entries(drafts).flatMap(([key, draft]) =>
    otherRequestKeys.has(key) ? [] : draft.attachments,
  );
  appendUnsentQuestionAttachments(scopedThreadKey(environmentId, threadId), attachments);
}

/**
 * An option replaced the question's typed answer, so what was attached to that answer
 * moves to the thread's own draft; left on the question, it would be sent with the option.
 */
function setQuestionAttachmentsAside(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  questionId: string,
): void {
  const key = questionAttachmentDraftKey(environmentId, threadId, requestId, questionId);
  const threadKey = scopedThreadKey(environmentId, threadId);
  // Resolved preparations no longer lower the question's count themselves.
  resolveQuestionImagePreparations(key, threadKey);
  const { [key]: preparing, ...counts } = appAtomRegistry.get(questionAttachmentPreparationAtom);
  if (preparing !== undefined) appAtomRegistry.set(questionAttachmentPreparationAtom, counts);
  const attachments = appAtomRegistry.get(composerDraftsAtom)[key]?.attachments ?? [];
  if (attachments.length === 0) return;
  appendUnsentQuestionAttachments(threadKey, attachments);
  clearComposerDraft(key);
}

// Resolution can come from anywhere: another device, an interrupt, the turn
// ending, or a reload over drafts for requests that resolved meanwhile.
onThreadRequestsResolved(
  ({ environmentId, threadId, retainedDraftRequestIds, unansweredRequestIds }) => {
    returnUnsentAttachmentsToThreadDraft(environmentId, threadId, unansweredRequestIds);
    pruneResolvedRequestDrafts(
      environmentId,
      threadId,
      retainedDraftRequestIds,
      unansweredRequestIds,
    );
  },
);

export function useSelectedThreadRequests() {
  const respondToApproval = useAtomCommand(
    threadEnvironment.respondToApproval,
    "thread approval response",
  );
  const respondToUserInput = useAtomCommand(
    threadEnvironment.respondToUserInput,
    "thread user input response",
  );
  const dismissUserInput = useAtomCommand(
    threadEnvironment.dismissUserInput,
    "thread user input dismissal",
  );
  const { selectedThread: selectedThreadShell } = useThreadSelection();
  const pendingRequests = useSelectedThreadPendingRequests();
  const userInputDraftsByRequestKey = useAtomValue(userInputDraftsByRequestKeyAtom);
  const userInputBatchesInFlight = useRef(new Set<string>());
  const [respondingApprovalId, setRespondingApprovalId] = useState<RuntimeRequestId | null>(null);
  const [respondingUserInputKeys, setRespondingUserInputKeys] = useState<ReadonlySet<string>>(
    new Set(),
  );

  const activePendingApprovals = pendingRequests?.approvals ?? EMPTY_PENDING_REQUESTS.approvals;
  const activePendingApproval = activePendingApprovals[0] ?? null;
  const activePendingUserInputs = pendingRequests?.userInputs ?? EMPTY_PENDING_REQUESTS.userInputs;
  const steps = useMemo(
    () => flattenPendingUserInputQuestions(activePendingUserInputs),
    [activePendingUserInputs],
  );
  const activePendingUserInput = steps[0]?.card ?? null;
  const userInputScope = selectedThreadShell
    ? scopedThreadKey(selectedThreadShell.environmentId, selectedThreadShell.id)
    : null;
  const isRespondingToUserInput =
    userInputScope !== null && respondingUserInputKeys.has(userInputScope);
  const questionServerConfigs = useServerConfigs();
  const attachmentDrafts = useAtomValue(
    questionAttachmentDraftsAtom(
      selectedThreadShell
        ? questionAttachmentDraftPrefix(selectedThreadShell.environmentId, selectedThreadShell.id)
        : "",
    ),
  );
  const preparationCounts = useAtomValue(questionAttachmentPreparationAtom);
  const uploadStates = useAtomValue(composerAttachmentUploadsAtom);
  const draftsByCard = new Map<RuntimeRequestId, Record<string, PendingUserInputDraftAnswer>>();
  if (selectedThreadShell) {
    const { environmentId, id: threadId } = selectedThreadShell;
    const serverConfig = questionServerConfigs.get(environmentId) ?? null;
    for (const card of activePendingUserInputs) {
      const requestKey = userInputDraftKey(environmentId, threadId, card.requestId);
      const drafts = seedUserInputDraftAnswers(
        card.questions,
        userInputDraftsByRequestKey[requestKey] ?? {},
      );
      draftsByCard.set(
        card.requestId,
        Object.fromEntries(
          card.questions.map((question) => {
            const key = questionAttachmentDraftKey(
              environmentId,
              threadId,
              card.requestId,
              question.id,
            );
            const attachments = attachmentDrafts[key]?.attachments ?? [];
            const uploadInput = { environmentId, attachments, serverConfig, states: uploadStates };
            return [
              question.id,
              {
                ...drafts[question.id],
                attachmentCount: attachments.length,
                attachmentsBlocked:
                  (attachments.length > 0 && serverConfig === null) ||
                  (preparationCounts[key] ?? 0) > 0 ||
                  composerAttachmentsStillUploading(uploadInput) ||
                  composerAttachmentUploadBlockReason({ ...uploadInput, connected: true }) !== null,
              },
            ];
          }),
        ),
      );
    }
  }
  const responsePlan = planPendingUserInputResponses(steps, draftsByCard);
  const userInput = { steps, draftsByCard, responsePlan, isResponding: isRespondingToUserInput };

  const runUserInputBatch = async (run: () => Promise<unknown>) => {
    if (
      userInputScope === null ||
      !selectedThreadShell ||
      userInputBatchesInFlight.current.has(userInputScope) ||
      !readEnvironmentScope(selectedThreadShell.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }

    userInputBatchesInFlight.current.add(userInputScope);
    setRespondingUserInputKeys((current) => new Set(current).add(userInputScope));
    return run().finally(() => {
      userInputBatchesInFlight.current.delete(userInputScope);
      setRespondingUserInputKeys((current) => {
        const next = new Set(current);
        next.delete(userInputScope);
        return next;
      });
    });
  };

  const onSelectUserInputOption = (
    requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => {
    if (!selectedThreadShell) {
      return;
    }

    const requestKey = userInputDraftKey(
      selectedThreadShell.environmentId,
      selectedThreadShell.id,
      requestId,
    );
    const displacedAnswer = seededDraft(
      appAtomRegistry.get(userInputDraftsByRequestKeyAtom)[requestKey],
      question,
    )?.customAnswer;
    if (question.allowCustomAnswer !== false && (displacedAnswer ?? "").trim().length > 0) {
      setQuestionAttachmentsAside(
        selectedThreadShell.environmentId,
        selectedThreadShell.id,
        requestId,
        question.id,
      );
    }
    setUserInputDraftOption(requestKey, question, value);
  };

  const onChangeUserInputCustomAnswer = (
    requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => {
    const question = activePendingUserInputs
      .find((request) => request.requestId === requestId)
      ?.questions.find((entry) => entry.id === questionId);
    if (!selectedThreadShell || !question) {
      return;
    }

    const requestKey = userInputDraftKey(
      selectedThreadShell.environmentId,
      selectedThreadShell.id,
      requestId,
    );
    setUserInputDraftCustomAnswer(requestKey, question, customAnswer);
  };

  const onRespondToApproval = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ) => {
    if (
      !selectedThreadShell ||
      !readEnvironmentScope(selectedThreadShell.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    if (
      activePendingApprovals.find((approval) => approval.requestId === requestId)
        ?.responseCapability !== "live"
    ) {
      return;
    }

    setRespondingApprovalId(requestId);
    const result = await respondToApproval({
      environmentId: selectedThreadShell.environmentId,
      input: {
        threadId: selectedThreadShell.id,
        requestId,
        decision,
        ...(feedback === undefined ? {} : { feedback }),
      },
    });
    setRespondingApprovalId((current) => (current === requestId ? null : current));
    return result;
  };

  const submitUserInput = async (
    card: NonNullable<typeof activePendingUserInput>,
    answers: Record<string, PendingUserInputAnswer>,
  ) => {
    if (!selectedThreadShell) return;
    const attachmentsByQuestionId = new Map<
      string,
      import("@t3tools/contracts").UserInputAttachments[string]
    >();
    for (const question of card.questions) {
      const key = questionAttachmentDraftKey(
        selectedThreadShell.environmentId,
        selectedThreadShell.id,
        card.requestId,
        question.id,
      );
      if ((appAtomRegistry.get(questionAttachmentPreparationAtom)[key] ?? 0) > 0) return;
      const attachments = appAtomRegistry.get(composerDraftsAtom)[key]?.attachments ?? [];
      if (attachments.length === 0) continue;
      if (
        attachments.some(
          (attachment) =>
            !attachment.uploadedAttachmentId ||
            attachment.uploadEnvironmentId !== selectedThreadShell.environmentId,
        )
      ) {
        Dialog.alert(
          m(msg("Attachments are not ready")),
          m(msg("Wait for uploads to finish, or retry failed uploads.")),
        );
        return;
      }
      attachmentsByQuestionId.set(
        question.id,
        attachments.map((attachment) => ({
          type: attachment.type,
          id: attachment.uploadedAttachmentId!,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
        })),
      );
    }
    return respondToUserInput({
      environmentId: selectedThreadShell.environmentId,
      input: {
        threadId: selectedThreadShell.id,
        requestId: card.requestId,
        answers,
        ...(attachmentsByQuestionId.size > 0
          ? { attachmentsByQuestionId: Object.fromEntries(attachmentsByQuestionId) }
          : {}),
      },
    });
  };

  const onSubmitUserInput = () =>
    runUserInputBatch(() => sendReadyUserInputCards(responsePlan, submitUserInput));

  const dismissCard = async (requestId: RuntimeRequestId) => {
    if (!selectedThreadShell) return;
    return dismissUserInput({
      environmentId: selectedThreadShell.environmentId,
      input: {
        threadId: selectedThreadShell.id,
        requestId,
      },
    });
  };

  const onDismissUserInput = (requestId?: RuntimeRequestId) =>
    runUserInputBatch(async () => {
      for (const { card, questionIndex } of steps) {
        if (
          questionIndex === 0 &&
          card.dismissible &&
          (requestId === undefined || card.requestId === requestId)
        ) {
          await dismissCard(card.requestId);
        }
      }
    });

  return {
    activePendingApproval,
    activePendingApprovals,
    activePendingUserInput,
    userInput,
    respondingApprovalId,
    onRespondToApproval,
    onSelectUserInputOption,
    onChangeUserInputCustomAnswer,
    onSubmitUserInput,
    onDismissUserInput,
  };
}
