"use client";

/**
 * The mail accounts: list, "Adicionar conta", edit, remove (two steps; removing an
 * account deletes its stored password, never any mail on the server).
 */
import { tr } from "@/i18n/mail";
import { useState, useTransition } from "react";

import { deleteMailAccount } from "@/actions/mail";
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, EmptyState } from "@/components/ui";
import type { MailAccount } from "@/lib/mail/types";
import { safeAction } from "@/lib/safe-action";

import { AccountForm } from "./AccountForm";
import { AtlasAccessPanel } from "./AtlasAccessPanel";

export interface AccountsPanelProps {
  readonly accounts: readonly MailAccount[];
  readonly onChange: (accounts: MailAccount[]) => void;
  /** Open on the "Adicionar conta" form (the empty inbox's call to action). */
  readonly startAdding?: boolean;
}

export function AccountsPanel({ accounts, onChange, startAdding = false }: AccountsPanelProps) {
  const [editing, setEditing] = useState<string | "new" | null>(startAdding ? "new" : null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const saved = (account: MailAccount) => {
    const exists = accounts.some((a) => a.id === account.id);
    onChange(
      exists ? accounts.map((a) => (a.id === account.id ? account : a)) : [...accounts, account],
    );
    setEditing(null);
  };

  const remove = (id: string) =>
    startTransition(async () => {
      const result = await safeAction(() => deleteMailAccount(id));
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setError(null);
      setConfirming(null);
      onChange(accounts.filter((a) => a.id !== id));
    });

  if (editing === "new") {
    return (
      <section aria-label={tr("Add account")} className="flex flex-col gap-4">
        <h2 className="text-text text-base font-semibold">{tr("Add account")}</h2>
        <AccountForm onSaved={saved} onCancel={() => setEditing(null)} />
      </section>
    );
  }
  const current = accounts.find((a) => a.id === editing);
  if (current) {
    return (
      <section
        aria-label={tr("Edit {label}", { label: current.label })}
        className="flex flex-col gap-4"
      >
        <h2 className="text-text text-base font-semibold">
          {tr("Edit {label}", { label: current.label })}
        </h2>
        <AccountForm account={current} onSaved={saved} onCancel={() => setEditing(null)} />
      </section>
    );
  }

  return (
    <section aria-label={tr("Mail accounts")} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-text text-base font-semibold">{tr("Accounts")}</h2>
        <button type="button" className={BUTTON_PRIMARY} onClick={() => setEditing("new")}>
          {tr("Add account")}
        </button>
      </div>
      {accounts.length === 0 ? (
        <EmptyState
          framed
          title={tr("No mail accounts yet")}
          description={tr(
            "Add a mailbox over IMAP and SMTP (Gmail, iCloud and Fastmail use an app password) to read and send from here.",
          )}
        />
      ) : (
        <ul className="divide-border border-border rounded-panel flex flex-col divide-y border">
          {accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-text truncate text-sm font-medium">{a.label}</span>
                <span className="text-text-muted truncate text-xs">{a.email}</span>
              </div>
              <span
                className={a.hasPassword ? "text-text-muted text-xs" : "text-terracotta text-xs"}
              >
                {a.hasPassword ? tr("Password saved") : tr("No password")}
              </span>
              <button type="button" className={BUTTON} onClick={() => setEditing(a.id)}>
                {tr("Edit")}
              </button>
              {confirming === a.id ? (
                <>
                  <button
                    type="button"
                    className={BUTTON_DANGER}
                    disabled={pending}
                    onClick={() => remove(a.id)}
                  >
                    {tr("Confirm removal")}
                  </button>
                  <button type="button" className={BUTTON} onClick={() => setConfirming(null)}>
                    {tr("Cancel")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={BUTTON}
                  aria-label={tr("Remove {label}", { label: a.label })}
                  onClick={() => setConfirming(a.id)}
                >
                  {tr("Remove")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      ) : null}
      {/* ADR-0026 D1, D2.4 — which accounts Atlas may read, and windows the owner opens. */}
      {accounts.length > 0 ? <AtlasAccessPanel reloadKey={accounts.length} /> : null}
    </section>
  );
}
