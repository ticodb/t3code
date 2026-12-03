import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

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
    }
  }
}

export class PreviewLoginError extends Schema.TaggedError<
  PreviewLoginError,
  { readonly brand: unique symbol }
>()("PreviewLoginError", {
  reason: Schema.Literals(["invalidOrigin", "missingPassword", "notFound", "metadata", "secret"]),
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
    }
  }
}
