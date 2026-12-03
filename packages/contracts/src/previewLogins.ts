import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString, TurnItemId } from "./baseSchemas.ts";

export function normalizePreviewLoginOrigin(value: string): string | null {
  const address = value.trim();
  // Validate the authority before URL can normalize away empty credentials.
  if (!/^https?:\/\/[^/\\?#@\s]+(?:[/?#]|$)/i.test(address)) return null;
  try {
    return new URL(address).origin;
  } catch {
    return null;
  }
}

export function suggestT3fillLoginOrigin(name: string): string | null {
  const address = name.trim();
  const origin = normalizePreviewLoginOrigin(address);
  if (origin !== null) return origin;
  if (
    !/^(?:localhost(?::\d+)?|\[[\da-f:.]+\](?::\d+)?|[^/\\?#@\s]+\.[^/\\?#@\s]*)$/i.test(address)
  ) {
    return null;
  }
  const guessed = normalizePreviewLoginOrigin(`https://${address}`);
  if (guessed === null) return null;
  const { hostname } = new URL(guessed);
  return /^(?:localhost|\[[\da-f:.]+\]|(?:[a-z\d-]+\.)+[a-z\d-]+\.?)$/i.test(hostname)
    ? guessed
    : null;
}

export const PREVIEW_PROTECT_LOGIN_CDP_METHOD = "T3Preview.protectLogin";

const LoginId = Schema.String.check(Schema.isUUID(4));
const LoginOrigin = Schema.String.check(
  Schema.makeFilter((origin) => normalizePreviewLoginOrigin(origin) === origin),
);
const Password = Schema.RedactedFromValue(
  Schema.String.annotate({ message: "Expected a password string." }),
);

export const PreviewLogin = Schema.Struct({
  id: LoginId,
  origin: LoginOrigin,
  username: TrimmedNonEmptyString,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  matchSubdomains: Schema.Boolean,
  createdAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
});
export type PreviewLogin = typeof PreviewLogin.Type;

export const PreviewLoginAddInput = Schema.Struct({
  origin: Schema.String,
  username: TrimmedNonEmptyString,
  password: Password,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  matchSubdomains: Schema.Boolean,
});
export type PreviewLoginAddInput = typeof PreviewLoginAddInput.Type;

export const PreviewLoginUpdateInput = Schema.Struct({
  id: LoginId,
  origin: Schema.optionalKey(Schema.String),
  username: Schema.optionalKey(TrimmedNonEmptyString),
  password: Schema.optionalKey(Password),
  label: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  matchSubdomains: Schema.optionalKey(Schema.Boolean),
});
export type PreviewLoginUpdateInput = typeof PreviewLoginUpdateInput.Type;

export const PreviewLoginRemoveInput = Schema.Struct({ id: LoginId });

const T3fillLoginIdentity = Schema.Struct({
  name: Schema.String,
  username: Schema.String,
});
const T3fillLoginEntry = T3fillLoginIdentity.mapFields((fields) => ({
  ...fields,
  alreadySaved: Schema.Boolean,
}));
export type T3fillLoginEntry = typeof T3fillLoginEntry.Type;

export const T3fillLoginList = Schema.Union([
  Schema.Struct({ available: Schema.Literal(false) }),
  Schema.Struct({ available: Schema.Literal(true), entries: Schema.Array(T3fillLoginEntry) }),
]);
export type T3fillLoginList = typeof T3fillLoginList.Type;

const T3fillLoginSelection = T3fillLoginIdentity.mapFields((fields) => ({
  ...fields,
  origin: Schema.String,
}));
export const T3fillLoginImportInput = Schema.Struct({
  entries: Schema.Array(T3fillLoginSelection),
});
export type T3fillLoginImportInput = typeof T3fillLoginImportInput.Type;

const T3fillLoginImportOutcome = Schema.Union([
  Schema.Struct({ status: Schema.Literal("imported") }),
  Schema.Struct({ status: Schema.Literal("skipped") }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    reason: Schema.Literals([
      "unavailable",
      "invalidOrigin",
      "invalidUsername",
      "keychainDenied",
      "missingPassword",
      "keychainRead",
      "saveFailed",
    ]),
  }),
]);
export type T3fillLoginImportOutcome = typeof T3fillLoginImportOutcome.Type;

// Results are in the same order as the requested entries.
export const T3fillLoginImportResult = Schema.Array(T3fillLoginImportOutcome);
export type T3fillLoginImportResult = typeof T3fillLoginImportResult.Type;

const PreviewLoginTab = Schema.Struct({ threadId: ThreadId, tabId: TrimmedNonEmptyString });

export const PreviewMatchingLoginsInput = PreviewLoginTab.mapFields((fields) => ({
  ...fields,
  origin: LoginOrigin,
}));
export type PreviewMatchingLoginsInput = typeof PreviewMatchingLoginsInput.Type;

export const PreviewMatchingLogin = PreviewLogin.mapFields(({ id, label, username }) => ({
  id,
  label,
  username,
}));
export type PreviewMatchingLogin = typeof PreviewMatchingLogin.Type;

export const PreviewFillLoginInput = PreviewLoginTab.mapFields((fields) => ({
  ...fields,
  loginId: LoginId,
}));
export type PreviewFillLoginInput = typeof PreviewFillLoginInput.Type;

export const PreviewFillLoginResult = Schema.Struct({ submitted: Schema.Boolean });
export type PreviewFillLoginResult = typeof PreviewFillLoginResult.Type;

export const PreviewAgentLoginCard = Schema.Struct({
  origin: LoginOrigin,
  logins: Schema.Array(PreviewMatchingLogin),
  username: Schema.NullOr(TrimmedNonEmptyString),
  outcome: Schema.Literals(["pending", "filled", "notApproved", "failed"]),
  grantOffered: Schema.optionalKey(Schema.Literal(true)),
});
export type PreviewAgentLoginCard = typeof PreviewAgentLoginCard.Type;

export const PreviewAgentLoginChoice = Schema.Literals(["once", "thread", "deny"]);
export type PreviewAgentLoginChoice = typeof PreviewAgentLoginChoice.Type;

export const PreviewAgentLoginRequest = Schema.Struct({
  threadId: ThreadId,
  requestId: TurnItemId,
});
export type PreviewAgentLoginRequest = typeof PreviewAgentLoginRequest.Type;

export const PreviewAgentLoginAnswer = PreviewAgentLoginRequest.mapFields((fields) => ({
  ...fields,
  decision: PreviewAgentLoginChoice,
  loginId: Schema.optionalKey(LoginId),
}));
export type PreviewAgentLoginAnswer = typeof PreviewAgentLoginAnswer.Type;

export const PreviewAgentLoginState = Schema.Struct({
  pending: Schema.Array(TurnItemId),
  grants: Schema.Array(TurnItemId),
});
export type PreviewAgentLoginState = typeof PreviewAgentLoginState.Type;

export const PreviewAgentLoginResult = Schema.Struct({
  filled: Schema.Boolean,
  submitted: Schema.Boolean,
  origin: LoginOrigin,
  username: Schema.NullOr(TrimmedNonEmptyString),
  nextStep: Schema.String,
});
export type PreviewAgentLoginResult = typeof PreviewAgentLoginResult.Type;

export class PreviewFillLoginError extends Schema.TaggedError<
  PreviewFillLoginError,
  { readonly brand: unique symbol }
>()("PreviewFillLoginError", {
  reason: Schema.Literals([
    "originMismatch",
    "noLoginForm",
    "tabUnavailable",
    "fillFailed",
    "recording",
    "approvalExpired",
  ]),
  origin: Schema.optionalKey(LoginOrigin),
}) {
  override get message(): string {
    switch (this.reason) {
      case "originMismatch":
        return `This login is for ${this.origin}`;
      case "noLoginForm":
        return "No sign-in form found on this page";
      case "tabUnavailable":
        return "The browser tab is unavailable.";
      case "recording":
        return "Stop recording before filling a login.";
      case "fillFailed":
        return "Could not fill the login. Try again.";
      case "approvalExpired":
        return "The login approval is no longer valid.";
    }
  }
}

export class PreviewLoginError extends Schema.TaggedError<
  PreviewLoginError,
  { readonly brand: unique symbol }
>()("PreviewLoginError", {
  reason: Schema.Literals([
    "invalidOrigin",
    "missingPassword",
    "notFound",
    "metadata",
    "secret",
    "t3fillList",
  ]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "invalidOrigin":
        return "Enter a full address like https://app.example.com";
      case "missingPassword":
        return "Enter a password.";
      case "notFound":
        return "This login no longer exists.";
      case "metadata":
        return "Could not access saved logins.";
      case "secret":
        return "Could not access the password store.";
      case "t3fillList":
        return "Could not load t3fill logins.";
    }
  }
}
