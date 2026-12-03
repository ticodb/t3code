import {
  normalizePreviewLoginOrigin,
  suggestT3fillLoginOrigin,
  type EnvironmentId,
  type T3fillLoginEntry,
  type T3fillLoginImportOutcome,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { part, plural, T, useGT } from "gt-react";
import { useId, useState, type SubmitEvent } from "react";

import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";

function ImportOutcome({ outcome }: { readonly outcome: T3fillLoginImportOutcome }) {
  if (outcome.status === "imported") return <T>Imported</T>;
  if (outcome.status === "skipped") return <T>Already saved</T>;
  switch (outcome.reason) {
    case "unavailable":
      return <T>t3fill import requires a macOS host.</T>;
    case "invalidOrigin":
      return <T>Enter a full address like https://app.example.com</T>;
    case "invalidUsername":
      return <T>This t3fill login has no username.</T>;
    case "keychainDenied":
      return <T>Keychain access was denied.</T>;
    case "missingPassword":
      return <T>This t3fill password could not be found.</T>;
    case "keychainRead":
      return <T>Could not read this login from Keychain.</T>;
    case "saveFailed":
      return <T>Could not save the login. Try again.</T>;
  }
}

type ImportRow = {
  readonly website: string;
  readonly selected: boolean;
  readonly outcome?: T3fillLoginImportOutcome;
};

export function T3fillImportDialog({
  environmentId,
  entries,
  allowed,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly entries: ReadonlyArray<T3fillLoginEntry>;
  readonly allowed: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [rows, setRows] = useState<ReadonlyArray<ImportRow>>(() =>
    entries.map(({ name }) => ({
      website: suggestT3fillLoginOrigin(name) ?? "",
      selected: false,
    })),
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const importLogins = useAtomCommand(previewEnvironment.importT3fillLogins, {
    reportFailure: false,
    reportDefect: false,
  });
  const selected = rows.flatMap((row, index) => {
    const origin = normalizePreviewLoginOrigin(row.website);
    const entry = entries[index]!;
    return row.selected && origin !== null
      ? [{ index, entry: { name: entry.name, username: entry.username, origin } }]
      : [];
  });
  const count = selected.length;
  const hasResults = rows.some((row) => row.outcome !== undefined);

  function updateRow(index: number, update: (row: ImportRow) => ImportRow) {
    setRows((previous) => previous.map((row, i) => (i === index ? update(row) : row)));
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !allowed || count === 0) return;
    setBusy(true);
    setFailed(false);
    const result = await importLogins({
      environmentId,
      input: { entries: selected.map(({ entry }) => entry) },
    });
    setBusy(false);
    if (AsyncResult.isSuccess(result)) {
      const outcomes = new Map(selected.map(({ index }, i) => [index, result.value[i]]));
      setRows((previous) =>
        previous.map((row, index) => {
          const outcome = outcomes.get(index);
          return outcome === undefined
            ? row
            : { ...row, selected: outcome.status === "failed", outcome };
        }),
      );
    } else {
      setFailed(true);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup showCloseButton={false}>
        <form onSubmit={submit} autoComplete="off" className="flex min-h-0 flex-col">
          <DialogHeader>
            <DialogTitle>
              <T>Import from t3fill</T>
            </DialogTitle>
            <DialogDescription>
              <T>Choose the logins to copy into T3 Code. Your t3fill logins stay where they are.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <ul className="divide-y divide-border">
              {entries.map((entry, index) => {
                const row = rows[index]!;
                const fixed =
                  entry.alreadySaved ||
                  row.outcome?.status === "imported" ||
                  row.outcome?.status === "skipped";
                const disabled = busy || !allowed || fixed;
                const checkboxId = `${id}-select-${index}`;
                const websiteId = `${id}-website-${index}`;
                const statusId = `${id}-status-${index}`;
                const hasOrigin = normalizePreviewLoginOrigin(row.website) !== null;
                const invalid = row.website !== "" && !hasOrigin;
                return (
                  <li
                    key={JSON.stringify([entry.name, entry.username])}
                    className="grid gap-2 py-3 sm:grid-cols-2 sm:gap-x-4"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <div className="pt-0.5">
                        <Checkbox
                          id={checkboxId}
                          checked={fixed || row.selected}
                          disabled={disabled || !hasOrigin}
                          aria-labelledby={`${checkboxId}-name ${checkboxId}-username`}
                          aria-describedby={
                            entry.alreadySaved || row.outcome ? statusId : undefined
                          }
                          onCheckedChange={(checked) =>
                            updateRow(index, (current) => ({ ...current, selected: checked }))
                          }
                        />
                      </div>
                      <div className="min-w-0">
                        <Label id={`${checkboxId}-name`} htmlFor={checkboxId}>
                          <span className="min-w-0 wrap-anywhere">{entry.name}</span>
                        </Label>
                        <div
                          id={`${checkboxId}-username`}
                          className="wrap-anywhere text-muted-foreground text-xs"
                        >
                          {entry.username}
                        </div>
                      </div>
                    </div>
                    <div className="min-w-0 space-y-1.5">
                      <Label htmlFor={websiteId}>
                        <T>Website</T>
                      </Label>
                      <Input
                        id={websiteId}
                        inputMode="url"
                        spellCheck={false}
                        autoCapitalize="none"
                        placeholder="https://app.example.com"
                        disabled={disabled}
                        value={row.website}
                        aria-invalid={invalid}
                        aria-describedby={invalid || row.outcome ? statusId : undefined}
                        onChange={(event) => {
                          const website = event.currentTarget.value;
                          updateRow(index, (current) => ({
                            website,
                            selected:
                              current.selected && normalizePreviewLoginOrigin(website) !== null,
                          }));
                        }}
                      />
                      {invalid || entry.alreadySaved || row.outcome ? (
                        <p
                          id={statusId}
                          role="status"
                          className={
                            invalid || row.outcome?.status === "failed"
                              ? "text-destructive text-xs"
                              : "text-muted-foreground text-xs"
                          }
                        >
                          {invalid ? (
                            <T>Enter a full address like https://app.example.com</T>
                          ) : row.outcome ? (
                            <ImportOutcome outcome={row.outcome} />
                          ) : (
                            <T>Already saved</T>
                          )}
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
            {failed ? (
              <p role="alert" className="text-destructive text-sm">
                <T>Could not import the logins. Try again.</T>
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {hasResults ? gt({ context: "button, closes the dialog" })`Close` : gt`Cancel`}
            </Button>
            <Button type="submit" disabled={!allowed || busy || count === 0}>
              {busy ? <Spinner /> : null}
              {gt`${plural(
                { count },
                {
                  one: part`Import ${{ count }} login`,
                  other: part`Import ${{ count }} logins`,
                },
              )}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
