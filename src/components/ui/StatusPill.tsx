import {
  statusMeta,
  type StatusKind,
  type StatusKinds,
  type StatusTone,
} from "@/lib/format/status";

import { cx } from "./cx";

/**
 * The pill, and pills are for status only. Creator, assignee, scope and
 * counts are plain text (`MetaText`). One table (`@/lib/format/status`) gives every status of
 * every kind — task, approval, API key, mandate, agent work, service heartbeat, project, share
 * link, sentinel severity, Atlas verdict — its pt-PT word and its brand tone.
 *
 * Round (a filter chip is a control and has the control radius), 20 px high, 12 px sans,
 * sentence case, never wraps. Cancelled work is struck through as well as muted.
 *
 *   <StatusPill kind="task" status={task.status} />
 *   <StatusPill kind="key" status={apiKeyState(key)} />
 */
export const PILL_TONE: Readonly<Record<StatusTone, string>> = {
  teal: "border-teal/40 bg-teal/10 text-teal",
  orange: "border-orange/50 bg-orange/10 text-orange",
  terracotta: "border-terracotta/50 bg-terracotta/10 text-terracotta",
  muted: "border-border text-text-muted",
};

type PillProps<K extends StatusKind> = {
  readonly kind: K;
  readonly status: StatusKinds[K];
  /** Override the word (rare: a status whose meaning the context narrows). */
  readonly label?: string;
  readonly title?: string;
  readonly className?: string;
};

export type StatusPillProps = { [K in StatusKind]: PillProps<K> }[StatusKind];

export function StatusPill({ kind, status, label, title, className }: StatusPillProps) {
  const meta = statusMeta(kind, status as never);
  return (
    <span
      data-status={status}
      data-tone={meta.tone}
      title={title}
      className={cx(
        "inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        PILL_TONE[meta.tone],
        meta.struck && "line-through decoration-1",
        className,
      )}
    >
      {label ?? meta.label}
    </span>
  );
}
