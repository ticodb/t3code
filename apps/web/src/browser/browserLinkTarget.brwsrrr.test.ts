import type { BrowserLinkTarget } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveLinkTarget } from "./browserLinkTarget";

const settings = vi.hoisted(() => ({ browserLinkTarget: "system" as BrowserLinkTarget }));

vi.mock("~/hooks/useSettings", () => ({
  ensureClientSettingsHydrated: vi.fn(async () => undefined),
  getClientSettings: () => settings,
}));

const click = { metaKey: false, ctrlKey: false };

describe("resolveLinkTarget", () => {
  it("leaves non-web schemes to the shell", () => {
    for (const url of ["mailto:someone@example.com", "vscode://file/x", "not a url"]) {
      expect(resolveLinkTarget({ url, event: click, preference: "app", canOpenInApp: true })).toBe(
        "system",
      );
    }
  });
  it.each([
    { available: true, modifier: undefined, target: "brwsrrr" },
    { available: false, modifier: undefined, target: "system" },
    { available: true, modifier: "metaKey", target: "system" },
    { available: true, modifier: "shiftKey", target: "system" },
    { available: true, modifier: "altKey", target: "system" },
  ])(
    "honors the brwsrrr preference with desktop support ($available) and the system shortcut ($modifier)",
    ({ available, modifier, target }) => {
      expect(
        resolveLinkTarget({
          url: "https://example.com/",
          event: { ...click, ...(modifier ? { [modifier]: true } : {}) },
          preference: "brwsrrr",
          canOpenInApp: true,
          canOpenInBrwsrrr: available,
        }),
      ).toBe(target);
    },
  );
});
