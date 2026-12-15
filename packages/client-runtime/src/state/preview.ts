import {
  HtmlPreviewColor,
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { requestGuarded } from "../rpc/client.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

const idleHtmlPreviewTheme = Atom.make(null);
const isHtmlPreviewColor = Schema.is(HtmlPreviewColor);

export function createPreviewEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const lifecycleScheduler = createAtomCommandScheduler();
  const statusScheduler = createAtomCommandScheduler();
  const logins = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:preview:logins",
    tag: WS_METHODS.previewLoginsList,
    idleTtlMs: 0,
  });
  const loginRevision = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const t3fillLogins = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:preview:t3fill-logins",
    idleTtlMs: 0,
    refreshTrigger: ({ environmentId }) => loginRevision(environmentId),
    execute: (input: {}) => requestGuarded(WS_METHODS.previewLoginsListT3fill, input),
  });
  const matchingLogins = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:preview:matching-logins",
    tag: WS_METHODS.previewMatchingLogins,
    idleTtlMs: 0,
    refreshTrigger: ({ environmentId }) => loginRevision(environmentId),
  });
  const refreshLogins = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() => {
      registry.refresh(logins({ environmentId, input: {} }));
      const revision = loginRevision(environmentId);
      registry.set(revision, registry.get(revision) + 1);
    });
  const htmlPreviewTheme = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:preview:html-theme",
    tag: WS_METHODS.subscribeHtmlPreviewTheme,
    idleTtlMs: 0,
  });
  const agentLoginState = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:preview:agent-login-state",
    tag: WS_METHODS.subscribePreviewAgentLoginState,
    idleTtlMs: 0,
  });
  const lifecycleConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: string; input: { threadId: string } }) =>
      JSON.stringify([environmentId, input.threadId]),
  };
  return {
    logins,
    t3fillLogins,
    matchingLogins,
    fillLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:fill-login",
      tag: WS_METHODS.previewFillLogin,
    }),
    agentLoginState,
    answerAgentLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:answer-agent-login",
      tag: WS_METHODS.previewAgentLoginAnswer,
    }),
    revokeAgentLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:revoke-agent-login",
      tag: WS_METHODS.previewAgentLoginRevoke,
    }),
    pairBrwsrrr: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:pair-brwsrrr",
      tag: WS_METHODS.brwsrrrPair,
    }),
    forgetBrwsrrr: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:forget-brwsrrr",
      tag: WS_METHODS.brwsrrrForget,
    }),
    frontBrwsrrr: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:front-brwsrrr",
      tag: WS_METHODS.brwsrrrFront,
    }),
    stopBrwsrrr: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:stop-brwsrrr",
      tag: WS_METHODS.brwsrrrStop,
    }),
    addLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:add-login",
      tag: WS_METHODS.previewLoginsAdd,
      onSuccess: refreshLogins,
    }),
    updateLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:update-login",
      tag: WS_METHODS.previewLoginsUpdate,
      onSuccess: refreshLogins,
    }),
    removeLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:remove-login",
      tag: WS_METHODS.previewLoginsRemove,
      onSuccess: refreshLogins,
    }),
    importT3fillLogins: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:import-t3fill-logins",
      tag: WS_METHODS.previewLoginsImportT3fill,
      onSuccess: refreshLogins,
    }),
    htmlPreviewTheme: (ref: ScopedThreadRef | null, theme: HtmlRenderTheme) =>
      ref === null
        ? idleHtmlPreviewTheme
        : htmlPreviewTheme({
            environmentId: ref.environmentId,
            input: {
              threadId: ref.threadId,
              theme: {
                appearance: theme.appearance,
                colors: Object.fromEntries(
                  Object.entries(theme.variables).filter(([, value]) => isHtmlPreviewColor(value)),
                ),
              },
            },
          }),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:preview:list",
      tag: WS_METHODS.previewList,
      // Web's `previewSessionSyncAtom` and mobile/Nitro's `threadPreviewTabsAtom` keep this mounted
      // while live preview events keep state current.
      idleTtlMs: 0,
      staleTimeMs: 5 * 60_000,
    }),
    events: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:preview:events",
      tag: WS_METHODS.subscribePreviewEvents,
      // Stream atoms publish only the last value per chunk; every preview event must arrive.
      transform: (stream) => stream.pipe(Stream.rechunk(1)),
    }),
    discoveredServers: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:preview:discovered-servers",
      tag: WS_METHODS.subscribeDiscoveredLocalServers,
      // Configured URLs are part of this atom's key. Dispose immediately so
      // unmounted projects stop contributing probe candidates on the server.
      idleTtlMs: 0,
    }),
    open: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:open",
      tag: WS_METHODS.previewOpen,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    resize: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:resize",
      tag: WS_METHODS.previewResize,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    adjust: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:adjust",
      tag: WS_METHODS.previewAdjust,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    close: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:close",
      tag: WS_METHODS.previewClose,
      scheduler: lifecycleScheduler,
      concurrency: lifecycleConcurrency,
    }),
    clearProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:clear-profile",
      tag: WS_METHODS.previewClearProfile,
    }),
    reportProfiles: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:report-profiles",
      tag: WS_METHODS.previewReportProfiles,
      concurrency: { mode: "latest", key: ({ environmentId }) => environmentId },
    }),
    stopLocalServer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:stop-local-server",
      tag: WS_METHODS.previewStopLocalServer,
    }),
    reportStatus: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:preview:report-status",
      tag: WS_METHODS.previewReportStatus,
      scheduler: statusScheduler,
      concurrency: {
        mode: "latest",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.tabId]),
      },
    }),
  };
}
