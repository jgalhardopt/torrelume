"use client";

/**
 * ADR-0028 D4 — "Agendados": the messages waiting in the outbox, being sent, or held
 * (more than 24 h late, or refused by the server). Per message: "Enviar agora", "Editar" (it moves
 * to Rascunhos and opens in the composer, to be scheduled again) and "Cancelar" (its stored copy
 * is deleted). Four states, as every list (ADR-0022 D9).
 */
import { tr } from "@/i18n/mail";
import { useCallback, useEffect, useState } from "react";

import {
  cancelScheduled,
  editScheduled,
  listScheduled,
  sendScheduledNow,
  type ScheduledMessage,
} from "@/actions/mail-outbox";
import { BUTTON, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { momentPhrase } from "@/lib/mail/when";
import { safeAction } from "@/lib/safe-action";

import { formatBytes } from "./draft";

export interface ScheduledListProps {
  readonly labels: Readonly<Record<string, string>>;
  /** Bumped by the panel ("Atualizar", a new message scheduled) to read the list again. */
  readonly reloadKey: number;
  /** "Editar" moved the message to Drafts: open it there. `uid` null = the server could not say. */
  readonly onEdited: (ref: { accountId: string; mailbox: string; uid: number | null }) => void;
}

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; messages: readonly ScheduledMessage[]; warning: string | null };

function recipients(m: ScheduledMessage): string {
  const all = [...m.to, ...m.cc, ...m.bcc];
  if (all.length === 0) return "—";
  return all.length > 3
    ? tr("{value} and {value2} more", { value: all.slice(0, 3).join(", "), value2: all.length - 3 })
    : all.join(", ");
}

export function ScheduledList({ labels, reloadKey, onEdited }: ScheduledListProps) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  /** Reads the list; the state changes only when the answer is in. */
  const fetchList = useCallback(
    () =>
      safeAction(() => listScheduled()).then((r) =>
        setState(
          r.ok
            ? { status: "ready", messages: r.messages, warning: r.warning }
            : { status: "error", message: r.error.message },
        ),
      ),
    [],
  );

  const load = () => {
    setState({ status: "loading" });
    void fetchList();
  };

  useEffect(() => {
    void fetchList();
  }, [fetchList, reloadKey]);

  const act = async (
    id: string,
    run: () => Promise<{ ok: true; note?: string } | { ok: false; error: { message: string } }>,
    done: string,
  ) => {
    setBusy(id);
    setNote(null);
    const r = await run();
    setBusy(null);
    setNote(r.ok ? { tone: "ok", text: r.note ?? done } : { tone: "error", text: r.error.message });
    load();
  };

  return (
    <div data-testid="scheduled-list">
      {note ? (
        <p
          role={note.tone === "error" ? "alert" : "status"}
          className={`border-border border-b px-3 py-2 text-sm ${
            note.tone === "error" ? "text-terracotta" : "text-teal"
          }`}
        >
          {note.text}
        </p>
      ) : null}
      {state.status === "ready" && state.warning ? (
        <p
          role="status"
          className="text-terracotta border-border border-b px-3 py-2 text-sm"
          data-testid="scheduled-warning"
        >
          {state.warning}
        </p>
      ) : null}
      {state.status === "loading" ? (
        <Skeleton
          variant="table-rows"
          rows={3}
          columns={1}
          label={tr("Loading scheduled messages")}
        />
      ) : state.status === "error" ? (
        <ErrorState
          title={tr("Could not read the scheduled messages.")}
          description={state.message}
          action={
            <button type="button" className={BUTTON} onClick={load}>
              {tr("Try again")}
            </button>
          }
        />
      ) : state.messages.length === 0 ? (
        <EmptyState
          title={tr("Nothing scheduled")}
          description={tr('Use "Schedule send" when writing a message to send it later.')}
        />
      ) : (
        <ul className="divide-border divide-y" aria-label={tr("Scheduled messages")}>
          {state.messages.map((m) => {
            const going = m.status === "sending" || busy === m.id;
            return (
              <li key={m.id} className="flex flex-col gap-1 px-3 py-3">
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="text-text font-mono tabular-nums">{momentPhrase(m.sendAt)}</span>
                  <span className="text-text-muted">{labels[m.accountId] ?? tr("Account")}</span>
                  {m.status === "failed" ? (
                    <span className="text-terracotta font-medium">{tr("Not sent")}</span>
                  ) : m.status === "sending" ? (
                    <span className="text-terracotta">{tr("Sending…")}</span>
                  ) : null}
                </div>
                <p className="text-text truncate text-sm font-medium">
                  {m.subject.trim() === "" ? tr("(no subject)") : m.subject}
                </p>
                <p className="text-text-muted truncate text-xs">
                  {tr("To {m} · {sizeBytes}", {
                    m: recipients(m),
                    sizeBytes: formatBytes(m.sizeBytes),
                  })}
                </p>
                {m.status === "failed" && m.reason ? (
                  <p className="text-terracotta text-xs">{m.reason}</p>
                ) : null}
                <div className="mt-1 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={going}
                    onClick={() =>
                      void act(
                        m.id,
                        () => safeAction(() => sendScheduledNow(m.id)),
                        tr("Message sent."),
                      )
                    }
                  >
                    {tr("Send now")}
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={going}
                    onClick={async () => {
                      setBusy(m.id);
                      setNote(null);
                      const r = await safeAction(() => editScheduled(m.id));
                      setBusy(null);
                      if (!r.ok) {
                        setNote({ tone: "error", text: r.error.message });
                        load();
                        return;
                      }
                      onEdited(r.ref);
                    }}
                  >
                    {tr("Edit")}
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={going}
                    onClick={() => {
                      if (!window.confirm(tr("Cancel this message? The saved copy is deleted.")))
                        return;
                      void act(
                        m.id,
                        () => safeAction(() => cancelScheduled(m.id)),
                        tr("Send canceled."),
                      );
                    }}
                  >
                    {tr("Cancel")}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
