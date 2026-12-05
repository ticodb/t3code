import { useAtomValue } from "@effect/atom-react";
import { brwsrrrPreviewLabels as copy } from "@t3tools/client-runtime/preview/server-browser-stream";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  BrwsrrrPreviewState,
  PreviewSessionSnapshot,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { useRef, useState, useSyncExternalStore } from "react";

import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { PreviewChromeRow } from "./PreviewChromeRow";

const noop = () => {};
const documentVisible = () => getDocumentActivity().visible;

export function BrwsrrrPreview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly snapshot: PreviewSessionSnapshot;
  readonly state: BrwsrrrPreviewState;
  readonly visible: boolean;
}) {
  const { environmentId, threadId } = props.threadRef;
  const { tabId, navStatus } = props.snapshot;
  const resolve = useMessages();
  const urlInputRef = useRef<HTMLInputElement>(null);
  const windowVisible = useSyncExternalStore(subscribeDocumentActivity, documentVisible);
  const [painted, setPainted] = useState(false);
  const [hiddenDisplay, setHiddenDisplay] = useState(false);
  const [working, setWorking] = useState(false);
  const front = useAtomCommand(previewEnvironment.frontBrwsrrr);
  const stop = useAtomCommand(previewEnvironment.stopBrwsrrr);
  const canFront = useAtomValue(previewEnvironment.frontBrwsrrr.permissionAtom(environmentId));
  const canStop = useAtomValue(previewEnvironment.stopBrwsrrr.permissionAtom(environmentId));
  const { state } = props;
  const closed = state === "closed";
  const status =
    state === "live"
      ? hiddenDisplay
        ? copy.hidden
        : undefined
      : closed && !props.snapshot.brwsrrrClosedByAgent
        ? copy.missing
        : copy[state];

  const reportFailure = <A, E>(result: AtomCommandResult<A, E>, title: string) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title,
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-thread-key={scopedThreadKey(props.threadRef)}
      data-preview-view
    >
      <PreviewChromeRow
        url={navStatus._tag === "Idle" ? "" : navStatus.url}
        urlInputRef={urlInputRef}
        loading={false}
        canGoBack={false}
        canGoForward={false}
        refreshDisabled
        inputDisabled
        onBack={noop}
        onForward={noop}
        onRefresh={noop}
        onStopLoading={noop}
        onSubmit={noop}
        addressActions={<Badge variant="outline">{resolve(copy.address)}</Badge>}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <p className="text-sm font-medium">{resolve(copy.picture)}</p>
        {!closed && (canFront || canStop) ? (
          <div className="flex flex-wrap gap-2">
            {canFront ? (
              <Button
                variant="outline"
                size="xs"
                disabled={state !== "live" || working}
                onClick={async () => {
                  setWorking(true);
                  const result = await front({ environmentId, input: { threadId, tabId } });
                  if (result._tag === "Success") setHiddenDisplay(result.value === "hidden");
                  else reportFailure(result, resolve(copy.show));
                  setWorking(false);
                }}
              >
                {resolve(copy.show)}
              </Button>
            ) : null}
            {canStop ? (
              <Button
                variant="outline"
                size="xs"
                disabled={state !== "live" || working}
                onClick={async () => {
                  setWorking(true);
                  const result = await stop({ environmentId, input: { threadId } });
                  reportFailure(result, resolve(copy.stop));
                  setWorking(false);
                }}
              >
                {resolve(copy.stop)}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {status ? (
        <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {resolve(status)}
        </p>
      ) : null}
      {!closed ? (
        <div className="relative min-h-0 flex-1 bg-background">
          <ServerBrowserSurface
            environmentId={environmentId}
            threadId={threadId}
            tabId={tabId}
            visible={props.visible && windowVisible}
            followSize={false}
            viewOnly
            dimPicture={state !== "live"}
            pictureLabel={resolve(copy.picture)}
            onFirstFrame={() => setPainted(true)}
            className="absolute inset-0"
          />
          {state === "live" && !painted && props.visible && windowVisible ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <Spinner size="md" tone="muted" />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
