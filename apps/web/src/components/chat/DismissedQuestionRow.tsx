import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { questionPlainText } from "@t3tools/client-runtime/state/pending-user-input";
import {
  dismissedQuestionCountMessage,
  type UserInputRequestItem,
} from "@t3tools/client-runtime/work-log/user-input";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, T, useMessages } from "gt-react";
import { MessageCircleIcon } from "lucide-react";
import { useId, useState } from "react";
import { randomUUID } from "~/lib/utils";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { WorkLogRow } from "./WorkLog";

const CANNOT_REOPEN = Atom.make(false);

export function DismissedQuestionRow({
  item,
  environmentId,
  canOperate,
}: {
  item: UserInputRequestItem;
  environmentId: EnvironmentId;
  canOperate: boolean;
}) {
  const m = useMessages();
  const canReopen = useAtomValue(
    canOperate ? threadEnvironment.canReopenUserInputAtom(environmentId) : CANNOT_REOPEN,
  );
  const reopen = useAtomCommand(threadEnvironment.reopenUserInput);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = item.context ? questionPlainText(item.context) : "";
  const summaryId = useId();

  async function reopenQuestion() {
    setBusy(true);
    setFailed(false);
    const result = await reopen({
      environmentId,
      input: {
        type: "thread.user-input.reopen",
        commandId: CommandId.make(randomUUID()),
        threadId: item.threadId,
        requestId: item.requestId,
      },
    });
    setBusy(false);
    setFailed(result._tag === "Failure" && !isAtomCommandInterrupted(result));
  }

  return (
    <WorkLogRow
      icon={<MessageCircleIcon className="size-4 text-icon-muted" aria-hidden />}
      label={
        <span id={summaryId} className="block">
          <span className="block truncate">
            {m(dismissedQuestionCountMessage(item.questions.length))}
          </span>
          {label ? (
            <SharedTooltipTrigger
              render={<span className="block truncate text-xs text-muted-foreground" />}
              label={label}
            >
              {label}
            </SharedTooltipTrigger>
          ) : null}
          {failed ? (
            <span className="block text-xs text-destructive" role="alert">
              <T>Could not reopen the question.</T>
            </span>
          ) : null}
        </span>
      }
      trailing={
        canReopen ? (
          <Button
            size="sm-touch"
            variant="ghost"
            disabled={busy}
            aria-busy={busy}
            aria-describedby={summaryId}
            onClick={() => void reopenQuestion()}
          >
            {m(msg("Reopen"))}
          </Button>
        ) : null
      }
    />
  );
}
