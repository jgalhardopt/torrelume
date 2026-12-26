import { tr } from "@/i18n/pages";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import type { ShareTask } from "@/lib/contracts";
import { Markdown } from "@/lib/markdown";
import { createShareDeps } from "@/lib/share/deps";
import { resolveSharePage, type SharePageView } from "@/lib/share/page-view";
import { requestContext } from "@/lib/share/service";
import { PRIORITY_LABEL } from "@/lib/tasks/labels";
import { MARKDOWN_SCOPE } from "@/components/tasks/markdown-scope";
import { EmptyState, ErrorState, PageContainer, cx } from "@/components/ui";
import { formatDateTime } from "@/lib/format";

import { GuestNotes } from "./GuestNotes";
import { GuestTaskRow } from "./GuestTaskRow";

/** Node crypto (token hashing) and the service-role client: never the edge runtime. */
export const runtime = "nodejs";
/** Never cached, never prerendered: the token is the whole request (docs/00 §6). */
export const dynamic = "force-dynamic";

/**
 * docs/00 §6: `noindex` on `/share` and `no-referrer` so the token never leaks
 * through the `Referer` header of an outbound link. Next emits both as
 * `<meta>` tags from here; the API routes set the matching headers themselves.
 * A `next.config.ts` `headers()` entry would also send `X-Robots-Tag` on the
 * HTML response.
 */
export const metadata: Metadata = {
  title: tr("Shared list"),
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

interface PageProps {
  params: Promise<{ token: string }>;
}

/**
 * `GET /share/:token` — docs/02 §5.
 *
 * Resolved entirely on the server with the service-role client; a guest never
 * gets a Supabase session, a key, or any field beyond the six in
 * `shareTaskSchema`. The list renders without JavaScript; only the "Concluir"
 * button and the note box need it.
 */
export default async function SharePage({ params }: PageProps) {
  const { token } = await params;
  const requestHeaders = await headers();
  const deps = createShareDeps();
  // The clock comes from the dependencies, so the render stays pure and the
  // "overdue" styling is computed against the same instant the service used.
  const now = deps.now().getTime();
  // The same resolution, plus `can_notes` and the project's notes when the link
  // carries that grant (docs/02 §5.1).
  const resolution = await resolveSharePage(deps, requestContext(requestHeaders, token));

  switch (resolution.kind) {
    case "not_found":
    // A revoked/expired link used to render a 200 "Link desativado" page.
    // It is gone either way, so it answers the same real 404 as an unknown token (docs/02 §1.5
    // accepts 404/410 for guest errors) and the boundary copy names all three cases without
    // telling a token scanner which one it hit.
    // falls through — both cases render `src/app/share/not-found.tsx`
    case "gone":
      notFound();
    case "rate_limited":
      return (
        <Notice
          code="429"
          title={tr("Too many requests")}
          body={tr(
            "We received too many requests from this link. Wait a minute and refresh the page.",
          )}
        />
      );
    case "error":
      return (
        <Notice
          code="500"
          title={tr("Something went wrong")}
          body={tr("Could not load the list. Try again shortly.")}
        />
      );
    case "ok":
      return <ShareList token={token} view={resolution.view} now={now} />;
  }
}

/**
 * "expira em 2 h 45 min". The absolute instant below answers "when", this answers the
 * question a three-hour link actually raises: "how long do I still have?". Computed against the
 * service's clock, so it is a server-rendered string and cannot drift at hydration.
 */
function expiresIn(expiresAt: string, now: number): string | null {
  const remaining = new Date(expiresAt).getTime() - now;
  if (Number.isNaN(remaining) || remaining <= 0) return null;

  const minutes = Math.floor(remaining / 60_000);
  if (minutes < 60) return `${minutes} min`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  }
  return `${Math.floor(hours / 24)} d`;
}

function ShareList({ token, view, now }: { token: string; view: SharePageView; now: number }) {
  const remaining = view.expires_at === null ? null : expiresIn(view.expires_at, now);
  return (
    // Nothing on this page may push it sideways: a guest title, a pasted URL in
    // a description, a note or a link label can be one long unbroken string. `wrap-break-word`
    // is inherited, so every text here breaks inside a long word only when it has to.
    // Task descriptions and notes in markdown read in the kit's type (`MARKDOWN_SCOPE`).
    <PageContainer as="main" width="narrow" className={cx("wrap-break-word", MARKDOWN_SCOPE)}>
      <header>
        <h1 className="text-text text-2xl leading-tight font-semibold">{view.label}</h1>
        {view.project_name !== null && (
          <p className="text-text-muted mt-1 text-sm">
            {tr("Project: {project_name}", { project_name: view.project_name })}
          </p>
        )}
        {view.expires_at !== null && (
          <p className="text-text-muted mt-1 text-sm" data-testid="guest-expiry">
            {remaining === null
              ? tr("This link expired on {expires_at}.", {
                  expires_at: formatDateTime(view.expires_at),
                })
              : tr("This link expires in {remaining} ({expires_at}).", {
                  remaining,
                  expires_at: formatDateTime(view.expires_at),
                })}
          </p>
        )}
        {!view.can_complete && (
          <p className="text-text-muted mt-3 text-sm">
            {tr("This list is view only. You cannot mark tasks as done.")}
          </p>
        )}
      </header>

      {view.tasks.length === 0 ? (
        <EmptyState
          data-testid="guest-empty"
          framed
          title={tr("No pending tasks on this list")}
          description={tr("When there is new work, it shows up here.")}
        />
      ) : (
        <ul className="space-y-3">
          {view.tasks.map((task) => (
            <GuestTaskRow
              key={task.id}
              token={token}
              task={task}
              canComplete={view.can_complete}
              priorityLabel={PRIORITY_LABEL[task.priority]}
              deadlineLabel={deadlineLabel(task)}
              overdue={isOverdue(task, now)}
            >
              <Markdown source={task.description_md} className="mt-2" />
            </GuestTaskRow>
          ))}
        </ul>
      )}

      {view.can_notes && <GuestNotes token={token} notes={view.notes} now={now} />}

      <footer className="text-text-muted text-center text-xs">
        {tr("{app}. This page is not indexed.")}
      </footer>
    </PageContainer>
  );
}

function deadlineLabel(task: ShareTask): string | null {
  return task.deadline_at === null ? null : formatDateTime(task.deadline_at);
}

function isOverdue(task: ShareTask, now: number): boolean {
  return task.deadline_at !== null && new Date(task.deadline_at).getTime() < now;
}

function Notice({ code, title, body }: { code: string; title: string; body: string }) {
  return (
    <PageContainer
      as="main"
      width="narrow"
      data-testid="guest-notice"
      data-code={code}
      className="min-h-dvh justify-center"
    >
      <ErrorState as="h1" title={title} description={body} />
    </PageContainer>
  );
}
