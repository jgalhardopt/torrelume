"use client";

/**
 * The top bar's "Novo quadro" control (a board, in the code).
 *
 * Self-contained by design: it owns its own small dialog rather than reaching for
 * `ProjectModal`, so the top bar can mount it with no props and nothing in `src/components/shell`
 * has to know what a board is.
 *
 * The card is created at the canvas's current viewport centre, published by `CanvasView` through
 * `@/components/projects/viewport-center` — the same indirection `NewProjectButton` uses, so
 * this file never imports from `src/components/canvas/**`. A board created with a position is
 * "placed": it will not drift to the centroid of whatever it later groups, which is exactly what
 * the user means by dropping a title where they are looking.
 *
 * On success the board is on screen over Realtime; `router.refresh()` re-runs the loader so the
 * snapshot (and the signed-image map) is fresh on this render too.
 *
 * The dialog is a component of its own, mounted only while open, so it can use the
 * shared overlay stack (`Esc` closes only the top-most layer, focus returns to the opener) and
 * a Tab trap, matching `ProjectModal` and `HelpDialog`. The previous version bound its own raw
 * window listener, so one Esc fired both this dialog and any overlay above it.
 */
import { tr } from "@/i18n/canvas";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useRouter } from "next/navigation";
import { createBoard } from "@/actions/boards";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { BUTTON, BUTTON_PRIMARY, FIELD, FIELD_LABEL } from "@/components/ui";
import { getViewportCenter } from "@/components/projects/viewport-center";
import { TAG_COLOURS, TAG_COLOUR_LABEL, type TagColour } from "@/components/tags/tag-colour";
import { safeAction } from "@/lib/safe-action";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

type NewBoardDialogProps = {
  readonly title: string;
  readonly colour: TagColour;
  readonly error: string | null;
  readonly pending: boolean;
  readonly onChangeTitle: (value: string) => void;
  readonly onChangeColour: (value: TagColour) => void;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
};

function NewBoardDialog({
  title,
  colour,
  error,
  pending,
  onChangeTitle,
  onChangeColour,
  onSubmit,
  onClose,
}: NewBoardDialogProps) {
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEscapeOverlay(onClose);

  // Move focus into the dialog on open. A callback ref rather than an effect: `Portal` only
  // renders its children after *its own* mount effect, so an effect would find `null`.
  const attachDialog = useCallback((node: HTMLDivElement | null): void => {
    dialogRef.current = node;
    if (node === null) return;
    const first = node.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node).focus();
  }, []);

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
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
    onSubmit();
  }

  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        data-testid="new-board-backdrop"
        onClick={onClose}
      >
        <div
          ref={attachDialog}
          role="dialog"
          aria-modal="true"
          aria-label={tr("New board")}
          tabIndex={-1}
          data-testid="new-board-dialog"
          onKeyDown={handleKeyDown}
          onClick={(event) => event.stopPropagation()}
          className="glass border-border shadow-glass torrelume-dialog-panel w-full max-w-sm space-y-4 overflow-y-auto overscroll-contain rounded-[var(--radius-panel)] border p-4 sm:p-5"
        >
          <h2 className="text-text text-sm font-semibold">{tr("New board")}</h2>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label className={FIELD_LABEL} htmlFor={`${ids}-title`}>
                {tr("Title")}
              </label>
              <input
                id={`${ids}-title`}
                className={FIELD}
                value={title}
                maxLength={80}
                autoComplete="off"
                onChange={(event) => onChangeTitle(event.target.value)}
              />
            </div>

            <div>
              <label className={FIELD_LABEL} htmlFor={`${ids}-colour`}>
                {tr("Color")}
              </label>
              <select
                id={`${ids}-colour`}
                className={FIELD}
                value={colour}
                onChange={(event) => onChangeColour(event.target.value as TagColour)}
              >
                {TAG_COLOURS.map((option) => (
                  <option key={option} value={option}>
                    {TAG_COLOUR_LABEL[option]}
                  </option>
                ))}
              </select>
            </div>

            {error === null ? null : (
              <p role="alert" className="text-terracotta text-xs">
                {error}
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

export interface NewBoardButtonProps {
  className?: string;
}

export function NewBoardButton({ className }: NewBoardButtonProps) {
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [colour, setColour] = useState<TagColour>("teal");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const handleSubmit = useCallback((): void => {
    const trimmed = title.trim();
    if (trimmed.length === 0) {
      setError(tr("The title is required."));
      return;
    }

    setError(null);
    setPending(true);
    const center = getViewportCenter();

    void safeAction(() => createBoard({ title: trimmed, colour, position: center })).then(
      (result) => {
        setPending(false);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setTitle("");
        setOpen(false);
        router.refresh();
      },
    );
  }, [title, colour, router]);

  return (
    <>
      <button
        type="button"
        className={
          className ?? `${BUTTON} min-w-11 shrink-0 justify-center max-sm:hidden sm:min-w-0`
        }
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tr("New board")}
        data-testid="new-board-button"
      >
        {/* Hidden below 40rem (`max-sm:hidden`): drawing a board or a region is a
            desktop gesture, and the phone canvas is for reading. */}
        <span aria-hidden="true" className="tb-glyph text-base leading-none">
          ▢
        </span>
        <span aria-hidden="true" className="tb-label">
          {tr("New board")}
        </span>
      </button>

      {open ? (
        <NewBoardDialog
          title={title}
          colour={colour}
          error={error}
          pending={pending}
          onChangeTitle={setTitle}
          onChangeColour={setColour}
          onSubmit={handleSubmit}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
