"use client";

/**
 * ADR-0026 D3 — Settings → Mail → "Scheduled digest".
 *
 * The owner picks the accounts, the times (instance zone) and the days; torrelume reads the new mail's headers at
 * those times and leaves the digest in Atlas's briefing. There is no "content" option: a digest is
 * always sender, subject, date and account . Only accounts the owner opened to Atlas
 * are offered, because the run refuses any other. The last runs show status and a count, never a
 * subject.
 */
import { locale } from "@/i18n/config";
import { tr } from "@/i18n/pages";
import { useId, useState } from "react";

import { saveMailDigestSettings } from "@/actions/mail-digest";
import { BUTTON_PRIMARY, cx, FIELD, FIELD_LABEL } from "@/components/ui";
import { formatDateTimeCompact, formatDateTimeShort, zoneLabel } from "@/lib/format";
import { DIGEST_WEEKDAYS, type MailDigestSettings } from "@/lib/mail/digest-settings";
import { safeAction } from "@/lib/safe-action";

import type { DigestAccountOption, DigestRunRow } from "@/app/(app)/(admin)/settings/data";

export interface MailDigestPanelProps {
  readonly settings: MailDigestSettings;
  readonly accounts: readonly DigestAccountOption[];
  readonly runs: readonly DigestRunRow[];
}

const RUN_STATUS: Readonly<Record<string, string>> = {
  running: tr("running"),
  ok: tr("done"),
  partial: tr("incomplete"),
  failed: tr("failed"),
  refused: tr("refused"),
};

const RUN_REASON: Readonly<Record<string, string>> = {
  no_mail_key: tr("Atlas has no active mail key (or Stop everything)"),
  account_not_allowed: tr("an account is no longer open to Atlas"),
  invalid_accounts: tr("no accounts"),
  read_failed: tr("an account did not respond"),
  window_closed: tr("the window was closed midway (Close or Stop everything)"),
  run_failed: tr("error while reading"),
  interrupted: tr("interrupted"),
  invalid_digest: tr("digest refused"),
};

/** "16/09, 10:30" in Portuguese; English keeps the month a word ("16 Sep, 10:30"). */
const formatSlot = (iso: string): string =>
  locale() === "en"
    ? formatDateTimeShort(iso)
    : formatDateTimeCompact(iso).replace(/^(\d{2}\/\d{2})\/\d{2}/, "$1");

/**
 * "08:15, 18:00" → ["08:15", "18:00"]. Times may also be separated by spaces; folders only by
 * commas or semicolons, because a folder name can hold a space (`[Gmail]/All Mail`). The action
 * validates both.
 */
const splitList = (value: string, separators: RegExp): string[] =>
  value
    .split(separators)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
const TIME_SEPARATORS = /[,;\s]+/;
const FOLDER_SEPARATORS = /[,;]+/;

export function MailDigestPanel({ settings, accounts, runs }: MailDigestPanelProps) {
  const id = useId();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [accountIds, setAccountIds] = useState<readonly string[]>(settings.account_ids);
  const [times, setTimes] = useState(settings.times.join(", "));
  const [weekdays, setWeekdays] = useState<readonly number[]>(settings.weekdays);
  const [folders, setFolders] = useState(settings.folders.join(", "));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const toggle = <T,>(list: readonly T[], value: T): T[] =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  async function save() {
    setBusy(true);
    setMessage(null);
    const result = await safeAction(() =>
      saveMailDigestSettings({
        enabled,
        // An account the owner has since closed to Atlas is dropped, not sent back.
        account_ids: accountIds.filter((a) => accounts.some((o) => o.id === a)),
        times: splitList(times, TIME_SEPARATORS),
        weekdays: [...weekdays],
        folders: splitList(folders, FOLDER_SEPARATORS),
      }),
    );
    setBusy(false);
    setMessage(
      result.ok ? { ok: true, text: tr("Saved.") } : { ok: false, text: result.error.message },
    );
  }

  return (
    <section className="panel rounded-panel p-4 sm:p-6" data-testid="mail-digest-panel">
      <h2 className="text-text text-base font-semibold">{tr("Mail · Scheduled digest")}</h2>
      <p className="text-text-muted mt-1 text-sm leading-relaxed">
        {tr(
          "At the times you choose, {app} reads the headers of new mail and leaves a digest in the Atlas briefing: sender, subject, date and account.",
        )}{" "}
        <strong className="text-text font-medium">{tr("Headers only, never the content.")}</strong>
      </p>

      {accounts.length === 0 ? (
        <p className="text-text-muted mt-4 text-sm" data-testid="mail-digest-no-accounts">
          {tr(
            "No account is open to Atlas. Open one in Mail (Accounts) to be able to choose it here.",
          )}
        </p>
      ) : null}

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            className="accent-teal size-4"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          <span className="text-text">{tr("On")}</span>
        </label>

        <fieldset className="sm:col-span-2">
          <legend className={FIELD_LABEL}>{tr("Accounts")}</legend>
          <div className="mt-1 flex flex-col gap-1">
            {accounts.map((account) => (
              <label key={account.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-teal size-4"
                  checked={accountIds.includes(account.id)}
                  onChange={() => setAccountIds((list) => toggle(list, account.id))}
                />
                <span className="text-text">{account.label}</span>
                <span className="text-text-muted">{account.email}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor={`${id}-times`} className={FIELD_LABEL}>
            {tr("Times ({zone})", { zone: zoneLabel() })}
          </label>
          <input
            id={`${id}-times`}
            className={FIELD}
            value={times}
            onChange={(event) => setTimes(event.target.value)}
            placeholder="08:15, 18:00"
          />
        </div>

        <div>
          <label htmlFor={`${id}-folders`} className={FIELD_LABEL}>
            {tr("Folders")}
          </label>
          <input
            id={`${id}-folders`}
            className={FIELD}
            value={folders}
            onChange={(event) => setFolders(event.target.value)}
            placeholder="INBOX"
          />
        </div>

        <fieldset className="sm:col-span-2">
          <legend className={FIELD_LABEL}>{tr("Days")}</legend>
          <div className="mt-1 flex flex-wrap gap-3">
            {DIGEST_WEEKDAYS.map(({ day, label }) => (
              <label key={day} className="flex items-center gap-1 text-sm">
                <input
                  type="checkbox"
                  className="accent-teal size-4"
                  checked={weekdays.includes(day)}
                  onChange={() => setWeekdays((list) => toggle(list, day))}
                />
                <span className="text-text">{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" className={BUTTON_PRIMARY} onClick={save} disabled={busy}>
          {busy ? tr("Saving…") : tr("Save")}
        </button>
        {message ? (
          <p role="status" className={cx("text-sm", message.ok ? "text-teal" : "text-terracotta")}>
            {message.text}
          </p>
        ) : null}
      </div>

      <div className="border-border mt-6 border-t pt-4">
        <h3 className="text-text text-sm font-medium">{tr("Latest digests")}</h3>
        {runs.length === 0 ? (
          <p className="text-text-muted mt-1 text-sm">{tr("None yet.")}</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1 text-sm" data-testid="mail-digest-runs">
            {runs.map((run) => {
              const bad = run.status === "failed" || run.status === "refused";
              const reason = run.reason ? (RUN_REASON[run.reason] ?? run.reason) : null;
              return (
                <li key={run.slot_at} className="flex flex-wrap gap-x-2">
                  <span className="text-text font-mono">{formatSlot(run.slot_at)}</span>
                  <span className={bad ? "text-terracotta" : "text-text"}>
                    {RUN_STATUS[run.status] ?? run.status}
                  </span>
                  {run.total !== null ? (
                    <span className="text-text-muted">
                      {run.total} {run.total === 1 ? tr("message") : tr("messages")}
                    </span>
                  ) : null}
                  {reason ? <span className="text-text-muted">· {reason}</span> : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
