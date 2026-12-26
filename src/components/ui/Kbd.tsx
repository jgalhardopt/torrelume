import type { ReactNode } from "react";

import { cx } from "./cx";

/**
 * A keyboard hint: a small bordered key in mono, so "Tarefa n" never reads
 * as a typo ("+ Tarefas n"). Hidden on touch screens (`pointer: coarse`), where there is no
 * keyboard to press. Hidden from screen readers too: put the shortcut on the control itself
 * with `aria-keyshortcuts`, which is what assistive technology reads.
 *
 *   <button className={BUTTON_PRIMARY} aria-keyshortcuts="n">Tarefa <Kbd>n</Kbd></button>
 *   <Kbd>⌘K</Kbd>
 */
export interface KbdProps {
  readonly children: ReactNode;
  readonly className?: string;
}

export function Kbd({ children, className }: KbdProps) {
  return (
    <kbd
      aria-hidden="true"
      className={cx(
        "border-border text-text-muted inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-control border px-1 font-mono text-xs leading-none pointer-coarse:hidden",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
