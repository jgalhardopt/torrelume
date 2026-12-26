import { tr } from "@/i18n/pages";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import {
  BUTTON,
  EmptyState,
  ErrorState,
  FIELD,
  MetaText,
  PageContainer,
  PageHeader,
  SectionLabel,
} from "@/components/ui";
import { formatNumber } from "@/lib/format";
import { searchTaskHref } from "@/lib/search/links";
import { createClient } from "@/lib/supabase/server";

import { search } from "./load";

export const metadata: Metadata = {
  title: tr("Search"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <section>
      <SectionLabel>
        {title} <span className="font-normal tabular-nums">({formatNumber(count)})</span>
      </SectionLabel>
      <ul className="divide-border border-border mt-2 divide-y border-t">{children}</ul>
    </section>
  );
}

// J (ADR-0022 D5) — a result is one link: 44 px high under a finger (it was 40).
const ROW =
  "text-text hover:text-teal focus-visible:ring-teal flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 text-sm outline-none transition-colors focus-visible:ring-2 pointer-coarse:min-h-11";

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const query = (q ?? "").trim();
  const outcome = await search(q, await createClient());
  const results = outcome.ok ? outcome.results : null;
  const total =
    results === null
      ? 0
      : results.projects.length +
        results.tasks.length +
        results.notes.length +
        results.boards.length +
        results.tags.length;

  return (
    <PageContainer>
      <PageHeader title={tr("Search")} />

      <form action="/search" method="get" className="flex gap-2" role="search">
        <input
          type="search"
          name="q"
          defaultValue={query}
          autoFocus
          minLength={2}
          maxLength={80}
          placeholder={tr("Projects, tasks, notes, boards, tags…")}
          aria-label={tr("Search", undefined, "verb")}
          className={`${FIELD} flex-1`}
        />
        <button type="submit" className={BUTTON}>
          {tr("Find")}
        </button>
      </form>

      {outcome.ok === false ? (
        <ErrorState
          framed
          data-testid="search-error"
          title={tr("Could not search.")}
          description={tr(
            "Reload the page. If it continues, check the Supabase status in Sentinel.",
          )}
          action={
            <Link href={`/search?q=${encodeURIComponent(query)}`} className={BUTTON}>
              {tr("Try again")}
            </Link>
          }
        />
      ) : results === null ? null : query.length < 2 ? (
        <EmptyState
          title={tr("Type at least two characters")}
          description={tr("Searches projects, tasks, notes, boards and tags.")}
        />
      ) : total === 0 ? (
        <EmptyState
          framed
          data-testid="search-empty"
          title={tr("No results for “{query}”", { query })}
          description={tr("Try another word, or part of the name.")}
        />
      ) : (
        <div className="flex flex-col gap-6">
          <Group title={tr("Projects")} count={results.projects.length}>
            {results.projects.map((project) => (
              <li key={project.id}>
                <Link className={ROW} href={`/?project=${project.id}`}>
                  {project.name}
                </Link>
              </li>
            ))}
          </Group>

          <Group title={tr("Tasks")} count={results.tasks.length}>
            {results.tasks.map((task) => (
              <li key={task.id}>
                <Link className={ROW} href={searchTaskHref(task)}>
                  {task.title}
                  {task.project_name === null ? null : (
                    <MetaText size="xs">{task.project_name}</MetaText>
                  )}
                </Link>
              </li>
            ))}
          </Group>

          <Group title={tr("Notes")} count={results.notes.length}>
            {results.notes.map((note) => (
              <li key={note.id}>
                {/* A found note opens its project, like every other result group
                    opens its owner; it used to be an unclickable dead end. */}
                <Link className={ROW} href={`/?project=${note.project_id}`}>
                  {note.excerpt}
                  {note.project_name === null ? null : (
                    <MetaText size="xs">{note.project_name}</MetaText>
                  )}
                </Link>
              </li>
            ))}
          </Group>

          <Group title={tr("Boards")} count={results.boards.length}>
            {results.boards.map((board) => (
              <li key={board.id}>
                <Link className={ROW} href={`/?board=${encodeURIComponent(board.slug)}`}>
                  {board.title}
                </Link>
              </li>
            ))}
          </Group>

          <Group title={tr("Tags")} count={results.tags.length}>
            {results.tags.map((tag) => (
              <li key={tag.id}>
                <Link className={ROW} href={`/?tag=${encodeURIComponent(tag.slug)}`}>
                  {tag.name}
                </Link>
              </li>
            ))}
          </Group>
        </div>
      )}
    </PageContainer>
  );
}
