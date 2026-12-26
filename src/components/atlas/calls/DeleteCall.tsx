"use client";

/**
 * ADR-0029 A1 (4): the owner deletes a call, after an explicit confirmation. The server
 * action (`deleteAtlasCall`) gates the admin, refuses an open call (RLS deletes only ended ones)
 * and leaves the `voice` ledger row: the dialog says so. On success the page goes back to the
 * list. A refusal stays in the dialog, in words.
 */
import { tr } from "@/i18n/atlas";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { deleteAtlasCall } from "@/actions/atlas-calls";
import { SentinelDialog } from "@/components/sentinel/SentinelDialog";
import { BUTTON, BUTTON_DANGER } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";

export interface DeleteCallProps {
  readonly callId: string;
  /** Null while the call is open: it cannot be deleted. */
  readonly endedAt: string | null;
  /** Injectable for the tests; the page passes nothing. */
  readonly remove?: typeof deleteAtlasCall;
}

export function DeleteCall({ callId, endedAt, remove = deleteAtlasCall }: DeleteCallProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = (): void => {
    if (busy) return;
    setOpen(false);
    setError(null);
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const result = await safeAction(() => remove(callId));
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setOpen(false);
    router.replace("/atlas/chamadas");
    router.refresh();
  };

  const isOpen = endedAt === null;

  return (
    <>
      <button
        type="button"
        className={BUTTON}
        disabled={isOpen}
        title={isOpen ? tr("An open call cannot be deleted.") : undefined}
        onClick={() => setOpen(true)}
        data-testid="call-delete-open"
      >
        {tr("Delete call")}
      </button>
      {open ? (
        <SentinelDialog
          label={tr("Delete call")}
          onClose={close}
          testId="call-delete-dialog"
          busy={busy}
        >
          <div className="space-y-3">
            <h2 className="text-text text-base font-semibold">{tr("Delete this call?")}</h2>
            <p className="text-text-muted text-sm leading-relaxed">
              {tr(
                "This call's transcript, summary, confirmations and requests to Atlas are deleted and cannot be recovered. What was done in the call stays done, and the cost stays in the spend log.",
              )}
            </p>
            {error === null ? null : (
              <p role="alert" className="text-terracotta text-sm" data-testid="call-delete-error">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" data-autofocus className={BUTTON} onClick={close}>
                {tr("Cancel")}
              </button>
              <button
                type="button"
                className={BUTTON_DANGER}
                disabled={busy}
                onClick={() => void confirm()}
                data-testid="call-delete-confirm"
              >
                {busy ? tr("Deleting…") : tr("Delete call")}
              </button>
            </div>
          </div>
        </SentinelDialog>
      ) : null}
    </>
  );
}
