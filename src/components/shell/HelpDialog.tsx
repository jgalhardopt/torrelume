"use client";

/**
 * The operator's manual, opened from the ⓘ button in the top bar (`HelpButton`).
 *
 * It explains the system to the person who runs it. The text is the condensed excerpt of each section of the
 * manual (`src/lib/manual`), so the dialog and `/manual` can never drift apart. It is read from the
 * server the first time the dialog opens (`loadHelp`), and the button keeps it: the dialog is on
 * every page, and the manual must not be part of the page's scripts. This file is the dialog around it: a
 * portalled, centred glass panel (bottom sheet on a phone) with a jump bar of section chips at the
 * top, so a reader looking for one thing — "how do I cut a line?" — is one click from it instead of
 * scrolling a manual.
 *
 * Same contract as `BoardDialog` and `ProjectModal`: portal to `document.body` (the canvas pane
 * makes its own stacking context and a `fixed z-50` panel mounted inside it lands *under* React
 * Flow), `Esc` and the backdrop close it, `Tab` is trapped inside, focus lands on the panel when
 * it opens and goes back to the opener when it closes (the opener owns that half).
 */
import { tr } from "@/i18n/common";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { loadHelp } from "@/app/(app)/(admin)/manual/actions";
import { ManualBlocks } from "@/components/manual/ManualBlocks";
import "@/components/manual/manual.css";
import { Portal } from "@/components/portal";
import { BUTTON, ErrorState, FOCUS_RING, Skeleton } from "@/components/ui";
import { useEscapeOverlay } from "@/components/overlay-stack";
import type { HelpSection } from "@/lib/manual/types";
import { safeAction } from "@/lib/safe-action";

export const HELP_DIALOG_TITLE = tr("How {app} works");

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export type HelpDialogProps = {
  /** The text, once it was read; null the first time. */
  readonly sections: readonly HelpSection[] | null;
  /** Hands the text to the button, which outlives the dialog. */
  readonly onLoaded: (sections: readonly HelpSection[]) => void;
  readonly onClose: () => void;
};

export function HelpDialog({ sections, onLoaded, onClose }: HelpDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const headingId = useId();
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const current = chosen ?? sections?.[0]?.id;

  const read = useCallback((): void => {
    void safeAction(loadHelp).then((result) => {
      if (result.ok) onLoaded(result.sections);
      else setError(result.error.message);
    });
  }, [onLoaded]);

  const missing = sections === null;
  useEffect(() => {
    if (missing) read();
  }, [missing, read]);

  // Focus the panel itself on open — it is the thing `Esc` should act on, and a screen reader
  // then announces the dialog name before anything inside it. A callback ref rather than an
  // effect: `Portal` only renders its children after *its own* mount effect, so on this
  // component's first commit the panel does not exist yet and an effect would find `null`.
  const attachDialog = useCallback((node: HTMLDivElement | null): void => {
    dialogRef.current = node;
    node?.focus();
  }, []);

  // Only the top-most overlay reacts to `Escape`.
  useEscapeOverlay(onClose);

  const jumpTo = useCallback((sectionId: string): void => {
    setChosen(sectionId);
    const body = bodyRef.current;
    if (body === null) return;
    const section = body.querySelector<HTMLElement>(`[data-section="${sectionId}"]`);
    if (section === null) return;
    // Scroll the *panel's* body, not the page: the page behind the backdrop must not move.
    // (jsdom has no `scrollTo` on elements, hence the guard.)
    if (typeof body.scrollTo === "function") {
      body.scrollTo({ top: section.offsetTop - body.offsetTop, behavior: "smooth" });
    }
    section.focus({ preventScroll: true });
  }, []);

  /**
   * The page changes under the dialog when a link is followed (the shell stays mounted), so the dialog
   * closes to show it. A click that opens a new tab leaves it open.
   */
  function handleClick(event: React.MouseEvent<HTMLDivElement>): void {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest("a[href]") !== null) onClose();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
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

  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        data-testid="help-dialog-backdrop"
        onClick={onClose}
      >
        <div
          ref={attachDialog}
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
          tabIndex={-1}
          data-testid="help-dialog"
          onKeyDown={handleKeyDown}
          onClick={handleClick}
          className="panel border-border shadow-glass torrelume-dialog-panel torrelume-help flex w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-panel)] border"
        >
          <header className="border-border flex items-start justify-between gap-3 border-b px-4 pt-4 pb-3 sm:px-5">
            <div className="min-w-0">
              <h2 id={headingId} className="text-text text-base font-semibold">
                {HELP_DIALOG_TITLE}
              </h2>
              <p className="text-text-muted text-xs">{tr("Operator manual")}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={tr("Close help")}
              data-testid="help-close"
              className={`text-text-muted hover:text-teal touch-hit inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-base leading-none transition-colors pointer-coarse:size-11 ${FOCUS_RING}`}
            >
              <span aria-hidden="true">✕</span>
            </button>
          </header>

          {/* `shrink-0` is the fix: as a flex child of the height-capped panel
              the nav was being squeezed to 23 px while its chips need 32, so the row rendered
              half-cut. `items-center` keeps the chips centred in the row it now dictates. */}
          <nav
            aria-label={tr("Help sections")}
            className="border-border flex shrink-0 items-center gap-1.5 overflow-x-auto border-b px-4 py-2 sm:px-5"
          >
            {sections?.map((section) => (
              <button
                key={section.id}
                type="button"
                onClick={() => jumpTo(section.id)}
                aria-current={current === section.id ? "true" : undefined}
                data-testid={`help-jump-${section.id}`}
                className={`torrelume-help__chip ${current === section.id ? "torrelume-help__chip--on" : ""}`}
              >
                {section.label}
              </button>
            ))}
          </nav>

          <div
            ref={bodyRef}
            className="torrelume-help__body min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
          >
            {sections !== null ? null : error === null ? (
              <Skeleton lines={8} />
            ) : (
              <ErrorState
                title={tr("Could not load this page.")}
                description={error}
                action={
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => {
                      setError(null);
                      read();
                    }}
                  >
                    {tr("Try again")}
                  </button>
                }
              />
            )}

            {sections?.map((section) => (
              <section
                key={section.id}
                data-section={section.id}
                tabIndex={-1}
                aria-labelledby={`${headingId}-${section.id}`}
                className="torrelume-help__section"
              >
                <h3 id={`${headingId}-${section.id}`} className="torrelume-help__title">
                  {section.title}
                </h3>
                <ManualBlocks blocks={section.blocks} prefix={`help-${section.id}`} />
              </section>
            ))}

            {/* The excerpt opens the door to the full manual, which prints or saves as PDF. */}
            <p className="text-text-muted mt-6 text-xs">
              {tr("Full manual, to print or save as PDF:")}{" "}
              <Link
                href="/manual"
                className="text-teal hover:underline"
                data-testid="help-manual-link"
              >
                /manual
              </Link>
            </p>
          </div>
        </div>
      </div>
    </Portal>
  );
}
