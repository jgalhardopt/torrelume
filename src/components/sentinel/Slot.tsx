import type { ReactNode } from "react";

/** Stands for the element inside a translated sentence: `tr("Run {command} now.", { command: SLOT })`. */
export const SLOT = "\u0001";

/** One whole translated sentence with an element (a number in bold, a command) where `SLOT` is. */
export function Slot({ text, children }: { text: string; children: ReactNode }) {
  const [before = "", after = ""] = text.split(SLOT);
  return (
    <>
      {before}
      {children}
      {after}
    </>
  );
}
