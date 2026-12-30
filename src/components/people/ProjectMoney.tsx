"use client";

/**
 * A project's money (ADR-0032 D5): the agreed value, the income and the costs with their totals, and the notes
 * and reports filed under Money. Only the owner sees it, and whoever was given Money on this project. It says
 * what it cannot do: an amount typed elsewhere is read elsewhere.
 */
import { locale } from "@/i18n/config";
import { tr } from "@/i18n/people";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";

import {
  deleteMoneyLine,
  getProjectMoney,
  saveMoneyLine,
  saveProjectMoney,
  type MoneyLine,
  type MoneySummary,
} from "@/actions/money";
import { NotesPanel } from "@/components/notes/NotesPanel";
import { useAccess } from "@/components/people/viewer-context";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  ErrorState,
  FIELD,
  FIELD_LABEL,
  SectionLabel,
  Skeleton,
} from "@/components/ui";
import { dayMonthYear } from "@/lib/calendar/view";
import { formatAmount } from "@/lib/money/totals";
import {
  MONEY_KINDS,
  MONEY_STATUSES,
  parseAmount,
  sumOf,
  type MoneyKind,
  type MoneyStatus,
} from "@/lib/money/totals";
import { onFiled } from "@/lib/money/filed";
import { safeAction } from "@/lib/safe-action";

const KIND_LABEL: Readonly<Record<MoneyKind, string>> = {
  income: tr("Income"),
  cost: tr("Cost"),
};
const STATUS_LABEL: Readonly<Record<MoneyStatus, string>> = {
  planned: tr("planned"),
  invoiced: tr("invoiced"),
  paid: tr("paid"),
};
const NO_SUMMARY: MoneySummary = { currency: "EUR", agreed_value: null, note_md: "" };

const decimalMark = (): "," | "." => (locale() === "en" ? "." : ",");
/** An amount as the field shows it: the language's decimal mark, no grouping. */
const inField = (amount: number | null): string =>
  amount === null ? "" : String(amount).replace(".", decimalMark());

type Loaded = {
  readonly summary: MoneySummary | null;
  readonly lines: readonly MoneyLine[];
  readonly notes: number;
  readonly reports: number;
};
type Outcome = { ok: true } | { ok: false; error: { message: string } };

export function ProjectMoney({
  projectId,
  reports,
}: {
  readonly projectId: string;
  /** The list of the reports filed under Money, drawn when there are some. */
  readonly reports?: ReactNode;
}) {
  const mayWrite = useAccess(projectId).money === "write";
  const [money, setMoney] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What is open: the value, a new line, or the line with this id. */
  const [open, setOpen] = useState<"summary" | "new" | string | null>(null);
  /** The notes load, and listen, only where there are some or one is being written. */
  const [writing, setWriting] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    const result = await safeAction(() => getProjectMoney(projectId));
    if (result.ok) {
      const { summary, lines, notes, reports } = result;
      setMoney({ summary, lines, notes, reports });
      setFailed(null);
    } else setFailed(result.error.message);
  }, [projectId]);
  useEffect(() => {
    void (async () => {
      await reload();
    })();
    return onFiled(() => void reload());
  }, [reload]);

  async function run(action: () => Promise<Outcome>): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await safeAction(action);
    if (result.ok) {
      setOpen(null);
      await reload();
    } else setError(result.error.message);
    setBusy(false);
  }

  const summary = money?.summary ?? NO_SUMMARY;
  const show = (amount: number): string => formatAmount(amount, summary.currency);
  const empty = money !== null && money.summary === null && money.lines.length === 0;

  return (
    <section data-testid="project-money" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3">{tr("Money")}</SectionLabel>
        {mayWrite && money !== null && open === null ? (
          <span className="flex gap-1">
            <button type="button" className={BUTTON_QUIET} onClick={() => setOpen("summary")}>
              {tr("Value")}
            </button>
            <button type="button" className={BUTTON_QUIET} onClick={() => setOpen("new")}>
              {tr("Add a line")}
            </button>
            {money.notes > 0 || writing ? null : (
              <button type="button" className={BUTTON_QUIET} onClick={() => setWriting(true)}>
                {tr("Add a note")}
              </button>
            )}
          </span>
        ) : null}
      </div>

      {failed !== null ? (
        <ErrorState
          title={tr("Could not read the money.")}
          description={failed}
          action={
            <button type="button" className={BUTTON} onClick={() => void reload()}>
              {tr("Try again")}
            </button>
          }
        />
      ) : money === null ? (
        <Skeleton lines={2} label={tr("Loading the money")} />
      ) : empty && open === null && !writing && money.notes + money.reports === 0 ? (
        <p className="text-text-muted text-sm">
          {tr(
            "Nothing written down. Only people who were given Money on this project see this part.",
          )}
        </p>
      ) : null}

      {money !== null && !empty ? (
        <Totals summary={summary} lines={money.lines} show={show} />
      ) : null}

      {open === "summary" ? (
        <SummaryForm
          summary={summary}
          busy={busy}
          onCancel={() => setOpen(null)}
          onSave={(next) => void run(() => saveProjectMoney(projectId, next))}
        />
      ) : null}
      {open === "new" ? (
        <LineForm
          busy={busy}
          onCancel={() => setOpen(null)}
          onSave={(line) => void run(() => saveMoneyLine(projectId, null, line))}
        />
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      )}

      {money === null || money.lines.length === 0 ? null : (
        <ul className="divide-border/70 divide-y" data-testid="money-lines">
          {money.lines.map((line) =>
            open === line.id ? (
              <li key={line.id} className="py-2">
                <LineForm
                  line={line}
                  busy={busy}
                  onCancel={() => setOpen(null)}
                  onSave={(next) => void run(() => saveMoneyLine(projectId, line.id, next))}
                  onDelete={() => void run(() => deleteMoneyLine(line.id))}
                />
              </li>
            ) : (
              <li key={line.id} className="flex items-start gap-3 py-2">
                <div className="min-w-0 flex-1">
                  {line.document_url === null ? (
                    <p className="text-text text-sm wrap-anywhere">{line.label}</p>
                  ) : (
                    <a
                      href={line.document_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-teal text-sm wrap-anywhere hover:underline"
                    >
                      {line.label}
                    </a>
                  )}
                  <p className="text-text-muted text-xs">
                    {KIND_LABEL[line.kind as MoneyKind]}, {STATUS_LABEL[line.status as MoneyStatus]}
                    {dateOf(line)}
                  </p>
                </div>
                <span className="text-text shrink-0 text-sm tabular-nums">
                  {line.kind === "cost" ? show(-line.amount) : show(line.amount)}
                </span>
                {mayWrite ? (
                  <button
                    type="button"
                    className={cx(BUTTON_QUIET, "control-sm")}
                    aria-label={tr("Change {name}", { name: line.label })}
                    onClick={() => {
                      setError(null);
                      setOpen(line.id);
                    }}
                  >
                    {tr("Change")}
                  </button>
                ) : null}
              </li>
            ),
          )}
        </ul>
      )}

      {(money?.reports ?? 0) > 0 ? reports : null}
      {(money?.notes ?? 0) > 0 || writing ? (
        <NotesPanel projectId={projectId} money composing={writing} />
      ) : null}
    </section>
  );
}

/** The one date that matters now: when it was paid, else when it is due, else when it was issued. */
function dateOf(line: MoneyLine): string {
  if (line.paid_on !== null) return tr(" on {date}", { date: dayMonthYear(line.paid_on) });
  if (line.status !== "paid" && line.due_on !== null) {
    return tr(", due {date}", { date: dayMonthYear(line.due_on) });
  }
  return line.issued_on === null
    ? ""
    : tr(", issued {date}", { date: dayMonthYear(line.issued_on) });
}

function Totals({
  summary,
  lines,
  show,
}: {
  readonly summary: MoneySummary;
  readonly lines: readonly MoneyLine[];
  readonly show: (amount: number) => string;
}) {
  const income = sumOf(lines, "income");
  const cost = sumOf(lines, "cost");
  return (
    <div className="space-y-2">
      {summary.agreed_value === null ? null : (
        <p className="text-text text-sm">
          {tr("Agreed value")}:{" "}
          <span className="font-semibold tabular-nums">{show(summary.agreed_value)}</span>
        </p>
      )}
      {summary.note_md === "" ? null : (
        <p className="text-text-muted text-sm wrap-anywhere whitespace-pre-line">
          {summary.note_md}
        </p>
      )}
      {lines.length === 0 ? null : (
        <div className="overflow-x-auto">
          {/* A state per row: three columns of figures fit a phone, five did not. */}
          <table className="w-full text-right text-sm tabular-nums" data-testid="money-totals">
            <thead className="text-text-muted text-xs">
              <tr>
                <th scope="col" className="sr-only">
                  {tr("State")}
                </th>
                {[KIND_LABEL.income, KIND_LABEL.cost, tr("Difference")].map((column) => (
                  <th key={column} scope="col" className="py-1 pl-2 font-normal">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="text-text">
              {([...MONEY_STATUSES, "total"] as const).map((row) => (
                <tr
                  key={row}
                  className={row === "total" ? "border-border border-t font-semibold" : undefined}
                >
                  <th scope="row" className="text-text-muted py-1 text-left font-normal">
                    {row === "total" ? tr("total") : STATUS_LABEL[row]}
                  </th>
                  {[income[row], cost[row], income[row] - cost[row]].map((amount, column) => (
                    <td key={column} className="py-1 pl-2 whitespace-nowrap">
                      {show(amount)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SummaryForm({
  summary,
  busy,
  onSave,
  onCancel,
}: {
  readonly summary: MoneySummary;
  readonly busy: boolean;
  readonly onSave: (next: MoneySummary) => void;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState(inField(summary.agreed_value));
  const [currency, setCurrency] = useState(summary.currency);
  const [note, setNote] = useState(summary.note_md);
  const amount = value.trim() === "" ? null : parseAmount(value, decimalMark());
  const wrong = value.trim() !== "" && (amount === null || amount < 0);
  return (
    <form
      aria-label={tr("Value of the project")}
      className="border-teal/50 space-y-3 border-l-2 pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!wrong) onSave({ agreed_value: amount, currency, note_md: note.trim() });
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
        <div>
          <label className={FIELD_LABEL} htmlFor={`${id}-value`}>
            {tr("Agreed value")}
          </label>
          <input
            id={`${id}-value`}
            className={FIELD}
            inputMode="decimal"
            autoComplete="off"
            value={value}
            aria-invalid={wrong || undefined}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        <div>
          <label className={FIELD_LABEL} htmlFor={`${id}-currency`}>
            {tr("Currency")}
          </label>
          <input
            id={`${id}-currency`}
            className={FIELD}
            value={currency}
            maxLength={3}
            autoComplete="off"
            onChange={(event) => setCurrency(event.target.value.toUpperCase())}
          />
        </div>
      </div>
      {wrong ? (
        <p className="text-terracotta text-sm">{tr("Write an amount, like 1200.")}</p>
      ) : null}
      <div>
        <label className={FIELD_LABEL} htmlFor={`${id}-note`}>
          {tr("Note")}
        </label>
        <textarea
          id={`${id}-note`}
          className={cx(FIELD, "min-h-16 resize-y")}
          value={note}
          maxLength={8000}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
      <FormButtons
        busy={busy}
        disabled={wrong || !/^[A-Z]{3}$/.test(currency)}
        onCancel={onCancel}
      />
    </form>
  );
}

function LineForm({
  line,
  busy,
  onSave,
  onCancel,
  onDelete,
}: {
  readonly line?: MoneyLine;
  readonly busy: boolean;
  readonly onSave: (
    next: Omit<MoneyLine, "id" | "kind" | "status"> & {
      kind: MoneyKind;
      status: MoneyStatus;
    },
  ) => void;
  readonly onCancel: () => void;
  readonly onDelete?: () => void;
}) {
  const id = useId();
  const [kind, setKind] = useState<MoneyKind>((line?.kind as MoneyKind | undefined) ?? "income");
  const [status, setStatus] = useState<MoneyStatus>(
    (line?.status as MoneyStatus | undefined) ?? "planned",
  );
  const [label, setLabel] = useState(line?.label ?? "");
  const [value, setValue] = useState(inField(line?.amount ?? null));
  const [issued, setIssued] = useState(line?.issued_on ?? "");
  const [due, setDue] = useState(line?.due_on ?? "");
  const [paid, setPaid] = useState(line?.paid_on ?? "");
  const [url, setUrl] = useState(line?.document_url ?? "");
  const [confirming, setConfirming] = useState(false);
  const amount = parseAmount(value, decimalMark());
  const wrong = value.trim() !== "" && (amount === null || amount === 0);

  const dates = [
    ["issued", tr("Issued on"), issued, setIssued],
    ["due", tr("Due on"), due, setDue],
    ...(status === "paid" ? ([["paid", tr("Paid on"), paid, setPaid]] as const) : []),
  ] as const;

  return (
    <form
      aria-label={line === undefined ? tr("New line") : tr("Change {name}", { name: line.label })}
      className="border-teal/50 space-y-3 border-l-2 pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (amount === null || amount === 0) return;
        onSave({
          kind,
          status,
          label: label.trim(),
          amount,
          issued_on: issued || null,
          due_on: due || null,
          paid_on: status === "paid" ? paid || null : null,
          document_url: url.trim() || null,
        });
      }}
    >
      <div>
        <label className={FIELD_LABEL} htmlFor={`${id}-label`}>
          {tr("What for")}
        </label>
        <input
          id={`${id}-label`}
          className={FIELD}
          value={label}
          maxLength={200}
          autoComplete="off"
          onChange={(event) => setLabel(event.target.value)}
        />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div>
          <label className={FIELD_LABEL} htmlFor={`${id}-kind`}>
            {tr("Kind")}
          </label>
          <select
            id={`${id}-kind`}
            className={FIELD}
            value={kind}
            onChange={(event) => setKind(event.target.value as MoneyKind)}
          >
            {MONEY_KINDS.map((option) => (
              <option key={option} value={option}>
                {KIND_LABEL[option]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={FIELD_LABEL} htmlFor={`${id}-status`}>
            {tr("State")}
          </label>
          <select
            id={`${id}-status`}
            className={FIELD}
            value={status}
            onChange={(event) => setStatus(event.target.value as MoneyStatus)}
          >
            {MONEY_STATUSES.map((option) => (
              <option key={option} value={option}>
                {STATUS_LABEL[option]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={FIELD_LABEL} htmlFor={`${id}-amount`}>
            {tr("Amount")}
          </label>
          <input
            id={`${id}-amount`}
            className={FIELD}
            inputMode="decimal"
            autoComplete="off"
            value={value}
            aria-invalid={wrong || undefined}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        {dates.map(([name, text, date, setDate]) => (
          <div key={name}>
            <label className={FIELD_LABEL} htmlFor={`${id}-${name}`}>
              {text}
            </label>
            <input
              id={`${id}-${name}`}
              className={FIELD}
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </div>
        ))}
      </div>
      {wrong ? (
        <p className="text-terracotta text-sm">
          {tr("Write an amount that is not zero. With a minus it is a credit note or a refund.")}
        </p>
      ) : null}
      <div>
        <label className={FIELD_LABEL} htmlFor={`${id}-url`}>
          {tr("Link to the document (optional)")}
        </label>
        <input
          id={`${id}-url`}
          className={FIELD}
          type="url"
          placeholder="https://"
          value={url}
          maxLength={2048}
          onChange={(event) => setUrl(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <FormButtons
          busy={busy}
          disabled={label.trim() === "" || amount === null || amount === 0}
          onCancel={onCancel}
        />
        {onDelete === undefined ? null : (
          <button
            type="button"
            className={cx(confirming ? BUTTON_DANGER : BUTTON_QUIET, "ml-auto")}
            disabled={busy}
            onClick={() => (confirming ? onDelete() : setConfirming(true))}
          >
            {confirming ? tr("Delete the line") : tr("Delete")}
          </button>
        )}
      </div>
    </form>
  );
}

function FormButtons({
  busy,
  disabled,
  onCancel,
}: {
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onCancel: () => void;
}) {
  return (
    <div className="flex gap-2">
      <button type="submit" className={BUTTON_PRIMARY} disabled={busy || disabled}>
        {busy ? tr("Saving…") : tr("Save")}
      </button>
      <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
        {tr("Cancel")}
      </button>
    </div>
  );
}
