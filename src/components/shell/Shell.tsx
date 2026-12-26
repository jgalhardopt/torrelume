/**
 * The page frame: a full-height column whose first child is the 56 px top bar and
 * whose second child fills the rest (docs/03-DESIGN-SYSTEM.md §5).
 *
 * Deliberately not a client component and deliberately empty of data: `src/app/page.tsx` puts
 * either `<Workspace>` (top bar + both views) or its degraded/loading equivalents inside it, so
 * the shell's geometry is identical in all three cases and the top bar never moves.
 */
import type { ReactNode } from "react";

export function Shell({ children }: { readonly children: ReactNode }) {
  return <div className="flex h-dvh flex-col">{children}</div>;
}
