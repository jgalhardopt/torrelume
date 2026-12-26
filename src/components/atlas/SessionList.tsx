"use client";

/**
 * The conversations torrelume opened with Atlas (only `torrelume · ` sessions, docs/02 §10).
 * A column on wide screens, a drawer on a phone (`AtlasChat` decides where it goes).
 */
import { tr } from "@/i18n/atlas";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx, FOCUS_RING } from "@/components/ui";
import type { AtlasSession } from "@/lib/atlas/chat-contract";
import { formatDateTime } from "@/lib/format";

export interface SessionListProps {
  readonly sessions: readonly AtlasSession[];
  readonly activeId: string | null;
  readonly state: "loading" | "ready" | "error";
  readonly hasMore: boolean;
  /** A turn is running: switching conversation would orphan it. */
  readonly locked: boolean;
  readonly onNew: () => void;
  readonly onSelect: (id: string) => void;
  readonly onRename: (session: AtlasSession) => void;
  readonly onDelete: (session: AtlasSession) => void;
  readonly onMore: () => void;
  readonly onRetry: () => void;
}

export function SessionList({
  sessions,
  activeId,
  state,
  hasMore,
  locked,
  onNew,
  onSelect,
  onRename,
  onDelete,
  onMore,
  onRetry,
}: SessionListProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="atlas-sessions">
      <button type="button" className={BUTTON_PRIMARY} onClick={onNew} disabled={locked}>
        {tr("New conversation")}
      </button>

      {state === "error" ? (
        <div role="alert" className="space-y-2">
          <p className="text-terracotta text-sm">{tr("Could not load the conversations.")}</p>
          <button type="button" className={BUTTON} onClick={onRetry}>
            {tr("Try again")}
          </button>
        </div>
      ) : null}

      {state === "loading" && sessions.length === 0 ? (
        <p className="text-text-muted text-sm">{tr("Loading…")}</p>
      ) : null}

      {state === "ready" && sessions.length === 0 ? (
        <p className="text-text-muted text-sm">{tr("No conversations yet.")}</p>
      ) : null}

      <ul
        className="-mx-1 min-h-0 flex-1 space-y-1 overflow-y-auto px-1"
        aria-label={tr("Conversations")}
      >
        {sessions.map((session) => {
          const active = session.id === activeId;
          const when = session.updated_at ?? session.created_at;
          return (
            <li
              key={session.id}
              className={cx(
                "group flex items-center gap-1 rounded-[var(--radius-control)] border",
                active ? "border-teal/40 bg-teal/5" : "hover:bg-surface border-transparent",
              )}
            >
              <button
                type="button"
                onClick={() => onSelect(session.id)}
                disabled={locked && !active}
                aria-current={active ? "true" : undefined}
                className={cx(
                  "tap-target flex min-w-0 flex-1 flex-col items-start rounded-[var(--radius-control)] px-2 py-1.5 text-left disabled:opacity-50",
                  FOCUS_RING,
                )}
              >
                <span className={cx("w-full truncate text-sm", active ? "text-teal" : "text-text")}>
                  {session.title}
                </span>
                {when === null ? null : (
                  <span className="text-text-muted text-xs tabular-nums">
                    {formatDateTime(when)}
                  </span>
                )}
              </button>
              <button
                type="button"
                className={cx(BUTTON_QUIET, "px-2")}
                aria-label={tr("Rename “{title}”", { title: session.title })}
                title={tr("Rename")}
                disabled={locked}
                onClick={() => onRename(session)}
              >
                <span aria-hidden="true">✎</span>
              </button>
              <button
                type="button"
                className={cx(BUTTON_QUIET, "hover:text-terracotta px-2")}
                aria-label={tr("Delete “{title}”", { title: session.title })}
                title={tr("Delete")}
                disabled={locked}
                onClick={() => onDelete(session)}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          );
        })}
      </ul>

      {hasMore ? (
        <button type="button" className={BUTTON_QUIET} onClick={onMore}>
          {tr("Show more")}
        </button>
      ) : null}
    </div>
  );
}
