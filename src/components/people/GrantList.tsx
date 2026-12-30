"use client";

/** The access somebody was given, one row per grant, with "Change" and "Take away". */
import { tr } from "@/i18n/people";
import { useState } from "react";

import { deleteGrant } from "@/actions/people";
import { useToast } from "@/components/shell/Toaster";
import { BUTTON_DANGER, BUTTON_QUIET, cx } from "@/components/ui";
import type { Directory, Grant } from "@/lib/people/directory";
import { presetOf } from "@/lib/people/presets";
import { safeAction } from "@/lib/safe-action";
import { GrantForm } from "./GrantForm";
import { describeLevels, PRESET_LABEL } from "./labels";

export function GrantList({
  directory,
  grants,
  title,
  onChanged,
}: {
  readonly directory: Directory;
  readonly grants: readonly Grant[];
  /** What names a row: the project on a person, the person in a project. */
  readonly title: (grant: Grant) => string;
  readonly onChanged: () => void;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function remove(id: string): Promise<void> {
    setBusy(true);
    const result = await safeAction(() => deleteGrant(id));
    setBusy(false);
    setConfirming(null);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast.success(tr("Access taken away. It ended at once."));
    onChanged();
  }

  return (
    <ul className="divide-border/70 divide-y" data-testid="grant-list">
      {grants.map((grant) => (
        <li key={grant.id} className="space-y-3 py-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-text text-sm font-medium wrap-anywhere">{title(grant)}</p>
              <p className="text-text-muted text-xs">
                {PRESET_LABEL[presetOf(grant)]}. {describeLevels(grant)}
              </p>
            </div>
            {confirming === grant.id ? (
              <span className="flex items-center gap-1">
                <button
                  type="button"
                  className={cx(BUTTON_DANGER, "control-sm")}
                  disabled={busy}
                  onClick={() => void remove(grant.id)}
                >
                  {tr("Take away")}
                </button>
                <button
                  type="button"
                  className={cx(BUTTON_QUIET, "control-sm")}
                  onClick={() => setConfirming(null)}
                >
                  {tr("Keep")}
                </button>
              </span>
            ) : editing === grant.id ? null : (
              <span className="flex items-center gap-1">
                <button
                  type="button"
                  className={cx(BUTTON_QUIET, "control-sm")}
                  aria-label={tr("Change access: {name}", { name: title(grant) })}
                  onClick={() => setEditing(grant.id)}
                >
                  {tr("Change")}
                </button>
                <button
                  type="button"
                  className={cx(BUTTON_QUIET, "control-sm")}
                  aria-label={tr("Take access away: {name}", { name: title(grant) })}
                  onClick={() => setConfirming(grant.id)}
                >
                  {tr("Take away")}
                </button>
              </span>
            )}
          </div>
          {editing === grant.id ? (
            <GrantForm
              directory={directory}
              grant={grant}
              onCancel={() => setEditing(null)}
              onDone={() => {
                setEditing(null);
                toast.success(tr("Access saved."));
                onChanged();
              }}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
