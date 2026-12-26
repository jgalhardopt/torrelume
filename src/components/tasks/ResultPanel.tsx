"use client";

/**
 * Renders `tasks.result_md` in the slide-over (docs/03-DESIGN-SYSTEM.md §3–4,
 * docs/01-DATA-MODEL.md: "result_md — what the agent delivered").
 *
 * Reuses the safe Markdown renderer from `src/lib/markdown` — `result_md` is agent-written,
 * i.e. the same untrusted-ish input `description_md` already is, so it gets the same
 * no-`dangerouslySetInnerHTML` guarantee rather than a second renderer.
 */
import { tr } from "@/i18n/work";
import { useState } from "react";
import { BUTTON_QUIET, cx, MetaGroup, SectionLabel } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { Markdown } from "@/lib/markdown";

/**
 * Where the agent runtime shows one of its tasks, e.g. `https://kanban.example.com/tasks/`; the
 * task's `external_ref` is added at the end. Unset (the default) means no link: the id alone would
 * not lead anywhere, and no other host may ever be the default.
 */
const kanbanBase = (): string | null => {
  const value = process.env.NEXT_PUBLIC_KANBAN_TASK_URL?.trim() ?? "";
  return /^https?:\/\/\S+$/i.test(value) ? `${value.replace(/\/+$/, "")}/` : null;
};

/** A bare id/slug — letters, digits, `-`/`_`. Rejects anything that already looks like a URL. */
const KANBAN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;

function kanbanUrl(externalRef: string | null): string | null {
  const base = kanbanBase();
  if (externalRef === null || base === null) return null;
  const trimmed = externalRef.trim();
  return KANBAN_ID_PATTERN.test(trimmed) ? `${base}${trimmed}` : null;
}

/** Above this many lines, the panel collapses to a preview with a "show all" toggle. */
const COLLAPSE_LINE_THRESHOLD = 40;
const COLLAPSED_PREVIEW_LINES = 12;

const COPIED_RESET_MS = 1_500;

export interface ResultPanelProps {
  resultMd: string | null;
  completedAt?: string | null;
  externalRef?: string | null;
  className?: string;
}

export function ResultPanel({
  resultMd,
  completedAt = null,
  externalRef = null,
  className,
}: ResultPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const trimmed = (resultMd ?? "").trim();
  const hasResult = trimmed.length > 0;
  const lines = hasResult ? trimmed.split("\n") : [];
  const isLong = lines.length > COLLAPSE_LINE_THRESHOLD;
  const visibleSource =
    isLong && !expanded ? lines.slice(0, COLLAPSED_PREVIEW_LINES).join("\n") : trimmed;

  const kanban = kanbanUrl(externalRef);
  const completedLabel =
    completedAt !== null && !Number.isNaN(Date.parse(completedAt))
      ? formatDateTime(completedAt)
      : null;

  async function handleCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopied(true);
      window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
    } catch {
      // Clipboard access can be denied (permissions, insecure context) — the button just
      // stays silent rather than throwing an error into the slide-over.
    }
  }

  // A section of the task detail, not a card inside it: a label, the
  // text and its meta, separated from its neighbours by the detail's own dividers.
  return (
    <section
      data-testid="result-panel"
      aria-label={tr("Result")}
      className={cx("space-y-2", className)}
    >
      <header className="flex items-center justify-between gap-2">
        <SectionLabel as="h4">{tr("Result")}</SectionLabel>
        {hasResult ? (
          <button type="button" className={BUTTON_QUIET} onClick={() => void handleCopy()}>
            {copied ? tr("Copied") : tr("Copy")}
          </button>
        ) : null}
      </header>

      {hasResult ? (
        <>
          <Markdown source={visibleSource} />

          {isLong ? (
            <button
              type="button"
              className={BUTTON_QUIET}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? tr("Show less") : tr("Show all ({count} lines)", { count: lines.length })}
            </button>
          ) : null}

          {completedLabel !== null || kanban !== null ? (
            <MetaGroup className="text-xs">
              {completedLabel !== null && completedAt !== null ? (
                <time
                  dateTime={completedAt}
                  data-testid="result-panel-timestamp"
                  className="tabular-nums"
                >
                  {tr("Delivered {completedLabel}", { completedLabel })}
                </time>
              ) : null}
              {kanban !== null ? (
                <a
                  href={kanban}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-teal font-mono underline underline-offset-2"
                  data-testid="result-panel-external-ref"
                >
                  {externalRef}
                </a>
              ) : null}
            </MetaGroup>
          ) : null}
        </>
      ) : (
        <p data-testid="result-panel-empty" className="text-text-muted text-sm">
          {tr("No result yet. When the agent finishes, what it delivered shows up here.")}
        </p>
      )}
    </section>
  );
}
