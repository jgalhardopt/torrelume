"use client";

import { tr } from "@/i18n/work";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";

/**
 * The "new project" dialog `NewProjectButton` opens. docs/03 §5 does not describe a
 * modal explicitly, so this borrows the slide-over's own contract (the opaque `panel`, `Esc`
 * closes, a Tab trap, the kit controls from `@/components/ui`) and centres it as a backdrop
 * dialog instead of a right-hand rail, since a project doesn't exist yet to anchor a panel to.
 */
import { useCallback, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { BUTTON, BUTTON_PRIMARY, cx, FIELD, FIELD_LABEL as LABEL } from "@/components/ui";
import "./project-modal.css";

export type ProjectModalValues = {
  readonly name: string;
  readonly slug: string;
  readonly description: string;
};

export interface ProjectModalProps {
  pending?: boolean;
  error?: string | null;
  onSubmit: (values: ProjectModalValues) => void;
  onClose: () => void;
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function ProjectModal({
  pending = false,
  error = null,
  onSubmit,
  onClose,
}: ProjectModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const ids = useId();

  // `Esc` closes from anywhere while the modal is open, matching the slide-over (docs/03 §5).
  // Only the top-most overlay reacts.
  useEscapeOverlay(onClose);

  // Move focus into the dialog on open, so Tab cycles here and not through the page behind it.
  // A callback ref rather than an effect: `Portal` only renders its children after
  // *its own* mount effect, so on this component's first commit the panel does not exist yet
  // and an effect would find `null`.
  const attachDialog = useCallback((node: HTMLDivElement | null): void => {
    dialogRef.current = node;
    if (node === null) return;
    const first = node.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node).focus();
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const node = dialogRef.current;
    if (node === null) return;

    const focusable = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;

    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setLocalError(tr("The name is required."));
      return;
    }
    setLocalError(null);
    onSubmit({ name: trimmedName, slug: slug.trim(), description });
  }

  const shownError = localError ?? error;

  return (
    <Portal>
      <div
        className="project-modal-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        data-testid="project-modal-backdrop"
        onClick={onClose}
      >
        <div
          ref={attachDialog}
          role="dialog"
          aria-modal="true"
          aria-label={tr("New project")}
          tabIndex={-1}
          data-testid="project-modal"
          onKeyDown={handleKeyDown}
          onClick={(event) => event.stopPropagation()}
          className="panel project-modal torrelume-dialog-panel w-full max-w-sm space-y-4 overflow-y-auto overscroll-contain rounded-t-panel p-5 sm:rounded-panel"
        >
          <h2 className="text-text text-base font-semibold">{tr("New project")}</h2>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label className={LABEL} htmlFor={`${ids}-name`}>
                {tr("Name")}
              </label>
              <input
                id={`${ids}-name`}
                className={FIELD}
                value={name}
                maxLength={200}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div>
              <label className={LABEL} htmlFor={`${ids}-slug`}>
                {tr("Slug (optional)")}
              </label>
              <input
                id={`${ids}-slug`}
                className={FIELD}
                value={slug}
                maxLength={80}
                autoComplete="off"
                placeholder={tr("derived from the name")}
                onChange={(event) => setSlug(event.target.value)}
              />
            </div>

            <div>
              <label className={LABEL} htmlFor={`${ids}-description`}>
                {tr("Description")}
              </label>
              <textarea
                id={`${ids}-description`}
                className={cx(FIELD, "min-h-20 resize-y")}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>

            {shownError === null ? null : (
              <p role="alert" className="text-terracotta text-sm">
                {shownError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="submit" className={BUTTON_PRIMARY} disabled={pending}>
                {pending ? tr("Creating…") : tr("Create")}
              </button>
              <button type="button" className={BUTTON} onClick={onClose}>
                {tr("Cancel")}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Portal>
  );
}
