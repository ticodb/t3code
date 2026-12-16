import {
  ThreadId,
  WS_METHODS,
  type PreviewMatchingLogin,
  type PreviewFillLoginInput,
  type PreviewLogin,
  type PreviewLoginAddInput,
  type PreviewLoginUpdateInput,
  type T3fillLoginImportInput,
  type T3fillLoginImportResult,
  type T3fillLoginList,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";

import {
  answerRpc,
  ENVIRONMENT_ID as environmentId,
  installFakeConnection,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { PreviewFillLoginButton } from "../preview/PreviewFillLoginButton";
import { PreviewLoginsSettings } from "./PreviewLoginsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";

const fixturePassword = "fixture-password";

async function fixture({
  matching = [],
  t3fill = { available: false },
}: {
  readonly matching?: ReadonlyArray<PreviewMatchingLogin>;
  readonly t3fill?: T3fillLoginList;
} = {}) {
  using stack = new DisposableStack();
  stack.use(await installFakeConnection([], { previewLogins: true }));
  const fill: PreviewFillLoginInput[] = [];
  const imports: T3fillLoginImportInput[] = [];
  const adds: Array<{ origin: string; matchSubdomains: boolean; passwordMatches: boolean }> = [];
  const updates: Array<{ hasPassword: boolean }> = [];
  let saved: PreviewLogin | undefined;
  let listed = t3fill;
  stack.use(
    answerRpc(WS_METHODS.previewLoginsList, () => Effect.sync(() => (saved ? [saved] : []))),
  );
  stack.use(answerRpc(WS_METHODS.previewLoginsListT3fill, () => Effect.sync(() => listed)));
  stack.use(
    answerRpc(WS_METHODS.previewLoginsImportT3fill, (input: T3fillLoginImportInput) =>
      Effect.sync((): T3fillLoginImportResult => {
        imports.push(input);
        if (listed.available)
          listed = {
            available: true,
            entries: listed.entries.map((entry) =>
              entry.username === "developer" ? { ...entry, alreadySaved: true } : entry,
            ),
          };
        return [
          { status: "imported" },
          { status: "skipped" },
          { status: "failed", reason: "keychainDenied" },
        ];
      }),
    ),
  );
  stack.use(answerRpc(WS_METHODS.previewMatchingLogins, () => Effect.succeed(matching)));
  stack.use(
    answerRpc(WS_METHODS.previewFillLogin, (input: PreviewFillLoginInput) =>
      Effect.sync(() => {
        fill.push(input);
        return { submitted: true };
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.previewLoginsAdd, (input: PreviewLoginAddInput) =>
      Effect.sync(() => {
        const { password, ...metadata } = input;
        adds.push({
          origin: metadata.origin,
          matchSubdomains: metadata.matchSubdomains,
          passwordMatches: Redacted.value(password) === fixturePassword,
        });
        saved = {
          ...metadata,
          id: "7f8b20bd-4e7f-4c15-b5b8-c0a59e028b6c",
          createdAt: "2026-11-14T00:00:00.000Z",
          lastUsedAt: null,
        };
        return saved;
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.previewLoginsUpdate, (input: PreviewLoginUpdateInput) =>
      Effect.sync(() => {
        updates.push({ hasPassword: Object.hasOwn(input, "password") });
        const { label, password: _password, ...metadata } = input;
        if (saved === undefined) throw new Error("No login to update");
        const { label: oldLabel, ...current } = saved;
        const nextLabel = label === undefined ? oldLabel : label;
        saved = { ...current, ...metadata, ...(nextLabel == null ? {} : { label: nextLabel }) };
        return saved;
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.previewLoginsRemove, () =>
      Effect.sync(() => {
        saved = undefined;
      }),
    ),
  );
  const resources = stack.move();
  return { fill, imports, adds, updates, [Symbol.dispose]: () => resources.dispose() };
}

it("imports checked t3fill logins and keeps the result beside each website after refresh", async () => {
  const entries = [
    { name: "APP.example.com:443", username: "developer", alreadySaved: false },
    { name: "http://staging.example.com/sign-in", username: "reviewer", alreadySaved: false },
    { name: "admin", username: "operator", alreadySaved: false },
    { name: "saved.example.com", username: "owner", alreadySaved: true },
  ];
  using browser = await fixture({ t3fill: { available: true, entries } });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <PreviewLoginsSettings />
      </SettingsScopeProvider>
    </AppAtomRegistryProvider>,
    { router: "/settings/browser" },
  );
  await userEvent.click(screen.getByRole("button", { name: "Import from t3fill" }));
  const dialog = page.getByRole("dialog", { name: "Import from t3fill" });
  const developer = dialog.getByRole("listitem").filter({ hasText: "developer" });
  const reviewer = dialog.getByRole("listitem").filter({ hasText: "reviewer" });
  const operator = dialog.getByRole("listitem").filter({ hasText: "operator" });
  const owner = dialog.getByRole("listitem").filter({ hasText: "owner" });
  await expect
    .element(developer.getByRole("textbox", { name: "Website" }))
    .toHaveValue("https://app.example.com");
  await expect
    .element(reviewer.getByRole("textbox", { name: "Website" }))
    .toHaveValue("http://staging.example.com");
  await expect.element(operator.getByRole("textbox", { name: "Website" })).toHaveValue("");
  await expect.element(operator.getByRole("checkbox")).toBeDisabled();
  await expect.element(owner.getByRole("checkbox")).toBeChecked();
  await expect.element(owner.getByRole("checkbox")).toBeDisabled();
  await expect.element(owner.getByText("Already saved")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Import 0 logins" })).toBeDisabled();

  await userEvent.click(developer.getByRole("checkbox"));
  await expect.element(dialog.getByRole("button", { name: "Import 1 login" })).toBeEnabled();
  await userEvent.click(reviewer.getByRole("checkbox"));
  await expect.element(dialog.getByRole("button", { name: "Import 2 logins" })).toBeEnabled();
  await userEvent.fill(
    operator.getByRole("textbox", { name: "Website" }),
    "https://admin.example.com/login",
  );
  await userEvent.click(operator.getByRole("checkbox"));
  await userEvent.click(dialog.getByRole("button", { name: "Import 3 logins" }));

  expect(browser.imports).toEqual([
    {
      entries: [
        { name: entries[0]!.name, username: "developer", origin: "https://app.example.com" },
        { name: entries[1]!.name, username: "reviewer", origin: "http://staging.example.com" },
        { name: "admin", username: "operator", origin: "https://admin.example.com" },
      ],
    },
  ]);
  await expect.element(developer.getByText("Imported", { exact: true })).toBeVisible();
  await expect.element(developer.getByRole("checkbox")).toBeDisabled();
  await expect.element(reviewer.getByText("Already saved")).toBeVisible();
  await expect.element(operator.getByText("Keychain access was denied.")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Import 1 login" })).toBeEnabled();
  await userEvent.click(dialog.getByRole("button", { name: "Close" }));
  await userEvent.click(screen.getByRole("button", { name: "Import from t3fill" }));
  await expect.element(developer.getByText("Already saved")).toBeVisible();
});

it("adds, edits and deletes a saved login from Browser settings", async () => {
  using browser = await fixture();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SettingsScopeProvider search={{}} onChange={() => {}}>
        <PreviewLoginsSettings />
      </SettingsScopeProvider>
    </AppAtomRegistryProvider>,
    { router: "/settings/browser" },
  );

  await expect.element(screen.getByText("No saved logins yet.")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Import from t3fill" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Add login" }));
  const dialog = page.getByRole("dialog", { name: "Add login" });
  const website = dialog.getByLabelText("Website");
  const passwordField = dialog.getByLabelText("Password", { exact: true });
  const save = dialog.getByRole("button", { name: "Save login" });
  await userEvent.fill(website, "app.example.com");
  await userEvent.fill(dialog.getByLabelText("Username"), "developer");
  await userEvent.fill(passwordField, fixturePassword);
  await userEvent.click(save);
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Enter a full address like https://app.example.com");
  await userEvent.fill(website, "HTTPS://APP.Example.com:443/sign-in?next=/");
  await userEvent.fill(dialog.getByLabelText("Label (optional)"), "Staging");
  await userEvent.click(dialog.getByRole("checkbox", { name: "Also match subdomains" }));
  await userEvent.click(dialog.getByRole("button", { name: "Show password" }));
  expect((passwordField.element() as HTMLInputElement).type).toBe("text");
  await userEvent.click(dialog.getByRole("button", { name: "Hide password" }));
  await userEvent.click(save);

  await expect.element(screen.getByText("Staging", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("https://app.example.com")).toBeVisible();
  await expect.element(screen.getByText("Never used")).toBeVisible();
  expect(browser.adds).toEqual([
    {
      origin: "https://app.example.com",
      matchSubdomains: true,
      passwordMatches: true,
    },
  ]);

  await userEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
  const edit = page.getByRole("dialog", { name: "Edit login" });
  const editPassword = edit.getByLabelText("Password", { exact: true });
  expect((editPassword.element() as HTMLInputElement).value.length).toBe(0);
  await userEvent.fill(edit.getByLabelText("Username"), "reviewer");
  await userEvent.click(edit.getByRole("button", { name: "Save login" }));
  await expect.element(screen.getByText("reviewer", { exact: true })).toBeVisible();
  expect(browser.updates).toEqual([{ hasPassword: false }]);

  await userEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));
  const confirm = page.getByRole("alertdialog", { name: "Delete login?" });
  await userEvent.click(confirm.getByRole("button", { name: "Delete login" }));
  await expect.element(screen.getByText("No saved logins yet.")).toBeVisible();
});

it.each([
  { state: "one match", entries: [{ id: "one", label: "Staging", username: "qa" }] },
  {
    state: "several matches",
    entries: [
      { id: "one", label: "Staging", username: "qa" },
      { id: "two", label: "Work", username: "developer" },
    ],
  },
  { state: "no matches", entries: [] },
])("handles $state in the browser toolbar", async ({ entries }) => {
  using browser = await fixture({ matching: entries });
  const threadId = ThreadId.make("browser-thread");
  await using screen = await render(
    <AppAtomRegistryProvider>
      <PreviewFillLoginButton
        threadRef={{ environmentId, threadId }}
        tabId="tab"
        url="https://app.example.com/sign-in?next=/"
      />
    </AppAtomRegistryProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Fill login" }));
  if (entries.length === 0) {
    await expect.element(page.getByText("No saved login for app.example.com")).toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: "Add login" }));
    await expect
      .element(page.getByRole("dialog").getByLabelText("Website"))
      .toHaveValue("https://app.example.com");
    expect(browser.fill).toEqual([]);
    return;
  }
  if (entries.length > 1) {
    expect(browser.fill).toEqual([]);
    await userEvent.click(page.getByRole("menuitem", { name: "Work developer" }));
  }
  await expect.element(screen.getByRole("status")).toHaveTextContent("Signed in");
  expect(browser.fill).toEqual([
    {
      threadId,
      tabId: "tab",
      loginId: entries.at(-1)?.id,
    },
  ]);
});
