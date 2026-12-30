"use client";

/** Whether Atlas may read money (ADR-0032 D5a), and where an amount goes when it does. */
import { tr } from "@/i18n/people";
import { useState } from "react";

import { setAtlasMoney } from "@/actions/money";
import { BUTTON, BUTTON_PRIMARY } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";

export function AtlasMoneyPanel({ initial }: { readonly initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await safeAction(() => setAtlasMoney(!on));
    setBusy(false);
    if (result.ok) setOn(result.on);
    else setError(result.error.message);
  }

  return (
    <section className="panel rounded-panel p-4 sm:p-6" data-testid="atlas-money">
      <h2 className="text-text text-base font-semibold">{tr("Atlas and money")}</h2>
      <p className="text-text mt-1 text-sm font-medium" role="status">
        {on ? tr("Atlas may read money.") : tr("Atlas does not read money.")}
      </p>
      <p className="text-text-muted mt-1 text-sm">
        {tr(
          "It answers with the access of whoever asks, and today only you can ask it. It never mentions amounts in the briefing or in alerts.",
        )}
      </p>
      <p className="text-text-muted mt-2 text-sm">
        {tr(
          "Where the amounts go: an answer passes through the model that Atlas runs on and through Telegram, or through Google in a call. They keep it by their own rules.",
        )}
      </p>
      {error === null ? null : (
        <p role="alert" className="text-terracotta mt-2 text-sm">
          {error}
        </p>
      )}
      <button
        type="button"
        className={`${on ? BUTTON : BUTTON_PRIMARY} mt-4`}
        disabled={busy}
        onClick={() => void change()}
      >
        {on ? tr("Stop letting Atlas read money") : tr("Let Atlas read money")}
      </button>
    </section>
  );
}
