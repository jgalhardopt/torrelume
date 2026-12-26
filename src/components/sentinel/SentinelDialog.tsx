"use client";

/**
 * The Sentinela page's dialog shell: the same portal, backdrop, z-index, gutter and
 * focus handling as the app's other dialogs (`BoardDialog`, `ProjectModal`): portalled to the body,
 * above the top bar, `Esc` closes the top-most overlay only (`useEscapeOverlay`), `Tab` cycles
 * inside, focus moves in on open and returns on close. A bottom sheet on a phone.
 */
import { useCallback, useRef, type KeyboardEvent, type ReactNode } from "react";

import { useEscapeOverlay } from "@/components/overlay-stack";
import { Portal } from "@/components/portal";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export interface SentinelDialogProps {
  label: string;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  /** Wider panel for the mandate form. */
  wide?: boolean;
  /** While a write is in flight the backdrop does not close the dialog. */
  busy?: boolean;
}

export function SentinelDialog({
  label,
  onClose,
  children,
  testId = "sentinel-dialog",
  wide = false,
  busy = false,
}: SentinelDialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  useEscapeOverlay(() => {
    if (!busy) onClose();
  });

  // A callback ref: `Portal` renders its children after its own mount effect, so an effect here
  // would still see null (the BoardDialog note).
  const attach = useCallback((node: HTMLDivElement | null): void => {
    panelRef.current = node;
    if (node === null) return;
    const first =
      node.querySelector<HTMLElement>("[data-autofocus]") ??
      node.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node).focus();
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Tab") return;
    const panel = panelRef.current;
    if (panel === null) return;
    const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        data-testid={`${testId}-backdrop`}
        onClick={() => {
          if (!busy) onClose();
        }}
      >
        <div
          ref={attach}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          tabIndex={-1}
          data-testid={testId}
          onKeyDown={handleKeyDown}
          onClick={(event) => event.stopPropagation()}
          className={`glass border-border shadow-glass torrelume-dialog-panel w-full ${wide ? "max-w-2xl" : "max-w-md"} space-y-4 overflow-y-auto overscroll-contain rounded-panel border p-4 sm:p-5`}
        >
          {children}
        </div>
      </div>
    </Portal>
  );
}
