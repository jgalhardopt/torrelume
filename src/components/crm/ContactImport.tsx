"use client";

/**
 * ADR-0027 A4 — "Importar" on `/contactos`: a Google Contacts CSV export or a vCard
 * file (an iPhone's "Exportar vCard" of many contacts too).
 *
 * The file is read and parsed here, in the browser (`parseContactsFile`); only the rows the owner
 * ticks leave it, in batches. Before anything is written the preview says, against what torrelume has
 * now (`getImportSnapshot` + `planImport`): who is new, who is already there (by email, phone or
 * name) and what would be added to them (missing fields only), which rows cannot be imported
 * (an address that belongs to someone else, D2), and which organisations would be created. The
 * server plans each batch again before it writes (`applyContactImport`), so importing the same
 * file twice creates nobody the second time.
 */
import { tr } from "@/i18n/crm";
import { useId, useMemo, useState } from "react";

import {
  applyContactImport,
  getImportSnapshot,
  type ApplyImportResult,
  type ImportSnapshotResult,
} from "@/actions/contacts-import";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  FIELD_LABEL,
  SectionLabel,
} from "@/components/ui";
import {
  batchRows,
  IMPORT_FILE_MAX_BYTES,
  IMPORT_ROWS_MAX,
  parseContactsFile,
  planImport,
  snapshotCutoff,
  type ImportSnapshot,
  type ParseResult,
  type PlanItem,
} from "@/lib/crm/import";
import { SKIP_LABEL, type SkipReason } from "@/lib/crm/import-apply";

type Parsed = Extract<ParseResult, { ok: true }>;

export interface ImportTotals {
  created: number;
  updated: number;
  skipped: Record<SkipReason | "unselected", number>;
  emailsNotSaved: number;
}

const FORMAT_LABEL = { "google-csv": tr("Google Contacts (CSV)"), vcard: "vCard" } as const;

const MATCH_LABEL = { email: tr("by email"), phone: tr("by phone"), name: tr("by name") } as const;

/** "12 criados, 3 atualizados, 5 ignorados (3 sem nada a acrescentar, 2 não selecionados)". */
export function importResultLine(totals: ImportTotals): string {
  const reasons = (Object.entries(totals.skipped) as [SkipReason | "unselected", number][])
    .filter(([, n]) => n > 0)
    .map(
      ([reason, n]) => `${n} ${reason === "unselected" ? tr("not selected") : SKIP_LABEL[reason]}`,
    );
  const ignored = Object.values(totals.skipped).reduce((a, b) => a + b, 0);
  const line = tr("{created} created, {updated} updated, {ignored} ignored{value}", {
    created: totals.created,
    updated: totals.updated,
    ignored,
    value: reasons.length > 0 ? ` (${reasons.join(", ")})` : "",
  });
  return totals.emailsNotSaved > 0
    ? tr(
        "{line}. Emails not saved because they already belonged to someone else: {emailsNotSaved}.",
        {
          line,
          emailsNotSaved: totals.emailsNotSaved,
        },
      )
    : `${line}.`;
}

/**
 * What a row brings: for a match, "+ 1 email · + 1 phone · job title · organization Fennimoor"; for a new
 * person (whose first address is shown beside it) the extras only, "2 emails · organization X (new)".
 */
function addLine(item: PlanItem): string {
  const parts: string[] = [];
  const { add } = item;
  const creating = item.action === "create";
  const plus = creating ? "" : "+ ";
  const emails = add.emails.length;
  const phones = add.phones.length;
  // A new person's one address is already shown beside the name.
  if (emails > (creating ? 1 : 0))
    parts.push(plus + (emails === 1 ? tr("1 email") : tr("{n} emails", { n: emails })));
  if (phones > (creating ? 1 : 0))
    parts.push(plus + (phones === 1 ? tr("1 phone") : tr("{n} phones", { n: phones })));
  if (add.job_title !== null) parts.push(creating ? add.job_title : tr("job title"));
  if (add.organization !== null) {
    parts.push(
      add.organization.kind === "new"
        ? tr("organization {name} (new)", { name: add.organization.name })
        : tr("organization {name}", { name: add.organization.name }),
    );
  }
  if (add.notes !== null) parts.push(tr("notes"));
  if (add.tags.length > 0)
    parts.push(add.tags.length === 1 ? tr("1 tag") : tr("{n} tags", { n: add.tags.length }));
  return parts.join(" · ");
}

export interface ContactImportProps {
  readonly onClose: () => void;
  /** After a finished import: read the list again. */
  readonly onImported: () => void;
  /** Calling code of the file's numbers without one (`DEFAULT_PHONE_COUNTRY`, from the page). */
  readonly phoneCountry?: string;
  /** Seams for tests and the gallery. */
  readonly loadSnapshot?: () => Promise<ImportSnapshotResult>;
  readonly applyBatch?: typeof applyContactImport;
}

export function ContactImport({
  onClose,
  onImported,
  phoneCountry,
  loadSnapshot = getImportSnapshot,
  applyBatch = applyContactImport,
}: ContactImportProps) {
  const id = useId();
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [snapshot, setSnapshot] = useState<ImportSnapshot | null>(null);
  const [keepTags, setKeepTags] = useState(true);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const plan = useMemo(
    () =>
      parsed && snapshot ? planImport(parsed.rows, snapshot, { keepTags, phoneCountry }) : null,
    [parsed, snapshot, keepTags, phoneCountry],
  );
  const groups = useMemo(() => {
    const by = {
      create: [] as PlanItem[],
      merge: [] as PlanItem[],
      unchanged: [] as PlanItem[],
      conflict: [] as PlanItem[],
    };
    for (const item of plan?.items ?? []) by[item.action].push(item);
    return by;
  }, [plan]);

  const reset = () => {
    setParsed(null);
    setSnapshot(null);
    setSelected(new Set());
    setProgress(null);
    setResult(null);
  };

  const readFile = async (file: File | undefined) => {
    setError(null);
    reset();
    if (!file) return;
    if (file.size > IMPORT_FILE_MAX_BYTES) {
      setError(tr("The file is larger than 2 MB. Export without photos, or in parts (by tag)."));
      return;
    }
    setBusy(true);
    try {
      const text = await file.text();
      const result = parseContactsFile(text, phoneCountry);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      if (result.rows.length === 0) {
        setError(tr("The file has no contacts with a name, email or phone."));
        return;
      }
      const read = await loadSnapshot();
      if (!read.ok) {
        setError(read.error.message);
        return;
      }
      const first = planImport(result.rows, read.snapshot, { keepTags: true, phoneCountry });
      setParsed(result);
      setSnapshot(read.snapshot);
      // New people and people with something to add start ticked; the rest cannot be ticked.
      setSelected(
        new Set(
          first.items
            .filter((item) => item.action === "create" || item.action === "merge")
            .map((item) => item.key),
        ),
      );
    } catch {
      setError(tr("Could not read the file."));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (key: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toggleAll = (items: readonly PlanItem[], on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const item of items) {
        if (on) next.add(item.key);
        else next.delete(item.key);
      }
      return next;
    });

  const importable = [...groups.create, ...groups.merge];
  const chosen = importable.filter((item) => selected.has(item.key));

  const run = async () => {
    if (!parsed || !snapshot || chosen.length === 0) return;
    const knownUntil = snapshotCutoff(snapshot);
    setBusy(true);
    setError(null);
    const keys = new Set(chosen.map((item) => item.key));
    // The rows as read (never the plan: the server plans again); the preview's notes stay here.
    const rows = parsed.rows
      .filter((row) => keys.has(row.key))
      .map(({ issues: _issues, ...row }) => ({
        ...row,
        emails: [...row.emails],
        phones: [...row.phones],
        tags: [...row.tags],
      }));
    const batches = batchRows(rows);
    const totals: ImportTotals = {
      created: 0,
      updated: 0,
      skipped: {
        unchanged: groups.unchanged.length,
        conflict: groups.conflict.length,
        failed: 0,
        unselected: importable.length - chosen.length,
      },
      emailsNotSaved: 0,
    };
    setProgress({ done: 0, total: rows.length });
    let sent = 0;
    try {
      for (const batch of batches) {
        const answer: ApplyImportResult = await applyBatch({
          rows: batch,
          keep_tags: keepTags,
          // Phone and name matches: only people the preview saw, never one an earlier batch made.
          known_until: knownUntil,
        });
        if (!answer.ok) {
          setError(
            tr(
              "{message} Stopped partway: {totals} You can import the same file again; those already added are not created again.",
              { message: answer.error.message, totals: importResultLine(totals) },
            ),
          );
          onImported();
          return;
        }
        totals.created += answer.created;
        totals.updated += answer.updated;
        totals.skipped.unchanged += answer.skipped.unchanged;
        totals.skipped.conflict += answer.skipped.conflict;
        totals.skipped.failed += answer.skipped.failed;
        totals.emailsNotSaved += answer.emailsNotSaved;
        sent += batch.length;
        setProgress({ done: sent, total: rows.length });
      }
      setResult(importResultLine(totals));
      setParsed(null);
      setSnapshot(null);
      onImported();
    } catch {
      setError(
        tr(
          "Connection failed. {totals} You can import the same file again; those already added are not created again.",
          { totals: importResultLine(totals) },
        ),
      );
      onImported();
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <section
      data-testid="contact-import"
      aria-labelledby={`${id}-title`}
      className="space-y-4 rounded-control border border-border p-3"
    >
      <SectionLabel id={`${id}-title`}>{tr("Import contacts")}</SectionLabel>

      {result === null ? null : (
        <p role="status" className="text-teal text-sm" data-testid="import-result">
          {result}
        </p>
      )}

      {parsed === null ? (
        <div className="space-y-2">
          <label className="block space-y-1">
            <span className={FIELD_LABEL}>{tr("File")}</span>
            <input
              type="file"
              accept=".csv,.vcf,.vcard,text/csv,text/vcard,text/x-vcard"
              className="text-sm"
              disabled={busy}
              onChange={(e) => void readFile(e.target.files?.[0])}
            />
          </label>
          <p className="text-text-muted text-xs">
            {tr(
              "Google Contacts: Export › Google CSV. iPhone or Mac: select the contacts › Export vCard. Up to 2 MB and {IMPORT_ROWS_MAX} contacts. The file is read in this browser; nothing is saved until you confirm.",
              { IMPORT_ROWS_MAX },
            )}
          </p>
          {busy ? <p className="text-text-muted text-sm">{tr("Reading…")}</p> : null}
        </div>
      ) : (
        <Preview
          parsed={parsed}
          groups={groups}
          newOrganizations={plan?.newOrganizations ?? []}
          selected={selected}
          keepTags={keepTags}
          busy={busy}
          onKeepTags={setKeepTags}
          onToggle={toggle}
          onToggleAll={toggleAll}
        />
      )}

      {progress === null ? null : (
        <p role="status" className="text-text-muted text-sm">
          {tr("Importing… {done} of {total}", { done: progress.done, total: progress.total })}
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {parsed === null ? null : (
          <button
            type="button"
            className={BUTTON_PRIMARY}
            disabled={busy || chosen.length === 0}
            onClick={() => void run()}
          >
            {chosen.length === 0
              ? tr("Nothing selected")
              : tr("Import {count}", { count: chosen.length })}
          </button>
        )}
        {parsed === null ? null : (
          <button type="button" className={BUTTON} disabled={busy} onClick={reset}>
            {tr("Another file")}
          </button>
        )}
        <button type="button" className={BUTTON_QUIET} disabled={busy} onClick={onClose}>
          {tr("Close")}
        </button>
      </div>
    </section>
  );
}

interface PreviewProps {
  readonly parsed: Parsed;
  readonly groups: Readonly<Record<PlanItem["action"], readonly PlanItem[]>>;
  readonly newOrganizations: readonly string[];
  readonly selected: ReadonlySet<string>;
  readonly keepTags: boolean;
  readonly busy: boolean;
  readonly onKeepTags: (keep: boolean) => void;
  readonly onToggle: (key: string) => void;
  readonly onToggleAll: (items: readonly PlanItem[], on: boolean) => void;
}

function Preview({
  parsed,
  groups,
  newOrganizations,
  selected,
  keepTags,
  busy,
  onKeepTags,
  onToggle,
  onToggleAll,
}: PreviewProps) {
  const notes = [
    parsed.duplicates > 0
      ? tr("duplicates merged: {duplicates}", { duplicates: parsed.duplicates })
      : null,
    parsed.empty > 0
      ? tr("{empty} with no name, email or phone (ignored)", { empty: parsed.empty })
      : null,
    parsed.overLimit > 0
      ? tr("{overLimit} over the limit of {IMPORT_ROWS_MAX} (not read)", {
          overLimit: parsed.overLimit,
          IMPORT_ROWS_MAX,
        })
      : null,
  ].filter(Boolean);
  const hasTags = parsed.rows.some((row) => row.tags.length > 0);

  return (
    <div className="space-y-4" data-testid="import-preview">
      <p className="text-text text-sm">
        {FORMAT_LABEL[parsed.format]} {tr("· contacts: {count}", { count: parsed.rows.length })}
        {notes.length > 0 ? <span className="text-text-muted"> · {notes.join(" · ")}</span> : null}
      </p>
      {parsed.overLimit > 0 ? (
        <p className="text-terracotta text-sm">
          {tr(
            "The file has more than {IMPORT_ROWS_MAX} contacts: only the first {IMPORT_ROWS_MAX2} are imported. Import the rest from another file.",
            { IMPORT_ROWS_MAX, IMPORT_ROWS_MAX2: IMPORT_ROWS_MAX },
          )}
        </p>
      ) : null}

      {hasTags ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={keepTags}
            disabled={busy}
            onChange={(e) => onKeepTags(e.target.checked)}
          />
          {tr("Save the file's tags (Labels / categories) as tags")}
        </label>
      ) : null}

      <Group
        title={tr("New people")}
        testId="import-create"
        items={groups.create}
        selected={selected}
        busy={busy}
        onToggle={onToggle}
        onToggleAll={onToggleAll}
        line={(item) =>
          [item.row.emails[0] ?? item.row.phones[0], addLine(item)].filter(Boolean).join(" · ")
        }
      />
      <Group
        title={tr("Already exist: add what is missing")}
        testId="import-merge"
        items={groups.merge}
        selected={selected}
        busy={busy}
        onToggle={onToggle}
        onToggleAll={onToggleAll}
        line={(item) =>
          `${item.match ? `${item.match.name}, ${MATCH_LABEL[item.match.by]}` : ""} · ${addLine(item)}`
        }
      />

      {groups.conflict.length > 0 ? (
        <section className="space-y-1" data-testid="import-conflict">
          <h3 className="text-terracotta text-sm font-medium">
            {tr("Cannot be imported ({count})", { count: groups.conflict.length })}
          </h3>
          <p className="text-text-muted text-xs">
            {tr(
              "The emails in these rows already belong to different people. An email has only one owner: nothing is moved from one person to another.",
            )}
          </p>
          <ul className="divide-border divide-y text-sm">
            {groups.conflict.map((item) => (
              <li key={item.key} className="py-1">
                <span className="text-text">{item.row.name}</span>
                <span className="text-text-muted">
                  {" "}
                  ·{" "}
                  {item.conflicts
                    .map((c) =>
                      tr("{email} belongs to {owner}", { email: c.email, owner: c.owner }),
                    )
                    .join("; ")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {groups.unchanged.length > 0 ? (
        <details className="text-sm" data-testid="import-unchanged">
          <summary className="text-text-muted cursor-pointer">
            {tr("Already exist, nothing to add ({count})", { count: groups.unchanged.length })}
          </summary>
          <ul className="text-text-muted mt-1 space-y-0.5">
            {groups.unchanged.map((item) => (
              <li key={item.key}>
                {item.row.name}
                {item.match ? ` → ${item.match.name}, ${MATCH_LABEL[item.match.by]}` : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {newOrganizations.length > 0 ? (
        <p className="text-sm" data-testid="import-orgs">
          <span className="text-text-muted">
            {tr("New organizations ({count}):", { count: newOrganizations.length })}{" "}
          </span>
          {newOrganizations.join(", ")}
        </p>
      ) : null}
    </div>
  );
}

interface GroupProps {
  readonly title: string;
  readonly testId: string;
  readonly items: readonly PlanItem[];
  readonly selected: ReadonlySet<string>;
  readonly busy: boolean;
  readonly onToggle: (key: string) => void;
  readonly onToggleAll: (items: readonly PlanItem[], on: boolean) => void;
  readonly line: (item: PlanItem) => string;
}

function Group({ title, testId, items, selected, busy, onToggle, onToggleAll, line }: GroupProps) {
  if (items.length === 0) return null;
  const ticked = items.filter((item) => selected.has(item.key)).length;
  return (
    <section className="space-y-1" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-text text-sm font-medium">
          {title} {tr("({ticked} of {count})", { ticked, count: items.length })}
        </h3>
        <button
          type="button"
          className={cx(BUTTON_QUIET, "control-sm")}
          disabled={busy}
          onClick={() => onToggleAll(items, ticked < items.length)}
        >
          {ticked < items.length ? tr("Select all") : tr("Clear all")}
        </button>
      </div>
      <ul className="divide-border border-border max-h-96 divide-y overflow-y-auto border-y">
        {items.map((item) => (
          <li key={item.key} className="py-1.5">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={selected.has(item.key)}
                disabled={busy}
                onChange={() => onToggle(item.key)}
              />
              <span className="min-w-0">
                <span className="text-text">{item.row.name}</span>
                <span className="text-text-muted block truncate text-xs">{line(item)}</span>
                {item.row.issues.length > 0 ? (
                  <span className="text-text-muted block text-xs">
                    {item.row.issues.join(" · ")}
                  </span>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
