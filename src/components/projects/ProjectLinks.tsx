"use client";

/**
 * The "Ligações" section of a project's slide-over (ADR-0008 §3).
 *
 * Related repos and websites, ordered by `sort_order`. Reordering is two buttons rather than a
 * drag: the slide-over already lives inside a pannable React Flow canvas, and a drag that
 * starts here and escapes the panel is a canvas pan — the arrows are also the only version of
 * this that works with a keyboard.
 *
 * A `github` link can carry cached metadata (`project_links.meta`, refreshed at most hourly by
 * `refreshGithubMeta`). It is explicitly "never authoritative" (docs/01 §9.3): when it is
 * missing, stale or the fetch failed, the row simply renders without the extra line.
 *
 * The GitHub mark is drawn inline because CSP is `default-src 'self'` plus Supabase — a
 * third-party icon or favicon host would be blocked, so every glyph here is local SVG.
 *
 * Rows divided by a rule, not boxed; the actions sit under the name so the name
 * keeps the width of the column; loading, failed and empty are three different states.
 */
import { tr } from "@/i18n/work";
import { useAccess, useIsOwner } from "@/components/people/viewer-context";
import { useCallback, useEffect, useState } from "react";
import {
  addProjectLink,
  deleteProjectLink,
  listProjectLinks,
  refreshGithubMeta,
  reorderProjectLinks,
  updateProjectLink,
  type ProjectLinkRow,
} from "@/actions/links";
import { hostnameOf, isHttpsUrl, metaOf } from "@/lib/attachments";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  ErrorState,
  FIELD,
  MetaGroup,
  SectionLabel,
  Skeleton,
} from "@/components/ui";
import { formatRelative } from "@/lib/format";
import { safeAction } from "@/lib/safe-action";

/** A row action: the quiet kit button at the dense height (32 px, 44 under a finger). */
const ROW_ACTION = cx(BUTTON_QUIET, "control-sm");

export type ProjectLinksProps = {
  readonly projectId: string;
};

const messageOf = (cause: unknown): string =>
  cause instanceof Error && cause.message.length > 0 ? cause.message : tr("Link error.");

/** The GitHub mark, 16 px, `currentColor`. Inline so nothing is fetched cross-origin. */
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

/** A globe for anything that is not a repo. Same 14 px box, same `currentColor`. */
function GlobeGlyph() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
    >
      <circle cx="8" cy="8" r="6.5" />
      <ellipse cx="8" cy="8" rx="3" ry="6.5" />
      <path d="M1.8 6h12.4M1.8 10h12.4" />
    </svg>
  );
}

export function ProjectLinks({ projectId }: ProjectLinksProps) {
  const [links, setLinks] = useState<readonly ProjectLinkRow[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const owner = useIsOwner();
  const mayWrite = useAccess(projectId).docs === "write";
  const [editing, setEditing] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  /** A failed read is not "no links". */
  const [load, setLoad] = useState<"loading" | "ready" | "failed">("loading");

  const refresh = useCallback(async (): Promise<void> => {
    const result = await safeAction(() => listProjectLinks(projectId));
    if (!result.ok) {
      setError(result.error.message);
      setLoad((current) => (current === "ready" ? current : "failed"));
      return;
    }
    setLinks(result.links);
    setLoad("ready");
  }, [projectId]);

  useEffect(() => {
    let live = true;
    // Wrapped rather than called straight from the effect body: a synchronous setState there
    // is a cascading render (`react-hooks/set-state-in-effect`).
    void (async () => {
      setBusy(true);
      await refresh();
      if (live) setBusy(false);
    })();
    return () => {
      live = false;
    };
  }, [refresh]);

  /** Every mutation is the same shape: run it, surface its message, reload. */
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
    if (!isHttpsUrl(value)) {
      setError(tr("Only https:// links.", undefined, "link"));
      return;
    }
    const trimmed = label.trim();
    void run(async () => {
      const result = await addProjectLink(projectId, {
        url: value,
        ...(trimmed.length > 0 ? { label: trimmed } : {}),
      });
      if (result.ok) {
        setUrl("");
        setLabel("");
        setAdding(false);
      }
      return result;
    });
  }, [label, projectId, run, url]);

  const move = useCallback(
    (index: number, delta: number): void => {
      const next = [...links];
      const target = index + delta;
      const a = next[index];
      const b = next[target];
      if (a === undefined || b === undefined) return;
      next[index] = b;
      next[target] = a;
      setLinks(next);
      void run(() =>
        reorderProjectLinks(
          projectId,
          next.map((link) => link.id),
        ),
      );
    },
    [links, projectId, run],
  );

  const now = new Date();

  return (
    <section data-testid="project-links" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3">{tr("Links ({count})", { count: links.length })}</SectionLabel>
        {mayWrite ? (
          <button
            type="button"
            className={BUTTON_QUIET}
            aria-expanded={adding}
            disabled={busy}
            onClick={() => setAdding((open) => !open)}
          >
            {adding ? tr("Cancel") : tr("Add")}
          </button>
        ) : null}
      </div>

      {load === "loading" ? <Skeleton lines={2} label={tr("Loading the links")} /> : null}

      {load === "failed" ? (
        <ErrorState
          data-testid="project-links-error"
          title={tr("Could not read the links.")}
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

      {load === "ready" && links.length === 0 && !busy ? (
        <p className="text-text-muted text-sm">
          {mayWrite
            ? tr("No links. Add this project's website, repository or a document with Add.")
            : tr("No links.")}
        </p>
      ) : null}

      {links.length === 0 ? null : (
        <ul className="divide-border/70 divide-y">
          {links.map((link, index) => {
            const meta = link.kind === "github" ? metaOf(link.meta) : null;
            const host = hostnameOf(link.url);
            const name = (link.label ?? "").trim().length > 0 ? (link.label ?? "") : host;

            return (
              <li key={link.id} data-testid="project-link" className="flex items-start gap-3 py-2">
                <span className="text-teal mt-1 shrink-0">
                  {link.kind === "github" ? <GithubGlyph /> : <GlobeGlyph />}
                </span>

                <div className="min-w-0 flex-1">
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-text hover:text-teal focus-visible:ring-teal text-data block rounded-[2px] font-medium wrap-anywhere outline-none focus-visible:ring-2"
                  >
                    {name}
                  </a>
                  <span className="text-text-muted block truncate text-xs">{host}</span>

                  {meta === null ? null : (
                    <div data-testid="project-link-meta">
                      <MetaGroup className="text-xs">
                        <span className="tabular-nums">★ {meta.stars ?? 0}</span>
                        {meta.pushed_at === null ? null : (
                          <span>
                            {tr("updated {pushed_at}", {
                              pushed_at: formatRelative(meta.pushed_at, now),
                            })}
                          </span>
                        )}
                      </MetaGroup>
                    </div>
                  )}

                  {editing === link.id ? (
                    <form
                      aria-label={tr("Edit label")}
                      className="mt-2 flex gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const value = editLabel.trim();
                        setEditing(null);
                        void run(() =>
                          updateProjectLink(link.id, { label: value.length > 0 ? value : null }),
                        );
                      }}
                    >
                      <input
                        className={FIELD}
                        aria-label={tr("Tag")}
                        value={editLabel}
                        maxLength={120}
                        // Focus lands on the field and Esc cancels the rename; the
                        // "Editar" click used to leave the user typing blind and stuck.
                        autoFocus
                        onKeyDown={(event) => {
                          if (event.key === "Escape") setEditing(null);
                        }}
                        onChange={(event) => setEditLabel(event.target.value)}
                      />
                      <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
                        {tr("Save")}
                      </button>
                    </form>
                  ) : null}

                  {/* The actions sit under the name, so the name keeps the column's width. */}
                  {mayWrite ? (
                    <div className="-ml-2 mt-1 flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={tr("Move {name} up", { name })}
                        disabled={busy || index === 0}
                        onClick={() => move(index, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={tr("Move {name} down", { name })}
                        disabled={busy || index === links.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        ↓
                      </button>
                      {link.kind === "github" && owner ? (
                        <button
                          type="button"
                          className={ROW_ACTION}
                          aria-label={tr("Refresh data for {name}", { name })}
                          disabled={busy}
                          onClick={() => void run(() => refreshGithubMeta(link.id))}
                        >
                          ↻
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={tr("Edit {name}", { name })}
                        disabled={busy}
                        onClick={() => {
                          setEditing((current) => (current === link.id ? null : link.id));
                          setEditLabel(link.label ?? "");
                        }}
                      >
                        {tr("Edit")}
                      </button>
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={tr("Remove {name}", { name })}
                        disabled={busy}
                        onClick={() => void run(() => deleteProjectLink(link.id))}
                      >
                        {tr("Remove")}
                      </button>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {adding ? (
        <form
          aria-label={tr("New link")}
          className="border-teal/50 space-y-2 border-l-2 pl-3"
          onSubmit={(event) => {
            event.preventDefault();
            handleAdd();
          }}
        >
          <input
            className={FIELD}
            type="url"
            aria-label={tr("Link URL")}
            placeholder="https://github.com/…"
            value={url}
            maxLength={2048}
            onChange={(event) => setUrl(event.target.value)}
          />
          <input
            className={FIELD}
            aria-label={tr("Link label (optional)")}
            placeholder={tr("Label (optional)")}
            value={label}
            maxLength={120}
            onChange={(event) => setLabel(event.target.value)}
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
          data-testid="project-links-error"
          className="text-terracotta text-sm leading-relaxed"
        >
          {error}
        </p>
      )}
    </section>
  );
}
