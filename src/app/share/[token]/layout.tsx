import type { ReactNode } from "react";

/**
 * The guest shell — deliberately empty of everything the admin has:
 * no top bar, no canvas, no navigation, no Supabase provider. A guest sees one
 * list and nothing else (docs/00 §5.1, §6). The root layout still supplies
 * `<html lang="pt-PT">`, the fonts and the black background.
 */
export default function ShareLayout({ children }: { children: ReactNode }) {
  return <div className="bg-bg min-h-dvh">{children}</div>;
}
