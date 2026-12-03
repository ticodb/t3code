import { act, fakeTimers, render, type Screen } from "../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type HostStorageVolume,
  type StorageCleanupReport,
  type StorageLocationsStatus,
} from "@t3tools/contracts";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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
      scope: { kind: "all" },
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

function setRetentionValues(
  artifactDays: ReadonlyArray<number | null>,
  logDays: ReadonlyArray<number | null> = artifactDays.map(() => null),
  environmentIds: readonly string[] = ["env-a", "env-b"],
) {
  state.targets = artifactDays.map((browserArtifactsAfterDays, index) => ({
    environmentId: environmentIds[index]!,
    settings: {
      ...state.settings,
      storageCleanup: {
        ...state.settings.storageCleanup,
        browserArtifactsAfterDays,
        logsAfterDays: logDays[index]!,
      },
    },
  }));
  state.settings = state.targets[0]?.settings ?? state.settings;
}

const panel = () => (
  <RegistryProvider>
    <StorageCleanupSections />
  </RegistryProvider>
);
const deleteButton = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Delete now",
  )!;

it("keeps cleanup disabled when settled retention and all other rules are off", async () => {
  setup();
  await using screen = await render(panel());
  const button = deleteButton(screen.container);

  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(state.run).not.toHaveBeenCalled();
});

const rule = "Delete old browser artifacts";
const ruleSwitch = (screen: Screen) => screen.getByRole("switch", { name: rule });
const daysInput = (screen: Screen) => screen.getByLabelText(`${rule} in days`);
const saves = () => state.update.mock.calls.map(([patch]) => patch.storageCleanup);
const failSave = (index: number) => act(() => state.update.mock.calls[index]?.[1]?.onFailed?.());
const withSavedAge = (days: number) => {
  state.settings = {
    ...state.settings,
    storageCleanup: { ...state.settings.storageCleanup, browserArtifactsAfterDays: days },
  };
};

it.each([
  { locale: "en", one: "day", other: "days" },
  { locale: "de", one: "Tag", other: "Tage" },
])(
  "labels retention ages of 1 and 8 as $one and $other in $locale",
  async ({ locale, one, other }) => {
    setup();
    setRetentionValues([1], [8]);
    await using screen = await render(panel(), { locale });

    const unitBesideAge = (age: string) =>
      Array.from(screen.container.querySelectorAll("input")).find((input) => input.value === age)
        ?.nextElementSibling?.textContent;
    await expect.poll(() => unitBesideAge("1")).toBe(one);
    expect(unitBesideAge("8")).toBe(other);
  },
);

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

it("discards a retention draft on Escape, on leaving it untouched, or when switched back off", async () => {
  setup();
  await using screen = await render(panel());
  await userEvent.click(ruleSwitch(screen));
  await expect.element(daysInput(screen)).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(ruleSwitch(screen)).not.toBeChecked();

  await userEvent.click(ruleSwitch(screen));
  await expect.element(daysInput(screen)).toHaveFocus();
  await userEvent.click(screen.getByRole("heading", { name: rule }));
  await expect.element(ruleSwitch(screen)).not.toBeChecked();

  await userEvent.click(ruleSwitch(screen));
  await userEvent.fill(daysInput(screen), "30");
  await userEvent.click(ruleSwitch(screen));
  await expect.element(daysInput(screen)).not.toBeInTheDocument();
  await expect.element(ruleSwitch(screen)).not.toBeChecked();
  expect(state.update).not.toHaveBeenCalled();
});

it("saves an edited draft when focus leaves its row, not when it reaches the switch", async () => {
  setup();
  await using screen = await render(panel());
  await userEvent.click(ruleSwitch(screen));
  await userEvent.fill(daysInput(screen), "30");
  await userEvent.tab();
  await expect.element(ruleSwitch(screen)).toHaveFocus();
  expect(state.update).not.toHaveBeenCalled();
  await userEvent.tab();
  expect(saves()).toEqual([{ browserArtifactsAfterDays: 30 }]);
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

it("does not save the draft age when Enter is pressed on invalid text", async () => {
  setup();
  await using screen = await render(panel());
  await userEvent.click(ruleSwitch(screen));
  await userEvent.fill(daysInput(screen), "+");
  await userEvent.keyboard("{Enter}");
  expect(state.update).not.toHaveBeenCalled();
});

it("switching an edited saved rule off never saves its age afterwards", async () => {
  setup();
  withSavedAge(30);
  await using screen = await render(panel());
  await userEvent.click(daysInput(screen));
  await userEvent.keyboard("{Control>}a{/Control}40");
  await userEvent.click(ruleSwitch(screen));
  await expect.element(ruleSwitch(screen)).not.toBeChecked();
  await userEvent.click(screen.getByRole("heading", { name: rule }));
  expect(saves()).toEqual([{ browserArtifactsAfterDays: null }]);
});

it("returns a newly enabled retention rule to off when its first save fails", async () => {
  setup();
  await using screen = await render(panel());
  await userEvent.click(ruleSwitch(screen));
  await expect.element(daysInput(screen)).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(saves()).toEqual([{ browserArtifactsAfterDays: 8 }]);

  await failSave(0);
  await expect.element(ruleSwitch(screen)).not.toBeChecked();
});

it("keeps a newer pending age open when an older first save fails", async () => {
  setup();
  await using screen = await render(panel());
  await userEvent.click(ruleSwitch(screen));
  for (const age of ["30", "60"]) {
    await userEvent.fill(daysInput(screen), age);
    await userEvent.keyboard("{Enter}");
  }
  expect(saves()).toHaveLength(2);

  await failSave(0);
  await expect.element(daysInput(screen)).toHaveValue("60");
  await expect.element(ruleSwitch(screen)).toBeChecked();
});

it("settles mixed retention statuses independently across selected machines", async () => {
  setup();
  using _timers = fakeTimers();
  await using screen = await render(panel());
  const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  await advance(300);
  setRetentionValues([8, null], [8, null]);
  await screen.rerender(panel());
  await advance(125);
  await expect.element(screen.getByTestId("artifact-retention-status")).not.toBeInTheDocument();
  await expect.element(screen.getByTestId("logs-retention-status")).not.toBeInTheDocument();
  setRetentionValues([null, null], [8, null]);
  await screen.rerender(panel());
  await advance(8);
  await expect.element(screen.getByTestId("logs-retention-status")).not.toBeInTheDocument();
  await advance(117);
  await expect.element(screen.getByTestId("logs-retention-status")).not.toBeInTheDocument();
  setRetentionValues([null, null]);
  await screen.rerender(panel());
  await advance(300);
  await expect.element(screen.getByTestId("artifact-retention-status")).not.toBeInTheDocument();
  await expect.element(screen.getByTestId("logs-retention-status")).not.toBeInTheDocument();

  setRetentionValues([8, null]);
  await screen.rerender(panel());
  await advance(300);
  await expect
    .element(screen.getByTestId("artifact-retention-status"))
    .toHaveTextContent("Mixed across selected machines");
  await expect.element(screen.getByTestId("logs-retention-status")).not.toBeInTheDocument();

  setRetentionValues([null, null]);
  await screen.rerender(panel());
  await advance(75);
  await expect
    .element(screen.getByTestId("artifact-retention-status"))
    .toHaveTextContent("Mixed across selected machines");
  setRetentionValues([8, null]);
  await screen.rerender(panel());
  await advance(133);
  await expect
    .element(screen.getByTestId("artifact-retention-status"))
    .toHaveTextContent("Mixed across selected machines");
  setRetentionValues([null, null]);
  await screen.rerender(panel());
  await advance(133);
  await expect
    .element(screen.getByTestId("artifact-retention-status"))
    .toHaveTextContent("Mixed across selected machines");
  await advance(117);
  await expect
    .element(screen.getByTestId("artifact-retention-status"))
    .toHaveTextContent("Mixed across selected machines");
  setRetentionValues([8, null]);
  await screen.rerender(panel());
  await advance(300);
  await expect
    .element(screen.getByTestId("artifact-retention-status"))
    .toHaveTextContent("Mixed across selected machines");

  setRetentionValues([8], [null], ["env-c"]);
  await screen.rerender(panel());
  await expect.element(screen.getByTestId("artifact-retention-status")).not.toBeInTheDocument();

  setRetentionValues([null, null], [null, null], ["env-c", "env-d"]);
  await screen.rerender(panel());
  await expect.element(screen.getByTestId("artifact-retention-status")).not.toBeInTheDocument();

  setRetentionValues([null, null], [8, null]);
  await screen.rerender(panel());
  await advance(300);
  await expect.element(screen.getByTestId("artifact-retention-status")).not.toBeInTheDocument();
  await expect
    .element(screen.getByTestId("logs-retention-status"))
    .toHaveTextContent("Mixed across selected machines");
  setRetentionValues([null, null]);
  await screen.rerender(panel());
  await advance(300);
  await expect.element(screen.getByTestId("logs-retention-status")).not.toBeInTheDocument();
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
