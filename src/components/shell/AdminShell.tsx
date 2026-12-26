"use client";

/**
 * The page column of every `(admin)` page: the same top bar as the home page, the
 * page, and the phone tab bar. It is the one place on these pages that reads the pathname (the
 * layout is a server component and is not told which page it wraps), and hands it to `ShellNav`
 * for the current-page mark.
 *
 * `ToastProvider` is here so a toast raised from the bar (Novo projeto) or from a page shows on
 * these pages too; before, `useToast()` fell back to a no-op outside the home page.
 *
 * The bar's counts are no longer read by the layout before the page can paint:
 * `ShellNav` reads them in the browser after paint, on every route change and over Realtime.
 */
import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import "./shell.css";
import { ShellNav } from "./ShellNav";
import { SkipLink } from "./SkipLink";
import { TabBar } from "./TabBar";
import { ToastProvider } from "./Toaster";
import { TopBar } from "./TopBar";

export interface AdminShellProps {
  readonly children: ReactNode;
}

export function AdminShell({ children }: AdminShellProps) {
  const pathname = usePathname();

  return (
    <ToastProvider>
      <ShellNav pathname={pathname}>
        <div className="flex h-dvh flex-col">
          <SkipLink />
          <TopBar />
          {children}
          <TabBar />
        </div>
      </ShellNav>
    </ToastProvider>
  );
}
