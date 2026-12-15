import { act, render, type Screen } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type HostStorageVolume,
  type StorageCleanupReport,
  type StorageLocationsStatus,
} from "@t3tools/contracts";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  settings: {} as typeof DEFAULT_SERVER_SETTINGS,
  targets: [] as Array<{ environmentId: string; settings: typeof DEFAULT_SERVER_SETTINGS }>,
  run: vi.fn(),
  update: vi.fn(),
  report: null as StorageCleanupReport | null,
  locations: null as StorageLocationsStatus | null,
  volumes: [] as HostStorageVolume[],
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const report = Atom.make(() => ({ _tag: "Success", value: state.report, waiting: false }));
  const allowed = Atom.make(true);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      storageCleanupReport: (() => report) as never,
      storageLocations: () =>
        Atom.make<ReturnType<typeof AsyncResult.success<StorageLocationsStatus>>>(() =>
          AsyncResult.success(state.locations ?? { locations: [], suggestion: null }),
        ),

      storageVolumes: () => Atom.make(() => AsyncResult.success(state.volumes)),
      runStorageCleanup: {
        ...actual.serverEnvironment.runStorageCleanup,
        permissionAtom: () => allowed,
      },
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.run) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environments = state.targets.map(({ environmentId, settings }) => ({
      environmentId,
      label: environmentId,
      serverConfig: {
        settings,
        environment: {
          capabilities: {
            storageLocations: true,
            storageCleanup: true,
            storageCleanupRun: true,
            settledWorktreeCleanup: true,
          },
        },
      },
    }));
    return {
      scope: { kind: "all", environmentIds: environments.map((entry) => entry.environmentId) },
      environment: environments.length === 1 ? environments[0]! : null,
      environments,
      connectedEnvironments: environments,
      targets: state.targets,
      target: null,
    };
  }) as never,
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => state.settings) as never,
  useScopedSettingsMixed: () => false,
  useScopedSettingsWriteAllowed: () => true,
  useUpdateScopedSettings: () => state.update,
  useClearScopedSettings: () => vi.fn(),
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
  SettingsRow: ({ title, description, status, control, children, resetAction }) => (
    <div>
      <h3>{title}</h3>
      {description}
      {status && (
        <div
          data-testid={`${title === "Delete old browser artifacts" ? "artifact" : "logs"}-retention-status`}
        >
          {status}
        </div>
      )}
      {control}
      {resetAction}
      {children}
    </div>
  ),
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: vi.fn() } };
});

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
import { StorageLocationsSection } from "./StorageLocationsSettings";
vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

import { AppRouteModal } from "../AppRouteModal";
import { StorageCleanupSections } from "./StorageSettings";

function setup() {
  state.settings = {
    ...DEFAULT_SERVER_SETTINGS,
    storageCleanup: {
      worktreeKeepWhen: "uncommitted-changes",
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    },
    projectSettingsOverrides: {},
  };
  state.targets = ["env-a", "env-b"].map((environmentId) => ({
    environmentId,
    settings: state.settings,
  }));
  state.report = null;
  state.locations = null;
  state.volumes = [];
  state.run.mockReset();
  state.update.mockReset();
}

const panel = () => (
  <RegistryProvider>
    <StorageCleanupSections />
  </RegistryProvider>
);

const rule = "Delete old browser artifacts";
const ruleSwitch = (screen: Screen) => screen.getByRole("switch", { name: rule });
const daysInput = (screen: Screen) => screen.getByLabelText(`${rule} in days`);
const saves = () => state.update.mock.calls.map(([patch]) => patch.storageCleanup);
const withSavedAge = (days: number) => {
  state.settings = {
    ...state.settings,
    storageCleanup: { ...state.settings.storageCleanup, browserArtifactsAfterDays: days },
  };
};

it("saves a newly enabled retention rule only once its age is committed", async () => {
  setup();
  await using screen = await render(panel());
  await userEvent.click(ruleSwitch(screen));
  expect(state.update).not.toHaveBeenCalled();
  await expect.element(ruleSwitch(screen)).toBeChecked();
  await expect.element(daysInput(screen)).toHaveFocus();

  await userEvent.fill(daysInput(screen), "30");
  await userEvent.keyboard("{Enter}");
  expect(saves()).toEqual([{ browserArtifactsAfterDays: 30 }]);
  await expect.element(daysInput(screen)).toHaveFocus();
  await expect.element(ruleSwitch(screen)).toBeChecked();
});

it("discards an unsaved edit to a saved retention age on Escape without closing Settings", async () => {
  setup();
  withSavedAge(30);
  await using _screen = await render(
    <RegistryProvider>
      <AppRouteModal label="Settings">
        <StorageCleanupSections />
      </AppRouteModal>
    </RegistryProvider>,
    { router: "/settings/storage" },
  );
  const settings = page.getByRole("dialog", { name: "Settings" });
  const input = page.getByLabelText(`${rule} in days`);
  await expect.element(settings).toHaveFocus();

  for (const edit of ["1", "", "+"]) {
    await userEvent.fill(input, edit);
    await userEvent.keyboard("{Escape}");
    await expect.element(settings).toHaveAttribute("data-open");
    await expect.element(input).toHaveValue("30");
    await expect.element(input).toHaveFocus();
    expect(state.update).not.toHaveBeenCalled();
  }

  await userEvent.keyboard("5");
  await expect.element(input).toHaveValue("5");
  await userEvent.keyboard("{Escape}");
  await expect.element(settings).toHaveAttribute("data-open");
  await expect.element(input).toHaveValue("30");
  await expect.element(input).toHaveFocus();
  expect(state.update).not.toHaveBeenCalled();

  const paste = (text: string) =>
    act(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      input
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
    });

  await paste("1");
  await expect.element(input).toHaveValue("1");
  await userEvent.keyboard("{Escape}");
  await expect.element(settings).toHaveAttribute("data-open");
  await expect.element(input).toHaveValue("30");
  await expect.element(input).toHaveFocus();
  expect(state.update).not.toHaveBeenCalled();

  await paste("+");
  await expect.element(input).toHaveValue("30");
  await userEvent.keyboard("{Escape}");
  await expect.element(settings).not.toBeInTheDocument();
  expect(state.update).not.toHaveBeenCalled();
});

it("keeps Settings and the typed age open on an IME Escape", async () => {
  setup();
  withSavedAge(30);
  await using _screen = await render(
    <RegistryProvider>
      <AppRouteModal label="Settings">
        <StorageCleanupSections />
      </AppRouteModal>
    </RegistryProvider>,
    { router: "/settings/storage" },
  );
  const settings = page.getByRole("dialog", { name: "Settings" });
  const input = page.getByLabelText(`${rule} in days`);
  await userEvent.fill(input, "5");

  for (const composition of [
    { isComposing: true, keyCode: 27 },
    { isComposing: false, keyCode: 229 },
  ]) {
    await act(() =>
      input.element().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          ...composition,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await expect.element(settings).toHaveAttribute("data-open");
    await expect.element(input).toHaveValue("5");
  }
  expect(state.update).not.toHaveBeenCalled();
});

it("saves a stepped first age only once it is committed", async () => {
  setup();
  await using screen = await render(panel());
  await userEvent.click(ruleSwitch(screen));
  await userEvent.click(screen.getByRole("button", { name: `Increase ${rule}` }));
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(daysInput(screen)).toHaveValue("10");
  expect(state.update).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(saves()).toEqual([{ browserArtifactsAfterDays: 10 }]);
});

it("shows each location, reports a disconnected volume, and resets its path", async () => {
  setup();
  state.settings = {
    ...state.settings,
    storageLocations: { ...state.settings.storageLocations, scratch: "/Volumes/Archive/scratch" },
  };
  state.targets = [{ environmentId: "env-a", settings: state.settings }];
  state.locations = {
    locations: [
      {
        kind: "scratch",
        configured: "/Volumes/Archive/scratch",
        effective: "/home/test/scratch",
        available: false,
        fallbackReason: "volume-unmounted",
        volume: null,
      },
      {
        kind: "temp",
        configured: "/home/test/custom/temp",
        effective: "/home/test/agent-temp",
        available: false,
        fallbackReason: "folder-unavailable",
        volume: null,
      },
    ],
    suggestion: null,
  };
  await using screen = await render(
    <RegistryProvider>
      <StorageLocationsSection />
    </RegistryProvider>,
  );
  for (const label of [
    "Worktrees",
    "Scratch",
    "Agent temp files",
    "Captures",
    "Logs",
    "Caches",
    "Emulators and simulators",
  ]) {
    await expect.element(screen.getByRole("textbox", { name: label, exact: true })).toBeVisible();
  }
  for (const warning of [
    "Not connected. Using the internal disk.",
    "Folder not available. Using the default folder.",
  ]) {
    await expect.element(screen.getByText(warning)).toBeVisible();
    await expect.element(screen.getByText(warning)).toHaveClass("text-warning");
  }
  await expect
    .element(screen.getByRole("button", { name: "Reset Worktrees", exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Reset Scratch", exact: true }).click();
  expect(state.update).toHaveBeenCalledWith({ storageLocations: { scratch: "" } }, undefined);
});

const volumeOptions: HostStorageVolume[] = [
  {
    path: "/",
    name: "Internal disk",
    freeBytes: 19 * 1024 ** 3,
    totalBytes: null,
    network: false,
    removable: false,
  },
  {
    path: "/Volumes/Archive",
    name: "Archive",
    freeBytes: 1.1 * 1024 ** 4,
    totalBytes: 2 * 1024 ** 4,
    network: false,
    removable: true,
  },
  {
    path: "/mnt/studio",
    name: "studio-nas",
    freeBytes: null,
    totalBytes: null,
    network: true,
    removable: false,
  },
];

it.each(["/", "/mnt/studio"])(
  "resets Scratch when choosing its default volume %s",
  async (defaultVolumePath) => {
    setup();
    state.settings = {
      ...state.settings,
      storageLocations: {
        ...state.settings.storageLocations,
        scratch: "/Volumes/Archive/t3-scratch",
      },
    };
    state.targets = [{ environmentId: "env-a", settings: state.settings }];
    state.volumes = volumeOptions;
    const location = {
      kind: "scratch" as const,
      configured: "/Volumes/Archive/t3-scratch",
      effective: "/Volumes/Archive/t3-scratch",
      available: true,
      volume: volumeOptions[1]!,
      defaultVolumePath,
    };
    state.locations = { suggestion: null, locations: [location] };
    await using screen = await render(
      <RegistryProvider>
        <StorageLocationsSection />
      </RegistryProvider>,
    );
    await expect.element(screen.getByText("Archive · 1.1 TB free of 2 TB · USB")).toBeVisible();
    await screen.getByRole("button", { name: "Choose folder for Scratch" }).click();
    const dialog = screen.getByRole("dialog", { name: "Choose volume" });
    const name = defaultVolumePath === "/" ? /^Internal disk/ : /^studio-nas/;
    await dialog.getByRole("button", { name }).click();
    expect(state.update).toHaveBeenCalledWith({ storageLocations: { scratch: "" } }, undefined);
  },
);

it("shows free space and connection type and saves a folder on another volume", async () => {
  setup();
  state.targets = [{ environmentId: "env-a", settings: state.settings }];
  state.volumes = volumeOptions;
  await using screen = await render(
    <RegistryProvider>
      <StorageLocationsSection />
    </RegistryProvider>,
  );
  await screen.getByRole("button", { name: "Choose folder for Scratch" }).click();
  const dialog = screen.getByRole("dialog", { name: "Choose volume" });
  await expect
    .element(dialog.getByRole("button", { name: "Internal disk · 19 GB free", exact: true }))
    .toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "studio-nas · Network", exact: true }))
    .toBeVisible();
  await dialog
    .getByRole("button", { name: "Archive · 1.1 TB free of 2 TB · USB", exact: true })
    .click();
  expect(state.update).toHaveBeenCalledWith(
    { storageLocations: { scratch: "/Volumes/Archive/t3-scratch" } },
    undefined,
  );
});
