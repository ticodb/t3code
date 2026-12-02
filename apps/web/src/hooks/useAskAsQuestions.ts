import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { askAsQuestions } from "@t3tools/client-runtime/operations";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type EnvironmentId,
  type ProjectId,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { Atom } from "effect/reactivity";
import { msg, useMessages } from "gt-react";
import { toastManager } from "../components/ui/toast";
import { newMessageId, randomUUID } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useStableCallback } from "./useStableCallback";

const noSettings = Atom.make<ServerSettings | null>(null);

export function useAskAsQuestions(
  thread: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly id: ThreadId;
  } | null,
) {
  const m = useMessages();
  const settings = useAtomValue(
    thread ? serverEnvironment.settingsValueAtom(thread.environmentId) : noSettings,
  );
  const enabled =
    settings !== null &&
    resolveProjectSettings(settings, thread?.projectId ?? null).settings.agentQuestionCards ===
      "on";
  const canSend = useAtomValue(
    threadEnvironment.sendMessage.permissionAtom(thread?.environmentId ?? null),
  );
  const send = useAtomCommand(threadEnvironment.sendMessage, { reportFailure: false });
  const run = useStableCallback(async () => {
    if (!thread || !enabled || !canSend) return false;
    const result = await askAsQuestions((text) =>
      send({
        environmentId: thread.environmentId,
        input: {
          type: "message.dispatch",
          commandId: CommandId.make(randomUUID()),
          createdBy: "user",
          creationSource: "web",
          threadId: thread.id,
          messageId: newMessageId(),
          text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
        },
      }),
    );
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not send message")),
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
      });
    }
    return false;
  });
  return thread && enabled && canSend ? run : undefined;
}
