"use client";

/**
 * The top bar in the component gallery (`/dev/components/shell`): the real `ShellNav` +
 * `TopBar` (and, under 40rem, the phone's `TabBar`) with fixed counts. Resize the window to see the
 * groups come out of "Mais" and the words of Aprovações and Triagem from 60rem. Admin-gated like the rest of `/dev`; no
 * Supabase access (the counts are given, so `useNavCounts` reads nothing).
 */
import { Suspense } from "react";

import { ShellNav } from "@/components/shell/ShellNav";
import { TabBar } from "@/components/shell/TabBar";
import { TopBar } from "@/components/shell/TopBar";
/* The shell's own styles (menus, tab bar); the admin pages get them through `AdminShell`. */
import "@/components/shell/shell.css";

export default function ShellGalleryPage() {
  /* The nav reads `useSearchParams()`: without a Suspense boundary `next build` fails to prerender. */
  return (
    <Suspense>
      <ShellNav pathname="/calendario" approvalsCount={3} inboxCount={12} mailUnread={7}>
        <div className="bg-bg flex min-h-dvh flex-col">
          <TopBar />
          <main className="flex-1 p-4">
            <p className="text-text-muted text-xs">
              Gallery: the top bar in icon groups (current page: Calendar; 3 approvals, 12 tasks to
              triage, 7 unread messages).
            </p>
          </main>
          <TabBar />
        </div>
      </ShellNav>
    </Suspense>
  );
}
