import { brwsrrrPreviewLabels as copy } from "@t3tools/client-runtime/preview/server-browser-stream";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BrwsrrrDisplay,
  BrwsrrrPreviewState,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { mSource } from "gt-react-native";

export function useBrwsrrrBrowserView<FrontError, StopError>({
  environmentId,
  threadId,
  tabId,
  state,
  closedByAgent,
  visible,
  mac,
  canFront,
  canStop,
  front,
  stop,
  alert,
  resolve = mSource,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly state: BrwsrrrPreviewState;
  readonly closedByAgent?: boolean | undefined;
  readonly visible: boolean;
  readonly mac: boolean;
  readonly canFront: boolean;
  readonly canStop: boolean;
  readonly front: (target: {
    environmentId: EnvironmentId;
    input: { threadId: ThreadId; tabId: string };
  }) => Promise<AtomCommandResult<BrwsrrrDisplay, FrontError>>;
  readonly stop: (target: {
    environmentId: EnvironmentId;
    input: { threadId: ThreadId };
  }) => Promise<AtomCommandResult<void, StopError>>;
  readonly alert: (title: string, message?: string) => void;
  readonly resolve?: MessageResolver;
}) {
  const [hiddenDisplay, setHiddenDisplay] = useState(false);
  const [working, setWorking] = useState(false);
  const closed = state === "closed";
  const disabled = state !== "live" || working;
  const status =
    state === "live"
      ? hiddenDisplay
        ? copy.hidden
        : undefined
      : closed && !closedByAgent
        ? copy.missing
        : copy[state];

  const reportFailure = <A, E>(result: AtomCommandResult<A, E>, title: string) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      alert(title, error instanceof Error ? error.message : undefined);
    }
  };

  const frontLabel = resolve(copy.show);
  const stopLabel = resolve(copy.stop);
  return {
    label: resolve(copy.picture),
    status: status === undefined ? undefined : resolve(status),
    picture:
      visible && !closed
        ? { environmentId, threadId, tabId, interactive: false, brwsrrr: state }
        : null,
    frontButton:
      !closed && mac && canFront
        ? {
            label: frontLabel,
            disabled,
            onPress: async () => {
              setWorking(true);
              const result = await front({ environmentId, input: { threadId, tabId } });
              if (result._tag === "Success") setHiddenDisplay(result.value === "hidden");
              else reportFailure(result, frontLabel);
              setWorking(false);
            },
          }
        : null,
    stopButton:
      !closed && canStop
        ? {
            label: stopLabel,
            disabled,
            onPress: async () => {
              setWorking(true);
              const result = await stop({ environmentId, input: { threadId } });
              reportFailure(result, stopLabel);
              setWorking(false);
            },
          }
        : null,
  };
}
