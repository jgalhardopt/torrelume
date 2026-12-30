import { tr } from "@/i18n/common";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ViewerProvider } from "@/components/people/viewer-context";
import { Shell, TopBar, Workspace } from "@/components/shell";
import { AtlasSetupProvider } from "@/components/shell/setup-context";
import { atlasSetup } from "@/lib/atlas/configured";
import { getAgents, getGraph } from "@/lib/data/loaders";
import { loadFirstSteps } from "@/lib/sala/first-steps";
import { adminEmailOrUndefined, hasPublicSupabaseEnv } from "@/lib/supabase/env";
import { LIVE_MARK_COOKIE, parseLiveMark } from "@/lib/supabase/realtime-mark";
import { loadViewer } from "@/lib/people/load-viewer";
import { getPerson, getSessionUser } from "@/lib/supabase/session";

/** Cookies decide what RLS returns, so this page can never be static. */
export const dynamic = "force-dynamic";

/**
 * `next build` runs without any of the real values (docs/00 §7: secrets live in the hosting panel), and
 * `getPerson()` would throw on the first `required()` read. Failing into a panel keeps the
 * build green and tells whoever opened the page what is actually missing.
 */
function NotConfigured() {
  return (
    <main
      aria-label="Canvas"
      className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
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

/** docs/03 §7 — "Loading: glass skeleton nodes, no spinners." */
function WorkspaceSkeleton() {
  return (
    <>
      <TopBar />
      <main
        aria-label="Canvas"
        aria-busy="true"
        className="relative flex flex-1 items-center justify-center overflow-hidden"
      >
        <div className="flex items-center gap-10 opacity-60" aria-hidden>
          <div className="glass rounded-node size-40" />
          <div className="glass rounded-node size-56" />
          <div className="glass rounded-node size-32" />
        </div>
        <span className="sr-only">{tr("Loading the canvas")}</span>
      </main>
    </>
  );
}

/**
 * One server read feeds both views. `Workspace` is the only client component that
 * subscribes to Realtime, so the canvas, the master list and the slide-over share a snapshot.
 *
 * The `actions` slot of the top bar (inbox drawer, new project) is wired here
 * once those components land; `Workspace` forwards whatever it is given.
 */
async function WorkspaceData() {
  const person = await getPerson();
  if (person === null) {
    // A session without access is a 403; no session at all is a login.
    redirect((await getSessionUser()) === null ? "/login" : "/403");
  }

  const [snapshot, agents, viewer, cookieStore] = await Promise.all([
    getGraph(),
    getAgents(person),
    loadViewer(person),
    cookies(),
  ]);
  // Only an empty canvas shows the first steps, so only then is it worth asking. They are the owner's.
  const firstSteps =
    person.role === "owner" && snapshot.projects.length === 0 ? await loadFirstSteps() : null;
  // Which Realtime deliveries this request was sent after (see
  // `realtime-mark.ts`): the live graph lets go of exactly those, because this read holds them.
  const liveMark = parseLiveMark(cookieStore.get(LIVE_MARK_COOKIE)?.value);

  return (
    <ViewerProvider value={viewer}>
      <Workspace initial={{ ...snapshot, liveMark }} agents={agents} firstSteps={firstSteps} />
    </ViewerProvider>
  );
}

export default function Home() {
  const configured = hasPublicSupabaseEnv() && adminEmailOrUndefined() !== undefined;

  return (
    <AtlasSetupProvider value={atlasSetup()}>
      <Shell>
        {configured ? (
          <Suspense fallback={<WorkspaceSkeleton />}>
            <WorkspaceData />
          </Suspense>
        ) : (
          <>
            <TopBar />
            <NotConfigured />
          </>
        )}
      </Shell>
    </AtlasSetupProvider>
  );
}
