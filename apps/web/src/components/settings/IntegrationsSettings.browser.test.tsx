import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  EnvironmentId,
  ProjectId,
  ServerConfig,
  ThreadId,
  type PreviewMatchingLogin,
  type PreviewFillLoginInput,
  type PreviewLogin,
  type PreviewLoginAddInput,
  type PreviewLoginUpdateInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Redacted from "effect/Redacted";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";

import { render } from "../../../test/render";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsPatch,
} from "../../hooks/useSettings";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import type { EnvironmentPresentation } from "../../state/environments";
import type { Project } from "../../types";

import { PreviewFillLoginButton } from "../preview/PreviewFillLoginButton";

const environmentId = EnvironmentId.make("browser-settings");
const config = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Desk",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    orchestrationProtocolVersion: 2,
    capabilities: {},
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session",
  },
  cwd: "/workspace/browser",
  keybindingsConfigPath: "/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/workspace/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {},
  previewLogins: true,
});
const environments: EnvironmentPresentation[] = [
  {
    environmentId,
    label: "Desk",
    displayUrl: "http://localhost:12345",
    relayManaged: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: config,
  },
];
const projects: Project[] = [
  {
    id: ProjectId.make("browser-project"),
    environmentId,
    title: "Browser project",
    workspaceRoot: "/workspace/browser",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-14T00:00:00.000Z",
    updatedAt: "2026-11-14T00:00:00.000Z",
  },
];

// Profiles, link target and the advanced rows only work in the desktop app.
vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments,
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => environmentId,
  usePrimaryEnvironment: () => environments[0]!,
  readEnvironment: () => environments[0]!,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => projects,
  useServerConfigs: () => new Map([[environmentId, config]]),
}));

const loginCommands = vi.hoisted(() => ({
  matches: vi.fn<() => ReadonlyArray<PreviewMatchingLogin>>(),
  fill: vi.fn<(input: PreviewFillLoginInput) => { submitted: boolean }>(),
  add: vi.fn<(input: PreviewLoginAddInput) => void>(),
  update: vi.fn<(input: PreviewLoginUpdateInput) => void>(),
}));

vi.mock(import("../../state/preview"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  const logins = Atom.make(AsyncResult.success<ReadonlyArray<PreviewLogin>>([]));
  const allowed = Atom.make(true);
  return {
    ...actual,
    previewEnvironment: {
      ...actual.previewEnvironment,
      logins: () => logins,
      matchingLogins: () => Atom.make(AsyncResult.success(loginCommands.matches())),
      fillLogin: {
        ...actual.previewEnvironment.fillLogin,
        permissionAtom: () => allowed,
        run: (_registry, { input }) => Effect.sync(() => loginCommands.fill(input)),
      },
      addLogin: {
        ...actual.previewEnvironment.addLogin,
        permissionAtom: () => allowed,
        run: (registry, { input }) =>
          Effect.sync(() => {
            loginCommands.add(input);
            const { password: _password, ...metadata } = input;
            const login = {
              ...metadata,
              id: "7f8b20bd-4e7f-4c15-b5b8-c0a59e028b6c",
              createdAt: "2026-11-14T00:00:00.000Z",
              lastUsedAt: null,
            };
            registry.set(logins, AsyncResult.success([login]));
            return login;
          }),
      },
      updateLogin: {
        ...actual.previewEnvironment.updateLogin,
        permissionAtom: () => allowed,
        run: (registry, { input }) =>
          Effect.sync(() => {
            loginCommands.update(input);
            const [previous] = AsyncResult.getOrElse(registry.get(logins), () => []);
            const { label, password: _password, ...metadata } = input;
            const { label: oldLabel, ...current } = previous!;
            const nextLabel = label === undefined ? oldLabel : label;
            const login = {
              ...current,
              ...metadata,
              ...(nextLabel == null ? {} : { label: nextLabel }),
            };
            registry.set(logins, AsyncResult.success([login]));
            return login;
          }),
      },
      removeLogin: {
        ...actual.previewEnvironment.removeLogin,
        permissionAtom: () => allowed,
        run: (registry) => Effect.sync(() => registry.set(logins, AsyncResult.success([]))),
      },
    },
  };
});

import { BrowserSettingsPanel } from "./IntegrationsSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";

const [group] = buildSidebarProjectSnapshots({
  projects,
  settings: DEFAULT_CLIENT_SETTINGS,
  primaryEnvironmentId: environmentId,
  resolveEnvironmentLabel: () => "Desk",
});
const isInert = (element: Element) => element.closest("[inert]") !== null;

it.each([
  { scope: "a project", search: { project: group!.projectKey } },
  {
    scope: "a checkout",
    search: { project: group!.projectKey, checkout: group!.memberProjects[0]!.physicalProjectKey },
  },
])("shows device preferences read-only for $scope", async ({ search }) => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    { browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }] },
    async () => {},
  );
  await using screen = await render(
    <SettingsScopeProvider search={search} onChange={() => {}}>
      <BrowserSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/browser" },
  );

  for (const name of ["Search engine", "Open links in"]) {
    expect(isInert(screen.getByRole("combobox", { name }).element())).toBe(true);
  }
  expect(isInert(screen.getByRole("switch", { name: "Agent browser access" }).element())).toBe(
    false,
  );
  // Profiles save for this device in every scope, but the default profile is a device preference.
  await expect.element(screen.getByRole("button", { name: "Add profile" })).toBeEnabled();
  await userEvent.click(screen.getByRole("button", { name: "Work options" }));
  await expect
    .element(page.getByRole("menuitem", { name: "Set as default" }))
    .toHaveAttribute("aria-disabled", "true");
});

it("saves a typed default viewport size on Enter", async () => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    { browserDefaultViewport: { _tag: "freeform", width: 1280, height: 800 } },
    async () => {},
  );
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <BrowserSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/browser" },
  );

  await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
  const width = screen.getByRole("textbox", { name: "Default viewport width" });
  await userEvent.clear(width);
  await userEvent.type(width, "1440");
  await userEvent.keyboard("{Enter}");
  await expect.element(width).toHaveFocus();
  expect(getClientSettings().browserDefaultViewport).toEqual({
    _tag: "freeform",
    width: 1440,
    height: 800,
  });
});

it("adds, edits and deletes a saved login from Browser settings", async () => {
  loginCommands.add.mockClear();
  loginCommands.update.mockClear();
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <BrowserSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/browser" },
  );

  await expect.element(screen.getByText("No saved logins yet.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Add login" }));
  const dialog = page.getByRole("dialog", { name: "Add login" });
  const website = dialog.getByLabelText("Website");
  const passwordField = dialog.getByLabelText("Password", { exact: true });
  const save = dialog.getByRole("button", { name: "Save login" });
  await userEvent.fill(website, "app.example.com");
  await userEvent.fill(dialog.getByLabelText("Username"), "developer");
  await userEvent.fill(passwordField, "fixture-password");
  await userEvent.click(save);
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Enter a full address like https://app.example.com");
  await userEvent.fill(website, "HTTPS://APP.Example.com:443/sign-in?next=/");
  await userEvent.fill(dialog.getByLabelText("Label (optional)"), "Staging");
  await userEvent.click(dialog.getByRole("checkbox", { name: "Also match subdomains" }));
  await userEvent.click(dialog.getByRole("button", { name: "Show password" }));
  await expect.element(passwordField).toHaveAttribute("type", "text");
  await userEvent.click(dialog.getByRole("button", { name: "Hide password" }));
  await userEvent.click(save);

  await expect.element(screen.getByText("Staging", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("https://app.example.com")).toBeVisible();
  await expect.element(screen.getByText("Never used")).toBeVisible();
  const [addInput] = loginCommands.add.mock.calls[0]!;
  expect(addInput.origin).toBe("https://app.example.com");
  expect(addInput.matchSubdomains).toBe(true);
  expect(Redacted.value(addInput.password)).toBe("fixture-password");

  await userEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
  const edit = page.getByRole("dialog", { name: "Edit login" });
  await expect.element(edit.getByLabelText("Password", { exact: true })).toHaveValue("");
  await userEvent.fill(edit.getByLabelText("Username"), "reviewer");
  await userEvent.click(edit.getByRole("button", { name: "Save login" }));
  await expect.element(screen.getByText("reviewer", { exact: true })).toBeVisible();
  expect(loginCommands.update.mock.calls[0]?.[0]).not.toHaveProperty("password");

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
  loginCommands.fill.mockReset().mockReturnValue({ submitted: true });
  loginCommands.matches.mockReset().mockReturnValue(entries);
  const threadId = ThreadId.make("browser-thread");
  await using screen = await render(
    <PreviewFillLoginButton
      threadRef={{ environmentId, threadId }}
      tabId="tab"
      url="https://app.example.com/sign-in?next=/"
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Fill login" }));
  if (entries.length === 0) {
    await expect.element(page.getByText("No saved login for app.example.com")).toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: "Add login" }));
    await expect
      .element(page.getByRole("dialog").getByLabelText("Website"))
      .toHaveValue("https://app.example.com");
    expect(loginCommands.fill).not.toHaveBeenCalled();
    return;
  }
  if (entries.length > 1) {
    expect(loginCommands.fill).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("menuitem", { name: "Work developer" }));
  }
  await expect.element(screen.getByRole("status")).toHaveTextContent("Signed in");
  expect(loginCommands.fill).toHaveBeenCalledExactlyOnceWith({
    threadId,
    tabId: "tab",
    loginId: entries.at(-1)?.id,
  });
});
