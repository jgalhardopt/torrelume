"use client";

/**
 * Danger-confirm archive control, intended for the slide-over header (the orchestrator
 * wires it in; this component does not import anything from `src/components/slide-over/**`).
 *
 * Two-step confirm rather than a native `confirm()`, matching the brand rule that
 * `--color-danger` is reserved for the confirmation step of a destructive action
 * (the kit's `BUTTON_DANGER`, `@/components/ui`).
 */
import { tr } from "@/i18n/work";
import { useState, useTransition } from "react";
import { archiveProject } from "@/actions/projects";
import { useToast } from "@/components/shell/Toaster";
import { BUTTON, BUTTON_DANGER, BUTTON_QUIET } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";

export interface ArchiveProjectButtonProps {
  projectId: string;
  name: string;
  onArchived?: () => void;
}

export function ArchiveProjectButton({ projectId, name, onArchived }: ArchiveProjectButtonProps) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const toast = useToast();

  function handleArchive(): void {
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => archiveProject(projectId));
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setConfirming(false);
      toast.success(tr("Project archived."));
      onArchived?.();
    });
  }

  if (!confirming) {
    return (
      <button
        type="button"
        className={BUTTON}
        onClick={() => setConfirming(true)}
        data-testid="archive-project-button"
      >
        {tr("Archive", undefined, "verb")}
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="archive-project-confirm">
      <span className="text-text-muted text-sm wrap-anywhere">
        {tr("Archive “{name}”?", { name })}
      </span>
      <button
        type="button"
        ref={(node) => {
          // Arming replaces the button that held focus; the confirm takes it over,
          // or a keyboard user is dropped back to `<body>`.
          node?.focus();
        }}
        className={BUTTON_DANGER}
        disabled={isPending}
        onClick={handleArchive}
        data-testid="archive-project-confirm-button"
      >
        {tr("Confirm")}
      </button>
      <button
        type="button"
        className={BUTTON_QUIET}
        disabled={isPending}
        onClick={() => setConfirming(false)}
      >
        {tr("Cancel")}
      </button>
      {error === null ? null : (
        <span role="alert" className="text-terracotta text-sm">
          {error}
        </span>
      )}
    </div>
  );
}
