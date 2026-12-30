"use client";

/**
 * The "Repos GitHub" section of a project's slide-over (ADR-0017, docs/01 §9.13).
 *
 * A project links at most two repos. Ordinal 1 is the primary: a new task in the project
 * defaults to it, and the Hermes bridge cuts its card's worktree from the clone. The list is
 * static (no Realtime publication), so the panel reads it fresh on mount via the Server Action
 * rather than from the `GraphSnapshot`.
 *
 * Deliberately smaller than `ProjectLinks`: no reorder (the ordinals are the order, and the
 * primary is meaningful), no metadata cache, no label — a repo is `owner/name`, full stop.
 */
import { tr } from "@/i18n/work";
import { useIsOwner } from "@/components/people/viewer-context";
import { useCallback, useEffect, useState } from "react";
import {
  addProjectRepo,
  deleteProjectRepo,
  listProjectRepos,
  type ProjectRepoRow,
} from "@/actions/project-repos";
import { MAX_PROJECT_REPOS } from "@/lib/repos/github";
import { safeAction } from "@/lib/safe-action";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  ErrorState,
  FIELD,
  SectionLabel,
  Skeleton,
} from "@/components/ui";

export interface ProjectReposProps {
  readonly projectId: string;
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error && cause.message.length > 0 ? cause.message : tr("Repository error.");

/** The GitHub mark, inline so CSP (`default-src 'self'`) never blocks a cross-origin glyph. */
function GithubGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
      fill="currentColor"
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

export function ProjectRepos({ projectId }: ProjectReposProps) {
  // Agents work in these repositories, so only the owner changes them.
  const owner = useIsOwner();
  const [repos, setRepos] = useState<readonly ProjectRepoRow[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  /** A failed read is not "no repos". */
  const [load, setLoad] = useState<"loading" | "ready" | "failed">("loading");

  const refresh = useCallback(async (): Promise<void> => {
    const result = await safeAction(() => listProjectRepos(projectId));
    if (!result.ok) {
      setError(result.error.message);
      setLoad((current) => (current === "ready" ? current : "failed"));
      return;
    }
    setRepos(result.repos);
    setLoad("ready");
  }, [projectId]);

  useEffect(() => {
    let live = true;
    void (async () => {
      setBusy(true);
      await refresh();
      if (live) setBusy(false);
    })();
    return () => {
      live = false;
    };
  }, [refresh]);

  const run = useCallback(
    async (
      action: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>,
    ): Promise<void> => {
      setError(null);
      setBusy(true);
      try {
        const result = await action();
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        await refresh();
      } catch (cause) {
        setError(messageOf(cause));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const handleAdd = useCallback((): void => {
    const value = url.trim();
    if (value.length === 0) {
      setError(tr("Paste a GitHub URL."));
      return;
    }
    void run(async () => {
      const result = await addProjectRepo(projectId, { url: value });
      if (result.ok) {
        setUrl("");
        setAdding(false);
      }
      return result;
    });
  }, [projectId, run, url]);

  const atCap = repos.length >= MAX_PROJECT_REPOS;

  return (
    <section data-testid="project-repos" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3">
          {tr("GitHub repositories ({count}/{MAX_PROJECT_REPOS})", {
            count: repos.length,
            MAX_PROJECT_REPOS,
          })}
        </SectionLabel>
        {owner ? (
          <button
            type="button"
            className={BUTTON_QUIET}
            aria-expanded={adding}
            disabled={busy || atCap}
            title={
              atCap
                ? tr("Maximum of {MAX_PROJECT_REPOS} repositories.", { MAX_PROJECT_REPOS })
                : undefined
            }
            onClick={() => setAdding((open) => !open)}
          >
            {adding ? tr("Cancel") : tr("Add")}
          </button>
        ) : null}
      </div>

      {load === "loading" ? <Skeleton label={tr("Loading the repositories")} /> : null}

      {load === "failed" ? (
        <ErrorState
          data-testid="project-repos-error"
          title={tr("Could not read the repositories.")}
          description={error ?? tr("Try again.")}
          action={
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                setError(null);
                void refresh();
              }}
            >
              {tr("Try again")}
            </button>
          }
        />
      ) : null}

      {load === "ready" && repos.length === 0 && !busy ? (
        <div className="space-y-1">
          <p className="text-text-muted text-sm">{tr("No linked repositories.")}</p>
          {owner ? (
            <p className="text-text-muted text-xs">
              {tr(
                "Link up to {MAX_PROJECT_REPOS} GitHub repositories; delegated tasks work in the primary one.",
                { MAX_PROJECT_REPOS },
              )}
            </p>
          ) : null}
        </div>
      ) : null}

      <ul className="divide-border/70 divide-y">
        {repos.map((repo) => (
          <li key={repo.id} data-testid="project-repo" className="flex items-center gap-3 py-2">
            <span className="text-teal mt-0.5 shrink-0">
              <GithubGlyph />
            </span>
            <a
              href={repo.repo_url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-text hover:text-teal focus-visible:ring-teal text-data min-w-0 flex-1 truncate rounded-[2px] font-mono outline-none focus-visible:ring-2"
            >
              {repo.repo_name}
            </a>
            {repo.ordinal === 1 ? (
              <span className="text-text-muted shrink-0 text-xs">{tr("primary")}</span>
            ) : null}
            {owner ? (
              <button
                type="button"
                className={cx(BUTTON_QUIET, "control-sm")}
                aria-label={tr("Remove {repo_name}", { repo_name: repo.repo_name })}
                disabled={busy}
                onClick={() => void run(() => deleteProjectRepo(repo.id))}
              >
                {tr("Remove")}
              </button>
            ) : null}
          </li>
        ))}
      </ul>

      {adding ? (
        <form
          aria-label={tr("New repository")}
          className="border-teal/50 space-y-2 border-l-2 pl-3"
          onSubmit={(event) => {
            event.preventDefault();
            handleAdd();
          }}
        >
          <input
            className={FIELD}
            type="url"
            aria-label={tr("GitHub repository URL")}
            placeholder={tr("https://github.com/owner/name")}
            value={url}
            maxLength={2048}
            onChange={(event) => setUrl(event.target.value)}
          />
          <button
            type="submit"
            className={BUTTON_PRIMARY}
            disabled={busy || url.trim().length === 0}
          >
            {tr("Add", undefined, "attach")}
          </button>
        </form>
      ) : null}

      {error === null || load === "failed" ? null : (
        <p
          role="alert"
          data-testid="project-repos-error"
          className="text-terracotta text-sm leading-relaxed"
        >
          {error}
        </p>
      )}
    </section>
  );
}
