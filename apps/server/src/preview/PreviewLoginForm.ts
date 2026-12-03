// @effect-diagnostics nodeBuiltinImport:off -- Playwright exposes its protocol logger from its CommonJS bundle.
import { PreviewFillLoginError, type PreviewLogin } from "@t3tools/contracts";
import { constVoid } from "effect/Function";
import * as Redacted from "effect/Redacted";
import * as NodeModule from "node:module";
import type { CDPSession } from "playwright-core";

const requirePlaywright = NodeModule.createRequire(import.meta.url);

const PASSWORD_MASK = "••••";

export function maskFilledPasswords(text: string, passwords: Iterable<Redacted.Redacted<string>>) {
  for (const password of passwords) {
    const value = Redacted.value(password);
    text = text
      .replaceAll(encodeURIComponent(value.toWellFormed()), PASSWORD_MASK)
      .replaceAll(value, PASSWORD_MASK);
  }
  return text;
}

interface PlaywrightDebugLogger {
  isEnabled(name: string): boolean;
  log(name: string, message: string): void;
}

const protectedLoggers = new WeakMap<PlaywrightDebugLogger, { tabs: number }>();

export function protectPlaywrightLogs() {
  const {
    utils: { debugLogger },
  } = requirePlaywright("playwright-core/lib/coreBundle") as {
    utils: { debugLogger: PlaywrightDebugLogger };
  };
  let protection = protectedLoggers.get(debugLogger);
  if (!protection) {
    const state = { tabs: 0 };
    protection = state;
    protectedLoggers.set(debugLogger, state);
    const enabled = debugLogger.isEnabled.bind(debugLogger);
    const log = debugLogger.log.bind(debugLogger);
    const blocked = (name: string) =>
      state.tabs > 0 && (name === "protocol" || name === "channel" || name === "api");
    // Playwright truncates protocol messages before writing them. Suppress the payload channels
    // while a filled tab lives, including inbound values the page can echo after submission.
    debugLogger.isEnabled = (name) => !blocked(name) && enabled(name);
    debugLogger.log = (name, message) => {
      if (!blocked(name)) log(name, message);
    };
  }
  const state = protection;
  state.tabs += 1;
  return () => {
    state.tabs -= 1;
  };
}

type FrameTree = Awaited<ReturnType<typeof frameTreeOf>>["frameTree"];
const frameTreeOf = (cdp: CDPSession) => cdp.send("Page.getFrameTree");

function* sameOriginFrames(tree: FrameTree, origin: string): Generator<FrameTree["frame"]> {
  const { url, securityOrigin } = tree.frame;
  if (securityOrigin !== origin && url !== "about:blank" && url !== "about:srcdoc") return;
  yield tree.frame;
  for (const child of tree.childFrames ?? []) yield* sameOriginFrames(child, origin);
}

const VISIBLE = `(field) => !field.matches(":disabled") && !field.readOnly &&
  field.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
  field.getBoundingClientRect().width > 0 && field.getBoundingClientRect().height > 0`;

const fieldsInFrame = (origin: string) => `(() => {
  if (self.origin !== ${JSON.stringify(origin)}) return null;
  const visible = ${VISIBLE};
  const fields = [...document.querySelectorAll("input")].filter(visible);
  const password = fields.find((field) => field.type === "password");
  if (!password) return null;
  const usernameFields = fields.filter((field) => ["text", "email", "tel"].includes(field.type));
  const hasUsernameHint = (field) =>
    field.autocomplete.toLowerCase().split(/\\s+/).some((token) => token === "username" || token === "email");
  const username = usernameFields.find((field) => field.form === password.form && hasUsernameHint(field))
    ?? usernameFields.find(hasUsernameHint)
    ?? (password.form && fields.slice(0, fields.indexOf(password)).reverse()
        .find((field) => field.form === password.form && usernameFields.includes(field)));
  return { username: username || null, password };
})()`;

const SUBMIT = `function () {
  if (!this.isConnected) return false;
  const enabled = (control) => !control.matches(":disabled") &&
    control.getClientRects().length > 0 && getComputedStyle(control).visibility === "visible";
  const submit = (control) => enabled(control) && control.type === "submit" &&
    (control instanceof HTMLButtonElement || control instanceof HTMLInputElement);
  if (this.form) {
    const control = [...this.form.elements].find(submit);
    if (control) {
      if (!this.form.noValidate && !control.formNoValidate && !this.form.reportValidity()) return false;
      HTMLFormElement.prototype.requestSubmit.call(this.form, control);
      return true;
    }
    const buttons = [...this.form.elements].filter(
      (element) => element instanceof HTMLButtonElement && enabled(element),
    );
    if (buttons.length !== 1 || buttons[0].type !== "button") return false;
    buttons[0].click();
    return true;
  }
  for (let parent = this.parentElement; parent; parent = parent.parentElement) {
    const controls = [...parent.querySelectorAll("button, input[type=submit]")]
      .filter((control) => !control.form && submit(control));
    if (controls.length > 1) return false;
    if (controls.length === 1) {
      controls[0].click();
      return true;
    }
  }
  return false;
}`;

export async function fillLoginForm(
  cdp: CDPSession,
  origin: string,
  login: PreviewLogin,
  password: Redacted.Redacted<string>,
  protect: () => Promise<void>,
  beforePassword: () => void,
) {
  const { frameTree } = await frameTreeOf(cdp);
  if (frameTree.frame.securityOrigin !== origin)
    throw new PreviewFillLoginError({ reason: "originMismatch", origin: login.origin });

  const objectGroup = "t3-preview-login";
  try {
    for (const frame of sameOriginFrames(frameTree, origin)) {
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
        frameId: frame.id,
      });
      const { result } = await cdp.send("Runtime.evaluate", {
        expression: fieldsInFrame(origin),
        contextId: executionContextId,
        objectGroup,
      });
      if (!result.objectId) continue;
      const { result: fields } = await cdp.send("Runtime.getProperties", {
        objectId: result.objectId,
        ownProperties: true,
      });
      const usernameId = fields.find(({ name }) => name === "username")?.value?.objectId;
      const passwordId = fields.find(({ name }) => name === "password")?.value?.objectId;
      if (!passwordId) continue;

      const prepare = async (objectId: string, isPassword: boolean) => {
        const { node } = await cdp.send("DOM.describeNode", { objectId });
        await cdp.send("DOM.focus", { backendNodeId: node.backendNodeId });
        const { result } = await cdp.send("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: `function () {
            if (self.origin !== ${JSON.stringify(origin)} || !this.isConnected ||
                document.activeElement !== this || !document.hasFocus() ||
                (this.type === "password") !== ${isPassword}) return false;
            this.select();
            return document.activeElement === this;
          }`,
          returnByValue: true,
        });
        if (result.value !== true) throw new PreviewFillLoginError({ reason: "fillFailed" });
      };
      if (usernameId) {
        await prepare(usernameId, false);
        await cdp.send("Input.insertText", { text: login.username });
      }
      await protect();
      await prepare(passwordId, true);
      beforePassword();
      await cdp.send("Input.insertText", { text: Redacted.value(password) });
      const submission = await cdp
        .send("Runtime.callFunctionOn", {
          objectId: passwordId,
          functionDeclaration: SUBMIT,
          returnByValue: true,
        })
        .catch(() => undefined);
      return {
        submitted: submission?.exceptionDetails === undefined && submission?.result.value === true,
      };
    }
    throw new PreviewFillLoginError({ reason: "noLoginForm" });
  } finally {
    await cdp.send("Runtime.releaseObjectGroup", { objectGroup }).catch(constVoid);
  }
}
