"use client";

/**
 * ADR-0026 D6 — Sentinela, "Correio do Atlas": the windows open now (accounts, scope,
 * opened, ends, what was read so far) with "Fechar", the request waiting for the owner, and the latest
 * mail calls (`mail_grant_uses`): allowed or refused, by Atlas or by another key, the account, what
 * kind of call and how many messages. Never a subject, a sender or a word of a message: the table
 * holds none. A call from a key that is not Atlas's is in terracotta (the sentinel's critical rule
 * `mail.non_atlas_key` reads the same refusals).
 *
 * `data === null`: the read failed, and the panel says so rather than showing "nothing open".
 */
import { tr } from "@/i18n/sentinel";
import Link from "next/link";
import { useState, useTransition } from "react";

import type { closeMailWindow, MailSentinela } from "@/actions/mail-access";
import { BUTTON_DANGER } from "@/components/ui";
import { formatDateTimeShort } from "@/lib/format/datetime";
import {
  accountsLine,
  clock,
  MAIL_ACTION_WORDS,
  MAIL_BODIES_PER_WINDOW,
  MAIL_REFUSAL_WORDS,
  SCOPE_WORDS,
} from "@/lib/mail/atlas-access";
import { safeAction } from "@/lib/safe-action";

import { PANEL, PANEL_TITLE } from "./format";

export interface MailAccessPanelProps {
  readonly data: MailSentinela | null;
  readonly now: Date;
  readonly close: typeof closeMailWindow;
  readonly onChanged: () => void;
}

export function MailAccessPanel({ data, now, close, onChanged }: MailAccessPanelProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function closeWindow(id: string): void {
    setBusy(id);
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => close(id));
      setBusy(null);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      onChanged();
    });
  }

  return (
    <section className={PANEL} aria-labelledby="sentinela-mail" data-testid="mail-access-panel">
      <h2 id="sentinela-mail" className={PANEL_TITLE}>
        {tr("Atlas mail")}
      </h2>
      {data === null ? (
        <p className="text-text-muted mt-3 text-sm" data-testid="mail-access-unavailable">
          {tr("Could not read the mail windows.")}
        </p>
      ) : (
        <div className="mt-3 space-y-4">
          {data.state.pending ? (
            <p className="text-terracotta text-sm" data-testid="mail-access-pending">
              {tr("Pending request: {accounts}, {value} (expires at {pendingUntil}).", {
                accounts: accountsLine(data.state.pending.accounts),
                value: SCOPE_WORDS[data.state.pending.scope],
                pendingUntil: clock(data.state.pending.pendingUntil),
              })}{" "}
              <Link className="underline" href={`/approvals/mail/${data.state.pending.id}`}>
                {tr("Decide")}
              </Link>
            </p>
          ) : null}

          <div>
            <h3 className="text-text-muted mb-1.5 text-xs font-medium tracking-wide uppercase">
              {tr("Open windows")}
            </h3>
            {data.state.windows.length === 0 ? (
              <p className="text-text-muted text-sm" data-testid="mail-windows-none">
                {tr("No open window: Atlas cannot read mail now.")}
              </p>
            ) : (
              <ul className="space-y-2">
                {data.state.windows.map((w) => (
                  <li
                    key={w.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
                    data-testid="mail-window-row"
                  >
                    <span className="text-text">{accountsLine(w.accounts)}</span>
                    <span className={w.scope === "content" ? "text-terracotta" : "text-text-muted"}>
                      {SCOPE_WORDS[w.scope]}
                    </span>
                    <span className="text-text-muted">
                      {w.openedBy === "owner"
                        ? tr("opened by you at {value}, ends at {value2}", {
                            value: w.openedAt ? clock(w.openedAt) : "?",
                            value2: w.expiresAt ? clock(w.expiresAt) : "?",
                          })
                        : tr("requested by Atlas at {value}, ends at {value2}", {
                            value: w.openedAt ? clock(w.openedAt) : "?",
                            value2: w.expiresAt ? clock(w.expiresAt) : "?",
                          })}
                    </span>
                    <span className="text-text-muted">
                      {tr(
                        "{headersListed} headers · {bodiesRead}/{MAIL_BODIES_PER_WINDOW} bodies · {draftsSaved} drafts",
                        {
                          headersListed: w.headersListed,
                          bodiesRead: w.bodiesRead,
                          MAIL_BODIES_PER_WINDOW,
                          draftsSaved: w.draftsSaved,
                        },
                      )}
                    </span>
                    <button
                      type="button"
                      className={BUTTON_DANGER}
                      disabled={busy !== null}
                      aria-busy={busy === w.id}
                      onClick={() => closeWindow(w.id)}
                    >
                      {busy === w.id ? tr("Closing…") : tr("Close")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="text-text-muted mb-1.5 text-xs font-medium tracking-wide uppercase">
              {tr("Recent mail requests")}
            </h3>
            {data.uses.length === 0 ? (
              <p className="text-text-muted text-sm">{tr("No mail requests recorded.")}</p>
            ) : (
              <ul className="space-y-1">
                {data.uses.map((u) => (
                  <li
                    key={u.id}
                    className={`flex flex-wrap items-baseline gap-x-2 text-xs ${
                      u.fromAtlas ? "text-text-muted" : "text-terracotta"
                    }`}
                    data-testid="mail-use-row"
                    data-outcome={u.outcome}
                  >
                    <time dateTime={u.at}>{formatDateTimeShort(u.at, now)}</time>
                    <span className={u.fromAtlas ? "text-text" : "font-medium"}>
                      {u.fromAtlas ? "Atlas" : tr("another key")}
                    </span>
                    <span>{u.accountLabel ?? "—"}</span>
                    <span>
                      {MAIL_ACTION_WORDS[u.action]}
                      {u.messages > 0 ? ` · ${u.messages}` : ""}
                    </span>
                    {u.outcome === "allowed" ? (
                      <span className="text-teal">{tr("allowed")}</span>
                    ) : (
                      <span className={u.fromAtlas ? undefined : "font-medium"}>
                        {tr("refused: {value}", {
                          value: u.reason ? (MAIL_REFUSAL_WORDS[u.reason] ?? u.reason) : "?",
                        })}
                        {u.repeats > 0
                          ? tr(" (+{repeats} identical in the same minute)", { repeats: u.repeats })
                          : ""}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error ? (
            <p role="alert" className="text-terracotta text-sm">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
