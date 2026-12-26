"use client";

/**
 * The top bar's ⓘ button, and the `?` hotkey that does the same thing.
 *
 * Owns whether `HelpDialog` is open, and the help text once it was read (a second opening shows it at
 * once; a reload of the page drops it). The dialog is not URL state
 * (unlike `?project=` or `?board=`), because a manual is not a place in the app you would share
 * a link to or expect Back to leave.
 *
 * Focus returns to the button when the dialog closes, whichever way it closed — that is the
 * half of the focus contract the dialog cannot do itself.
 */
import { tr } from "@/i18n/common";
import { useCallback, useEffect, useRef, useState } from "react";
import { isShortcutBlocked } from "@/components/overlay-stack";
import type { HelpSection } from "@/lib/manual/types";
import { HelpDialog } from "./HelpDialog";

export const HELP_BUTTON_LABEL = tr("Help");

export interface HelpButtonProps {
  /** The button is a row of the "Mais" menu; the menu passes its row class. */
  readonly className?: string;
}

const STANDALONE =
  "text-text-muted hover:text-teal control inline-flex shrink-0 items-center justify-center gap-1.5 rounded-control px-2 text-sm whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-teal";

export function HelpButton({ className = STANDALONE }: HelpButtonProps) {
  const [open, setOpen] = useState(false);
  const [sections, setSections] = useState<readonly HelpSection[] | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const close = useCallback((): void => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    const handle = (event: KeyboardEvent): void => {
      if (event.key !== "?") return;
      // Same rule as `TopBar`'s `v`: never while typing or while a dialog is open.
      if (isShortcutBlocked(event)) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={HELP_BUTTON_LABEL}
        title={`${HELP_BUTTON_LABEL} (?)`}
        data-testid="help-button"
        className={className}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="size-4 shrink-0 fill-none stroke-current stroke-[1.4]"
        >
          <circle cx="8" cy="8" r="6.3" />
          <path d="M8 7.2v4" strokeLinecap="round" />
          <circle cx="8" cy="4.9" r="0.6" fill="currentColor" stroke="none" />
        </svg>
        <span aria-hidden="true">{HELP_BUTTON_LABEL}</span>
      </button>

      {open ? <HelpDialog sections={sections} onLoaded={setSections} onClose={close} /> : null}
    </>
  );
}
