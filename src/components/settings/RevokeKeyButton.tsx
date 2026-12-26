"use client";

/**
 * Revoking an API key is not undoable (a revoked key never authenticates again), so the
 * "Revogar" button opens the app's dialog (`SentinelDialog`: portal, Esc, focus trap, bottom sheet
 * on a phone) and only its confirming button calls the action. Not `confirm()`.
 */
import { tr } from "@/i18n/pages";
import { useEffect, useRef, useState, useTransition } from "react";

import { revokeApiKey } from "@/actions/settings";
import { SentinelDialog } from "@/components/sentinel/SentinelDialog";
import { BUTTON, BUTTON_DANGER, FOCUS_RING } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";

export function RevokeKeyButton({
  id,
  name,
  returnFocusTo,
}: {
  readonly id: string;
  /** The key's name, so the dialog says which one. */
  readonly name: string;
  /**
   * The id of an element that outlives this button (the key's row): once the key is
   * revoked the row re-renders without a "Revogar" button, and focus, which the dialog handed
   * back to that button, would otherwise fall to `<body>`.
   */
  readonly returnFocusTo?: string;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const revoked = useRef(false);

  // When the revoked key's row drops this button, hand focus to the row, if it was on the button
  // (or already lost to the body), never stealing it from somewhere the admin moved on to.
  useEffect(() => {
    const button = buttonRef.current;
    return () => {
      if (!revoked.current || returnFocusTo === undefined) return;
      const active = document.activeElement;
      if (active !== null && active !== document.body && active !== button) return;
      document.getElementById(returnFocusTo)?.focus();
    };
  }, [returnFocusTo]);

  const close = (): void => {
    if (pending) return;
    setOpen(false);
    setError(null);
  };

  const confirm = (): void => {
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => revokeApiKey(id));
      if (result.ok) {
        revoked.current = true;
        setOpen(false);
        return;
      }
      setError(result.error.message);
    });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-label={tr("Revoke key {name}", { name })}
        className={`control rounded-control border-terracotta/40 text-terracotta hover:bg-terracotta/10 inline-flex items-center border px-3 text-sm transition-colors ${FOCUS_RING}`}
      >
        {tr("Revoke")}
      </button>
      {open ? (
        <SentinelDialog
          label={tr("Revoke key")}
          onClose={close}
          testId="revoke-key-dialog"
          busy={pending}
        >
          <div className="space-y-3">
            <h2 className="text-text text-base font-semibold">
              {tr('Revoke "{name}"?', { name })}
            </h2>
            <p className="text-text-muted text-sm leading-relaxed">
              {tr(
                "The key stops authenticating on the next request and cannot be reactivated. Whoever uses it (Make, n8n, Hermes…) loses access until they get a new key.",
              )}
            </p>
            {error === null ? null : (
              <p role="alert" className="text-terracotta text-sm">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" data-autofocus className={BUTTON} onClick={close}>
                {tr("Cancel")}
              </button>
              <button type="button" className={BUTTON_DANGER} disabled={pending} onClick={confirm}>
                {pending ? tr("Revoking…") : tr("Revoke key")}
              </button>
            </div>
          </div>
        </SentinelDialog>
      ) : null}
    </>
  );
}
