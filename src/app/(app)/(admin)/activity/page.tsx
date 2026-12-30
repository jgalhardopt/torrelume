import { tr } from "@/i18n/pages";
import type { Metadata } from "next";
import Link from "next/link";

import { ActivityDayList } from "@/components/activity";
import { BUTTON, EmptyState, ErrorState, PageContainer, PageHeader } from "@/components/ui";
import { buildCursor, parseCursor } from "@/lib/activity/feed";
import { loadFeed } from "@/lib/activity/load";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: tr("Activity"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns (task_events/tasks), so this page is never static.
export const dynamic = "force-dynamic";

/** How many events one page shows. Bounded so the joined reads stay cheap. */
const LIMIT = 60;

/**
 * `(admin)/layout.tsx` already gated this route, so the reads can go straight through.
 * Keyset pagination: `?before=<cursor>` reads the page strictly older than the cursor,
 * so "Mais antigas" is a plain link instead of client state. A failed
 * read, the names included, is an error, not "no activity" (`loadFeed`, shared with the Sala).
 */
async function readFeed(before: ReturnType<typeof parseCursor>) {
  try {
    return await loadFeed(await createClient(), { limit: LIMIT, before });
  } catch {
    return { ok: false } as const;
  }
}

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ before?: string }>;
}) {
  const { before } = await searchParams;
  const cursor = parseCursor(before);
  const result = await readFeed(cursor);
  const last = result.ok ? result.items[result.items.length - 1] : undefined;
  const now = new Date();

  return (
    <PageContainer>
      <PageHeader
        title={tr("Activity")}
        description={tr("What changed on the board, newest first.")}
        actions={
          <Link href="/analytics" className={BUTTON}>
            {tr("Analytics")}
          </Link>
        }
      />

      {cursor !== null ? (
        <p className="text-text-muted text-data">
          {tr("Showing older events.")}{" "}
          <Link href="/activity" className="text-teal hover:underline">
            {tr("Go to recent ones")}
          </Link>
        </p>
      ) : null}

      {!result.ok ? (
        <ErrorState
          framed
          data-testid="activity-error"
          title={tr("Could not read the activity.")}
          description={tr(
            "Reload the page. If it continues, check the Supabase status in Sentinel.",
          )}
          action={
            <Link href="/activity" className={BUTTON}>
              {tr("Try again")}
            </Link>
          }
        />
      ) : result.items.length === 0 ? (
        <EmptyState
          framed
          data-testid="activity-empty"
          title={tr("No activity recorded yet")}
          description={tr(
            "Every task created, changed or completed, by you or by an agent, shows up here.",
          )}
        />
      ) : (
        <>
          <ActivityDayList
            items={result.items}
            now={now}
            heading="h2"
            testId="activity-list"
            className="gap-6"
          />

          {/* A full page may have more behind it; the link is the whole pagination. */}
          {result.full && last !== undefined ? (
            <Link
              href={`/activity?before=${encodeURIComponent(buildCursor(last))}`}
              className={`${BUTTON} mx-auto`}
            >
              {tr("Older →")}
            </Link>
          ) : null}
        </>
      )}
    </PageContainer>
  );
}
