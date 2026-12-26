"use client";

/**
 * ADR-0026 D1, D2.4 — Correio › Contas, "O Atlas e o correio". Per account:
 *
 *   - "Permitir ao Atlas" / "Retirar ao Atlas": whether Atlas may ever be given a window on it
 *     (`mail_agent_accounts`; none by default). Taking it back stops an open window covering it at
 *     Atlas's next call.
 *   - "Deixar o Atlas ler…": a window the owner opens (só cabeçalhos or conteúdo, 15 min to 2 h),
 *     then the owner tells Atlas to go ahead.
 *   - the open windows on it, each with "Fechar".
 *
 * Every change needs a fresh email code (the server action says so if not). Reads after mount,
 * four states like every list (ADR-0022 D9). `actions` is injectable for the tests.
 */
import { tr } from "@/i18n/mail";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import {
  closeMailWindow,
  getAtlasMailState,
  openMailWindow,
  setAtlasAccountAccess,
} from "@/actions/mail-access";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  ErrorState,
  FIELD,
  Skeleton,
} from "@/components/ui";
import {
  clock,
  MAIL_BODIES_PER_WINDOW,
  MAIL_WINDOW_CHOICES,
  MAIL_WINDOW_DEFAULT_MINUTES,
  minutesLabel,
  SCOPE_WORDS,
  type AtlasMailState,
  type MailGrantScope,
} from "@/lib/mail/atlas-access";
import { safeAction } from "@/lib/safe-action";

export interface AtlasAccessActions {
  readonly load: typeof getAtlasMailState;
  readonly setAccess: typeof setAtlasAccountAccess;
  readonly open: typeof openMailWindow;
  readonly close: typeof closeMailWindow;
}

const DEFAULT_ACTIONS: AtlasAccessActions = {
  load: getAtlasMailState,
  setAccess: setAtlasAccountAccess,
  open: openMailWindow,
  close: closeMailWindow,
};

export interface AtlasAccessPanelProps {
  /** Bumped when the accounts change (added, removed), to read again. */
  readonly reloadKey?: number;
  readonly actions?: AtlasAccessActions;
}

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; state: AtlasMailState };

type Result = { ok: true } | { ok: false; error: { message: string } };

function OpenForm({
  disabled,
  onOpen,
}: {
  disabled: boolean;
  onOpen: (scope: MailGrantScope, minutes: number) => void;
}) {
  const [scope, setScope] = useState<MailGrantScope>("headers");
  const [minutes, setMinutes] = useState<number>(MAIL_WINDOW_DEFAULT_MINUTES);
  return (
    <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,8rem)_auto] sm:justify-start">
      <select
        aria-label={tr("What Atlas can read")}
        className={FIELD}
        value={scope}
        onChange={(event) => setScope(event.target.value as MailGrantScope)}
      >
        <option value="headers">{tr("Headers only")}</option>
        <option value="content">{tr("Message content")}</option>
      </select>
      <select
        aria-label={tr("For how long")}
        className={FIELD}
        value={minutes}
        onChange={(event) => setMinutes(Number(event.target.value))}
      >
        {MAIL_WINDOW_CHOICES.map((m) => (
          <option key={m} value={m}>
            {minutesLabel(m)}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={BUTTON_PRIMARY}
        disabled={disabled}
        onClick={() => onOpen(scope, minutes)}
      >
        {tr("Let Atlas read")}
      </button>
    </div>
  );
}

export function AtlasAccessPanel({
  reloadKey = 0,
  actions = DEFAULT_ACTIONS,
}: AtlasAccessPanelProps) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [now, setNow] = useState<Date>(() => new Date());

  const fetchState = useCallback(
    () =>
      safeAction(() => actions.load()).then((r) => {
        setNow(new Date());
        setState(
          r.ok
            ? { status: "ready", state: r.state }
            : { status: "error", message: r.error.message },
        );
      }),
    [actions],
  );

  useEffect(() => {
    void fetchState();
  }, [fetchState, reloadKey]);

  const act = async (key: string, run: () => Promise<Result>, done: string) => {
    setBusy(key);
    setNote(null);
    const r = await safeAction(run);
    setBusy(null);
    setNote(r.ok ? { tone: "ok", text: done } : { tone: "error", text: r.error.message });
    await fetchState();
  };

  if (state.status === "loading") {
    return (
      <section aria-label={tr("Atlas and mail")} className="flex flex-col gap-2">
        <h2 className="text-text text-base font-semibold">{tr("Atlas and mail")}</h2>
        <Skeleton className="h-16" />
      </section>
    );
  }
  if (state.status === "error") {
    return (
      <section aria-label={tr("Atlas and mail")} className="flex flex-col gap-2">
        <h2 className="text-text text-base font-semibold">{tr("Atlas and mail")}</h2>
        <ErrorState
          framed
          title={tr("Could not read Atlas's access.")}
          description={state.message}
          action={
            <button type="button" className={BUTTON} onClick={() => void fetchState()}>
              {tr("Try again")}
            </button>
          }
        />
      </section>
    );
  }

  const { accounts, windows, pending, hasMailKey } = state.state;
  return (
    <section
      aria-label={tr("Atlas and mail")}
      className="flex flex-col gap-3"
      data-testid="atlas-access-panel"
    >
      <div>
        <h2 className="text-text text-base font-semibold">{tr("Atlas and mail")}</h2>
        <p className="text-text-muted text-sm">
          {tr(
            "Atlas only reads an account you allow, and only while a window is open: opened by you here, or when you accept its request in Approvals. Nothing is marked as read.",
          )}
        </p>
      </div>

      {hasMailKey ? null : (
        <p className="text-terracotta text-sm" data-testid="atlas-no-key">
          {tr("Atlas has no active mail key: it cannot read anything, even with a window.")}
        </p>
      )}

      {pending ? (
        <p className="text-terracotta text-sm" data-testid="atlas-pending">
          {tr("Atlas is waiting for an answer (until {pendingUntil}).", {
            pendingUntil: clock(pending.pendingUntil),
          })}{" "}
          <Link className="underline" href={`/approvals/mail/${pending.id}`}>
            {tr("Decide")}
          </Link>
        </p>
      ) : null}

      <ul className="divide-border border-border rounded-panel flex flex-col divide-y border">
        {accounts.map((a) => {
          const open = windows.filter((w) => w.accounts.some((x) => x.id === a.id));
          return (
            <li key={a.id} className="flex flex-col gap-2 px-3 py-2.5" data-testid="atlas-account">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="text-text truncate text-sm font-medium">{a.label}</span>
                  <span className="text-text-muted text-xs">
                    {a.allowed ? tr("Atlas can ask to read") : tr("Closed to Atlas")}
                  </span>
                </div>
                <button
                  type="button"
                  className={a.allowed ? BUTTON : BUTTON_PRIMARY}
                  disabled={busy !== null}
                  onClick={() =>
                    void act(
                      `access:${a.id}`,
                      () => actions.setAccess({ accountId: a.id, allowed: !a.allowed }),
                      a.allowed
                        ? tr("{label}: Atlas can no longer read.", { label: a.label })
                        : tr("{label}: Atlas can ask to read.", { label: a.label }),
                    )
                  }
                >
                  {a.allowed ? tr("Revoke from Atlas") : tr("Allow Atlas")}
                </button>
              </div>

              {open.map((w) => (
                <div
                  key={w.id}
                  className="flex flex-wrap items-center gap-2 text-sm"
                  data-testid="atlas-window"
                >
                  <span className={w.scope === "content" ? "text-terracotta" : "text-text"}>
                    {tr("Window open until {value}: {value2}", {
                      value: clock(w.expiresAt ?? now.toISOString()),
                      value2: SCOPE_WORDS[w.scope],
                    })}
                  </span>
                  <span className="text-text-muted text-xs">
                    {tr("Headers: {headersListed} · texts: {bodiesRead}/{MAIL_BODIES_PER_WINDOW}", {
                      headersListed: w.headersListed,
                      bodiesRead: w.bodiesRead,
                      MAIL_BODIES_PER_WINDOW,
                    })}
                  </span>
                  <button
                    type="button"
                    className={BUTTON_DANGER}
                    disabled={busy !== null}
                    onClick={() =>
                      void act(`close:${w.id}`, () => actions.close(w.id), tr("Window closed."))
                    }
                  >
                    {tr("Close")}
                  </button>
                </div>
              ))}

              {a.allowed && hasMailKey ? (
                <OpenForm
                  disabled={busy !== null}
                  onOpen={(scope, minutes) =>
                    void act(
                      `open:${a.id}`,
                      () => actions.open({ accountId: a.id, scope, minutes }),
                      tr("{label}: Atlas can read ({value}) for {minutes}. Tell it to go ahead.", {
                        label: a.label,
                        value: SCOPE_WORDS[scope],
                        minutes: minutesLabel(minutes),
                      }),
                    )
                  }
                />
              ) : null}
            </li>
          );
        })}
      </ul>

      {note ? (
        <p
          role={note.tone === "error" ? "alert" : "status"}
          className={`text-sm ${note.tone === "error" ? "text-terracotta" : "text-teal"}`}
        >
          {note.text}
        </p>
      ) : null}
    </section>
  );
}
