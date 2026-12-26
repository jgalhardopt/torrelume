"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Renders overlays at `document.body`. The top bar and the animated workspace
 * create their own stacking contexts, so a `fixed z-50` dialog mounted inside
 * them still ended up under the React Flow pane (e2e found the pane
 * intercepting clicks on the project modal in production).
 */
export function Portal({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot after mount
    setMounted(true);
  }, []);
  if (!mounted) return null;
  return createPortal(children, document.body);
}
