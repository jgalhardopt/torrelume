"use client";

/**
 * ADR-0026 D2, D4, D10's wording — `/approvals/mail/<id>`: the owner reads what Atlas asked
 * for and decides. The screen says exactly what "Permitir" gives: the accounts, the scope in words
 * ("só cabeçalhos" or "conteúdo das mensagens") and the length, all from the stored request.
 * Atlas's reason is shown below them as quoted, untrusted text (it may have been written by a
 * prompt injection: it never decides anything).
 *
 * The owner may narrow the scope (content → headers) and pick any length up to 2 hours; the database
 * refuses a wider scope or a longer window whatever this screen sends. A request already decided,
 * lapsed or closed is shown read-only; an open window can be closed from here.
 *
 * `actions` is injectable for the tests and the gallery; the page passes nothing.
 */
import { tr } from "@/i18n/mail";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { closeMailWindow, decideMailRequest } from "@/actions/mail-access";
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, FIELD, FIELD_LABEL } from "@/components/ui";
import { markNavCountsStale } from "@/components/shell/useNavCounts";
import {
  clock,
  isAnswerable,
  isOpenAt,
  MAIL_BODIES_PER_WINDOW,
  MAIL_WINDOW_CHOICES,
  MAIL_WINDOW_MAX_MINUTES,
  minutesLabel,
  SCOPE_WORDS,
  statusWords,
  type MailGrantScope,
  type MailGrantView,
} from "@/lib/mail/atlas-access";
import { safeAction } from "@/lib/safe-action";

export interface MailDecisionActions {
  readonly decide: typeof decideMailRequest;
  readonly close: typeof closeMailWindow;
}

const DEFAULT_ACTIONS: MailDecisionActions = { decide: decideMailRequest, close: closeMailWindow };

export interface MailDecisionProps {
  readonly request: MailGrantView;
  /** The server's clock at render (ISO), so server and browser agree on "still answerable". */
  readonly now: string;
  readonly actions?: MailDecisionActions;
}

function lengthChoices(requested: number): number[] {
  const set = new Set<number>([...MAIL_WINDOW_CHOICES, requested]);
  return [...set].filter((m) => m >= 1 && m <= MAIL_WINDOW_MAX_MINUTES).sort((a, b) => a - b);
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
      <dt className="text-text-muted text-sm">{term}</dt>
      <dd className="text-text text-sm">{children}</dd>
    </div>
  );
}

export function MailDecision({ request, now, actions = DEFAULT_ACTIONS }: MailDecisionProps) {
  const router = useRouter();
  const nowDate = useMemo(() => new Date(now), [now]);
  const [scope, setScope] = useState<MailGrantScope>(request.scope);
  const [minutes, setMinutes] = useState<number>(request.minutes);
  const [busy, setBusy] = useState<"allow" | "refuse" | "close" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // After router.refresh() the page passes the request's new state: show that (an allowed request
  // becomes an open window with "Fechar janela") instead of the one-off confirmation.
  const [shown, setShown] = useState(request);
  if (shown !== request) {
    setShown(request);
    setDone(null);
  }
  const [, startTransition] = useTransition();

  const answerable = done === null && isAnswerable(request, nowDate);
  const open = done === null && isOpenAt(request, nowDate);
  const asker = request.openedBy === "atlas" ? "Atlas" : tr("You (Mail)");

  function decide(allow: boolean): void {
    setBusy(allow ? "allow" : "refuse");
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() =>
        actions.decide(
          allow
            ? { grantId: request.id, allow: true, minutes, scope }
            : { grantId: request.id, allow: false },
        ),
      );
      setBusy(null);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDone(
        result.status === "open"
          ? tr("Window open{value}: Atlas can now read ({value2}).", {
              value: result.expiresAt
                ? tr(" until {expiresAt}", { expiresAt: clock(result.expiresAt) })
                : "",
              value2: SCOPE_WORDS[scope],
            })
          : tr("Request refused. Atlas reads nothing."),
      );
      markNavCountsStale();
      router.refresh();
    });
  }

  function close(): void {
    setBusy("close");
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => actions.close(request.id));
      setBusy(null);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setDone(tr("Window closed. You will get what Atlas read on Telegram."));
      router.refresh();
    });
  }

  return (
    <div className="space-y-6" data-testid="mail-decision">
      <section className="panel rounded-panel space-y-4 p-4 sm:p-6">
        <dl className="space-y-3">
          <Row term={tr("Requested by")}>{asker}</Row>
          <Row term={tr("Accounts")}>
            <ul className="space-y-0.5">
              {request.accounts.map((a) => (
                <li key={a.id}>
                  {a.label ?? tr("account removed")}
                  {a.email ? <span className="text-text-muted"> · {a.email}</span> : null}
                </li>
              ))}
            </ul>
          </Row>
          <Row term={tr("What")}>
            <span
              className={request.scope === "content" ? "text-terracotta font-semibold" : undefined}
              data-testid="mail-decision-scope"
            >
              {SCOPE_WORDS[request.scope]}
            </span>
            {request.scope === "content" ? (
              <span className="text-text-muted block text-xs">
                {tr(
                  "Message text leaves {app} for Atlas's model (up to {MAIL_BODIES_PER_WINDOW} per window).",
                  { MAIL_BODIES_PER_WINDOW },
                )}
              </span>
            ) : (
              <span className="text-text-muted block text-xs">
                {tr("Sender, recipients, subject, date and flags. Never the text.")}
              </span>
            )}
          </Row>
          <Row term={tr("For")}>{minutesLabel(request.minutes)}</Row>
          <Row term={tr("Status")}>
            <span data-testid="mail-decision-status">{done ?? statusWords(request, nowDate)}</span>
            {request.status === "pending" && answerable ? (
              <span className="text-text-muted block text-xs">
                {tr("With no answer by {pendingUntil}, the request lapses.", {
                  pendingUntil: clock(request.pendingUntil),
                })}
              </span>
            ) : null}
          </Row>
          {request.openedAt !== null ? (
            <Row term={tr("Reads")}>
              {tr(
                "Headers: {headersListed} · texts: {bodiesRead}/{MAIL_BODIES_PER_WINDOW} · drafts: {draftsSaved}",
                {
                  headersListed: request.headersListed,
                  bodiesRead: request.bodiesRead,
                  MAIL_BODIES_PER_WINDOW,
                  draftsSaved: request.draftsSaved,
                },
              )}
            </Row>
          ) : null}
        </dl>

        {request.reason ? (
          <figure className="border-border rounded-control border p-3">
            <figcaption className="text-text-muted mb-1 text-xs">
              {request.openedBy === "atlas"
                ? tr("Atlas's reason (agent text, not verified):")
                : tr("Your note:")}
            </figcaption>
            <blockquote
              className="text-text text-sm whitespace-pre-wrap"
              data-testid="mail-decision-reason"
            >
              {request.reason}
            </blockquote>
          </figure>
        ) : null}
      </section>

      {answerable ? (
        <section className="panel rounded-panel space-y-4 p-4 sm:p-6" aria-label={tr("Decide")}>
          <div className="grid gap-4 sm:grid-cols-2">
            {request.scope === "content" ? (
              <label className="block">
                <span className={FIELD_LABEL}>{tr("Allow")}</span>
                <select
                  className={FIELD}
                  value={scope}
                  onChange={(event) => setScope(event.target.value as MailGrantScope)}
                  data-testid="mail-decision-scope-select"
                >
                  <option value="content">{tr("Message content")}</option>
                  <option value="headers">{tr("Headers only")}</option>
                </select>
              </label>
            ) : null}
            <label className="block">
              <span className={FIELD_LABEL}>{tr("For")}</span>
              <select
                className={FIELD}
                value={minutes}
                onChange={(event) => setMinutes(Number(event.target.value))}
                data-testid="mail-decision-minutes"
              >
                {lengthChoices(request.minutes).map((m) => (
                  <option key={m} value={m}>
                    {minutesLabel(m)}
                    {m === request.minutes ? tr(" (requested)") : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON_PRIMARY}
              disabled={busy !== null}
              aria-busy={busy === "allow"}
              onClick={() => decide(true)}
            >
              {busy === "allow"
                ? tr("Opening…")
                : scope === "content"
                  ? tr("Allow content for {minutes}", { minutes: minutesLabel(minutes) })
                  : tr("Allow headers for {minutes}", { minutes: minutesLabel(minutes) })}
            </button>
            <button
              type="button"
              className={BUTTON_DANGER}
              disabled={busy !== null}
              aria-busy={busy === "refuse"}
              onClick={() => decide(false)}
            >
              {busy === "refuse" ? tr("Refusing…") : tr("Refuse")}
            </button>
          </div>
        </section>
      ) : null}

      {open ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={BUTTON_DANGER}
            disabled={busy !== null}
            aria-busy={busy === "close"}
            onClick={close}
          >
            {busy === "close" ? tr("Closing…") : tr("Close window")}
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      ) : null}

      <Link className={BUTTON} href="/approvals">
        {tr("Back to Approvals")}
      </Link>
    </div>
  );
}
