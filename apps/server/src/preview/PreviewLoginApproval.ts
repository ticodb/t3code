import {
  CommandId,
  OrchestratorMcpFailure,
  TurnItemId,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type PreviewAgentLoginAnswer,
  type PreviewAgentLoginCard,
  type PreviewAgentLoginRequest,
  type PreviewAgentLoginResult,
  type PreviewAgentLoginState,
  type PreviewMatchingLogin,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { PreviewLogins } from "./PreviewLogins.ts";
import { ServerBrowser } from "./ServerBrowser.ts";

const APPROVAL_TIMEOUT_MS = 300_000;

interface Candidate extends PreviewMatchingLogin {
  readonly revision: number;
}

interface Grant {
  readonly threadId: ThreadId;
  readonly requestId: TurnItemId;
  readonly origin: string;
  readonly candidate: Candidate;
}

type Decision =
  | { readonly action: "once" | "thread"; readonly candidate: Candidate }
  | {
      readonly action: "deny";
    };

interface PendingRequest {
  readonly threadId: ThreadId;
  readonly candidates: ReadonlyArray<Candidate>;
  readonly answer: Deferred.Deferred<Decision>;
}

interface ApprovalState {
  readonly pending: ReadonlyMap<TurnItemId, PendingRequest>;
  readonly grants: ReadonlyMap<TurnItemId, Grant>;
}

interface FillInput {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly tabId: string;
  readonly username?: string | undefined;
}

export class PreviewLoginApproval extends Context.Service<
  PreviewLoginApproval,
  {
    readonly requestFill: (
      input: FillInput,
    ) => Effect.Effect<PreviewAgentLoginResult, OrchestratorMcpFailure>;
    readonly answerFromClient: (input: PreviewAgentLoginAnswer) => Effect.Effect<boolean>;
    readonly revokeFromClient: (input: PreviewAgentLoginRequest) => Effect.Effect<boolean>;
    readonly changes: (threadId: ThreadId) => Stream.Stream<PreviewAgentLoginState>;
  }
>()("t3/preview/PreviewLoginApproval") {}

const notApproved = (reason: "deny" | "timeout" | "stopped" | "expired") => {
  switch (reason) {
    case "deny":
      return "Sign-in was not approved. The user chose Don't fill.";
    case "timeout":
      return "Sign-in was not approved. The approval request timed out.";
    case "stopped":
      return "Sign-in was not approved. The turn stopped.";
    case "expired":
      return "Sign-in was not approved. The approval expired. Ask again if sign-in is still needed.";
  }
};

const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "Could not request browser sign-in.",
  });

type Threads = ThreadManagementService.ThreadManagementService["Service"];
type LoginRunProjection = Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems"> & {
  readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "archivedAt" | "deletedAt">;
};
type LoginRecord = Extract<OrchestrationV2InternalCommand, { type: "preview_login.record" }>;

export const make = Effect.fn("PreviewLoginApproval.make")(function* ({
  browser,
  threads,
  loadLoginRun,
  recordLogin,
}: {
  readonly browser: Pick<ServerBrowser["Service"], "loginOrigin" | "fillLogin">;
  readonly threads: Pick<
    Threads,
    "getThreadEventSequence" | "streamStoredEventsFrom" | "streamDomainEvents"
  >;
  readonly loadLoginRun: (
    threadId: ThreadId,
  ) => Effect.Effect<LoginRunProjection, Effect.Error<ReturnType<Threads["getThreadRecords"]>>>;
  readonly recordLogin: (
    command: LoginRecord,
  ) => Effect.Effect<unknown, Effect.Error<ReturnType<Threads["dispatch"]>>>;
}) {
  const logins = yield* PreviewLogins;
  const random = yield* SecureRandom.SecureRandom;
  const state = yield* SubscriptionRef.make<ApprovalState>({
    pending: new Map(),
    grants: new Map(),
  });
  let observesThreadLifecycle = true;

  const pruneGrants = (keep: (grant: Grant) => boolean) =>
    SubscriptionRef.update(state, (current) => {
      const grants = new Map([...current.grants].filter(([, grant]) => keep(grant)));
      return grants.size === current.grants.size ? current : { ...current, grants };
    });

  yield* logins.changes.pipe(
    Stream.runForEach(() =>
      pruneGrants(({ candidate }) => logins.revision(candidate.id) === candidate.revision),
    ),
    Effect.forkScoped,
  );
  yield* threads.streamDomainEvents.pipe(
    Stream.runForEach((event) =>
      event.type === "thread.archived" || event.type === "thread.deleted"
        ? pruneGrants((grant) => grant.threadId !== event.threadId)
        : Effect.void,
    ),
    // An unavailable lifecycle stream cannot preserve grants safely.
    Effect.onError(() =>
      Effect.sync(() => {
        observesThreadLifecycle = false;
      }).pipe(Effect.andThen(pruneGrants(() => false))),
    ),
    Effect.forkScoped,
  );

  const answerFromClient = Effect.fn("PreviewLoginApproval.answerFromClient")(function* (
    input: PreviewAgentLoginAnswer,
  ) {
    const request = (yield* SubscriptionRef.get(state)).pending.get(input.requestId);
    if (request?.threadId !== input.threadId) return false;
    if (input.decision === "deny")
      return yield* Deferred.succeed(request.answer, { action: "deny" });
    const candidate = request.candidates.find(({ id }) => id === input.loginId);
    if (candidate === undefined || logins.revision(candidate.id) !== candidate.revision)
      return false;
    return yield* Deferred.succeed(request.answer, { action: input.decision, candidate });
  });

  const revokeFromClient = Effect.fn("PreviewLoginApproval.revokeFromClient")(function* (
    input: PreviewAgentLoginRequest,
  ) {
    return yield* SubscriptionRef.modify(state, (current) => {
      if (current.grants.get(input.requestId)?.threadId !== input.threadId) return [false, current];
      const grants = new Map(current.grants);
      grants.delete(input.requestId);
      return [true, { ...current, grants }];
    });
  });

  const changes = (threadId: ThreadId) =>
    SubscriptionRef.changes(state).pipe(
      Stream.map(({ pending, grants }) => ({
        pending: [...pending]
          .filter(([, request]) => request.threadId === threadId)
          .map(([id]) => id),
        grants: [...grants.values()]
          .filter(
            (grant) =>
              grant.threadId === threadId &&
              logins.revision(grant.candidate.id) === grant.candidate.revision,
          )
          .map(({ requestId }) => requestId),
      })),
      Stream.changesWith(
        (a, b) =>
          a.pending.length === b.pending.length &&
          a.pending.every((id, i) => id === b.pending[i]) &&
          a.grants.length === b.grants.length &&
          a.grants.every((id, i) => id === b.grants[i]),
      ),
    );

  const loadActiveRun = Effect.fn("PreviewLoginApproval.loadActiveRun")(function* (
    input: FillInput,
  ) {
    const projection = yield* loadLoginRun(input.threadId).pipe(Effect.mapError(unavailable));
    if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) return;
    const run = ThreadManagementService.latestActiveRun(projection);
    if (
      run?.providerInstanceId !== input.providerInstanceId ||
      run.rootNodeId === null ||
      projection.turnItems.some((item) => item.runId === run.id && item.nodeId === run.rootNodeId)
    )
      return;
    return { ...run, rootNodeId: run.rootNodeId };
  });

  const turnStopped = (threadId: ThreadId, run: OrchestrationV2Run, afterSequence: number) =>
    threads.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "thread.archived" ||
          event.type === "thread.deleted" ||
          (event.type === "run.updated" &&
            event.payload.id === run.id &&
            (!ThreadManagementService.isActiveRun(event.payload) ||
              event.payload.rootNodeId !== run.rootNodeId)) ||
          (event.type === "turn-item.updated" &&
            event.payload.type === "run_interrupt_request" &&
            event.payload.runId === run.id &&
            event.payload.nodeId === run.rootNodeId),
      ),
      Stream.runHead,
      Effect.ignore,
    );

  const requestFill = Effect.fn("PreviewLoginApproval.requestFill")(function* (input: FillInput) {
    const { threadId, tabId, username } = input;
    const origin = yield* browser.loginOrigin({ threadId, tabId }).pipe(
      Effect.tapError((cause) =>
        Effect.logDebug("Could not read the browser tab origin for sign-in", cause._tag),
      ),
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Open a browser tab before requesting sign-in.",
          }),
      ),
    );
    if (origin === null)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "Open the site's sign-in page before requesting sign-in.",
      });
    const candidates = (yield* logins.candidates(origin).pipe(Effect.mapError(unavailable)))
      .filter(({ login }) => username === undefined || login.username === username)
      .map(({ login, revision }): Candidate => ({
        id: login.id,
        username: login.username,
        ...(login.label === undefined ? {} : { label: login.label }),
        revision,
      }));
    if (candidates.length === 0)
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "No saved login matches. Ask the user to add one in Settings → Browser → Logins.",
      });

    const firstUsername = candidates.length === 1 ? candidates[0]!.username : null;
    const result = (
      nextStep: string,
      selectedUsername = firstUsername,
    ): PreviewAgentLoginResult => ({
      filled: false,
      submitted: false,
      origin,
      username: selectedUsername,
      nextStep,
    });
    const afterSequence = yield* threads
      .getThreadEventSequence(threadId)
      .pipe(Effect.mapError(unavailable));
    const run = yield* loadActiveRun(input);
    if (run === undefined) return result(notApproved("stopped"));

    const requestId = TurnItemId.make(
      `turn-item:preview-login:${yield* random.uuidV4().pipe(Effect.mapError(unavailable))}`,
    );
    // An ambiguous account selection always goes to the person.
    const existingGrant =
      candidates.length === 1
        ? [...(yield* SubscriptionRef.get(state)).grants.values()].find(
            (grant) =>
              grant.threadId === threadId &&
              grant.origin === origin &&
              grant.candidate.id === candidates[0]?.id &&
              grant.candidate.revision === candidates[0]?.revision,
          )
        : undefined;
    const choices = candidates.map(({ id, username, label }) => ({
      id,
      username,
      ...(label === undefined ? {} : { label }),
    }));
    let card: PreviewAgentLoginCard = {
      origin,
      logins: choices,
      username: firstUsername,
      outcome: "pending",
    };
    const record = Effect.fn("PreviewLoginApproval.record")(function* (
      login: PreviewAgentLoginCard,
    ) {
      yield* recordLogin({
        type: "preview_login.record",
        commandId: CommandId.make(`preview-login:${requestId}:${login.outcome}`),
        threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        turnItemId: requestId,
        login,
      }).pipe(Effect.mapError(unavailable));
    });
    const deferred = yield* Deferred.make<Decision>();
    const removePending = SubscriptionRef.update(state, (current) => {
      if (!current.pending.has(requestId)) return current;
      const pending = new Map(current.pending);
      pending.delete(requestId);
      return { ...current, pending };
    });

    const execute = Effect.gen(function* () {
      let grant = existingGrant;
      let candidate = grant?.candidate;
      if (candidate === undefined) {
        yield* SubscriptionRef.update(state, (current) => ({
          ...current,
          pending: new Map(current.pending).set(requestId, {
            threadId,
            candidates,
            answer: deferred,
          }),
        }));
        yield* record(card);
        const answer = yield* Deferred.await(deferred).pipe(
          Effect.timeoutOption(APPROVAL_TIMEOUT_MS),
        );
        yield* removePending;
        if (Option.isNone(answer)) return result(notApproved("timeout"));
        const decision = answer.value;
        if (decision.action === "deny") return result(notApproved("deny"));

        candidate = decision.candidate;
        const active = yield* loadActiveRun(input);
        if (active?.id !== run.id || active.rootNodeId !== run.rootNodeId)
          return result(notApproved("stopped"), candidate.username);
        if (logins.revision(candidate.id) !== candidate.revision)
          return result(notApproved("expired"), candidate.username);
        if (decision.action === "thread") {
          if (!observesThreadLifecycle) return result(notApproved("expired"), candidate.username);
          const approved: Grant = { threadId, requestId, origin, candidate };
          yield* SubscriptionRef.update(state, (current) => ({
            ...current,
            grants: new Map(
              [...current.grants].filter(
                ([, other]) =>
                  other.threadId !== threadId || other.candidate.id !== approved.candidate.id,
              ),
            ).set(requestId, approved),
          }));
          grant = approved;
          card = { ...card, grantOffered: true };
        }
      }

      card = { ...card, logins: [], username: candidate.username, outcome: "failed" };
      const attempt = yield* browser
        .fillLogin({ threadId, tabId, loginId: candidate.id }, logins, {
          origin,
          revision: candidate.revision,
          isValid: () =>
            grant === undefined ||
            (observesThreadLifecycle &&
              SubscriptionRef.getUnsafe(state).grants.get(grant.requestId) === grant),
        })
        .pipe(Effect.result);
      if (attempt._tag === "Failure") {
        const error = attempt.failure;
        if (error._tag === "PreviewFillLoginError" && error.reason === "approvalExpired") {
          card = { ...card, outcome: "notApproved" };
          return result(notApproved("expired"), candidate.username);
        }
        return result(
          error._tag === "PreviewFillLoginError" && error.reason === "originMismatch"
            ? "The tab moved to another site. Check its current page before requesting sign-in again."
            : "Could not fill the login. Check the sign-in page in the browser.",
          candidate.username,
        );
      }
      card = { ...card, outcome: "filled" };
      const { submitted } = attempt.success;
      return {
        filled: true,
        submitted,
        origin,
        username: candidate.username,
        nextStep: submitted
          ? "Check whether the site signed in."
          : "Check the page. The login was filled, but the form was not submitted.",
      };
    });

    return yield* Effect.raceFirst(
      execute,
      turnStopped(threadId, run, afterSequence).pipe(
        Effect.map(() => {
          card = { ...card, outcome: "notApproved" };
          return result(notApproved("stopped"), card.username);
        }),
      ),
    ).pipe(
      Effect.ensuring(removePending),
      Effect.ensuring(
        Effect.suspend(() => {
          if (existingGrant !== undefined && card.outcome !== "filled") return Effect.void;
          const outcome = card.outcome === "pending" ? "notApproved" : card.outcome;
          const discardGrant =
            outcome === "notApproved" && card.grantOffered
              ? pruneGrants((grant) => grant.requestId !== requestId)
              : Effect.void;
          return discardGrant.pipe(
            Effect.andThen(record({ ...card, outcome, logins: [] })),
            Effect.ignore({ log: true }),
          );
        }),
      ),
    );
  });

  return PreviewLoginApproval.of({ requestFill, answerFromClient, revokeFromClient, changes });
});

export const layer = Layer.effect(
  PreviewLoginApproval,
  Effect.gen(function* () {
    const browser = yield* ServerBrowser;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return yield* make({
      browser,
      threads,
      loadLoginRun: (threadId) =>
        threads.getThreadRecords(threadId, ["runs", "turnItems"], {
          turnItemTypes: ["run_interrupt_request"],
        }),
      recordLogin: threads.dispatch,
    });
  }),
);
