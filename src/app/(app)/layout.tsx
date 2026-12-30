import { tr } from "@/i18n/common";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { ViewerProvider } from "@/components/people/viewer-context";
import { AdminShell } from "@/components/shell/AdminShell";
import { CONTENT_ID } from "@/components/shell/content-id";
import { AtlasSetupProvider } from "@/components/shell/setup-context";
import { atlasSetup } from "@/lib/atlas/configured";
import { adminEmailOrUndefined, hasPublicSupabaseEnv } from "@/lib/supabase/env";
import { loadViewer } from "@/lib/people/load-viewer";
import { getPerson, getSessionUser } from "@/lib/supabase/session";

/**
 * Shell for every page but the home page, for whoever may use the app: the owner, or a person the
 * owner let in (ADR-0032). The pages of `(admin)` are the owner's, and that group's own layout is their
 * gate; the others show what the reader's own session returns.
 *
 * The shell is the home page's: one top bar (Sala, Lista, Canvas, Aprovações,
 * Inbox, Mais; search; Novo) and, on a phone, the bottom tab bar. It replaces the wordmark plus
 * `AdminNav` strip, which reached the other secondary pages but not Lista or Canvas and
 * scrolled sideways, cut off, on a phone. The bar's two counts used to be awaited
 * here, before any page under it could paint, and stayed as of the first page of a visit; the
 * bar now reads them itself after paint (`useNavCounts`).
 *
 * Cookies decide what RLS returns, so this route group can never be static.
 */
export const dynamic = "force-dynamic";

/**
 * `next build` runs without any of the real values (docs/00 §7: secrets live in the hosting panel), so
 * this checks the public env before ever calling `getPerson()` — same guard as
 * `src/app/page.tsx` — instead of letting the first `required()` read throw.
 */
function NotConfigured() {
  return (
    <main
      id={CONTENT_ID}
      tabIndex={-1}
      className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center outline-none"
    >
      <h1 className="text-text text-xl font-semibold">{tr("Environment not configured")}</h1>
      {/* pt-PT only on the admin surfaces. */}
      <p className="text-text-muted max-w-md text-sm leading-relaxed">
        {tr("Supabase environment variables are missing. See")}{" "}
        <code className="font-mono">.env.example</code> {tr("and set them on the server.")}
      </p>
    </main>
  );
}

export default async function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  const configured = hasPublicSupabaseEnv() && adminEmailOrUndefined() !== undefined;

  if (!configured) {
    return (
      <AtlasSetupProvider value={atlasSetup()}>
        <AdminShell>
          <NotConfigured />
        </AdminShell>
      </AtlasSetupProvider>
    );
  }

  const person = await getPerson();
  if (person === null) {
    // A session without access is a 403; no session at all is a login (docs/00 §6).
    redirect((await getSessionUser()) === null ? "/login" : "/403");
  }

  return (
    <AtlasSetupProvider value={atlasSetup()}>
      <ViewerProvider value={await loadViewer(person)}>
        <AdminShell>
          {/* `SkipLink` lands here; -1 so a script can focus it, Tab never stops on it. */}
          <main id={CONTENT_ID} tabIndex={-1} className="flex-1 overflow-y-auto outline-none">
            {children}
          </main>
        </AdminShell>
      </ViewerProvider>
    </AtlasSetupProvider>
  );
}
