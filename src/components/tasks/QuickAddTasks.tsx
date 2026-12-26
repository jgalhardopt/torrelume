"use client";

/**
 * The multi-add composer: several tasks added to one project in one go.
 *
 * Two ways in, one panel, because there are two ways people actually arrive with a batch:
 *
 *  - **List** — a textarea, one task per line. This is the paste path: a list already exists in
 *    a message, an e-mail or a meeting note, and the fastest thing torrelume can do is accept it
 *    verbatim. A line is a title; a handful of optional marks make it more than that (below).
 *  - **One by one** — one input that keeps focus. This is the thinking path: type, Enter, type,
 *    Enter. Backspace on an empty field removes the last chip, the convention every tag field
 *    has taught, so a mistake costs one key.
 *
 * Both modes end in the same `createTasks` batch: N tasks, one round trip, one revalidation.
 *
 * ## Line syntax
 * ```
 * !! urgent           !  high            ~  low            (prefix, default: medium)
 * @name               assignee, matched case-insensitively against the project's agents
 * #hitl               is_ai_blocker — a human has to unblock it
 * 2026-09-30          deadline (end of that day)
 * ```
 * Prefixes lead, the other three trail in any order. `parseQuickTasks` is a pure function, so
 * the preview under the textarea is the same parse the button submits — there is no second
 * interpretation of the text anywhere.
 *
 * Deliberate: an `@name` that matches no agent is **kept in the title**. Silently dropping a word
 * because it started with `@` would lose information, and "@client" is a perfectly good thing to
 * write in a title.
 */
import { tr } from "@/i18n/work";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { PriorityDot } from "@/components/tasks/PriorityDot";
import { fromLocalInput } from "@/components/slide-over/datetime";
import type { AgentOption } from "@/components/slide-over/types";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx, FIELD, FIELD_LABEL } from "@/components/ui";
import { formatDateShort } from "@/lib/format";
import type { TaskRow } from "@/lib/tasks/sort";

type Priority = TaskRow["priority"];

export interface QuickTaskDraft {
  readonly title: string;
  readonly priority: Priority;
  readonly assignee_id: string | null;
  /** The agent's display name, for the preview only. */
  readonly assignee_name: string | null;
  readonly is_ai_blocker: boolean;
  /** ISO-8601, end of the written day in the instance's zone. */
  readonly deadline_at: string | null;
}

/** `check (char_length(title) between 1 and 200)` — trimmed here so a long line still submits. */
const TITLE_MAX = 200;

const DATE_TOKEN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `2026-09-30` → that day at 23:59 in the instance's zone. An impossible date (2026-02-31) is not a
 * date token at all.
 */
function parseDeadline(token: string): string | null {
  return DATE_TOKEN.test(token) ? fromLocalInput(`${token}T23:59`) : null;
}

function priorityPrefix(line: string): { priority: Priority; rest: string } {
  if (line.startsWith("!!")) return { priority: "urgent", rest: line.slice(2) };
  if (line.startsWith("!")) return { priority: "high", rest: line.slice(1) };
  if (line.startsWith("~")) return { priority: "low", rest: line.slice(1) };
  return { priority: "medium", rest: line };
}

/** One line → one draft, or `null` when nothing but marks was written. */
export function parseQuickTask(
  line: string,
  agents: readonly AgentOption[] = [],
): QuickTaskDraft | null {
  const { priority, rest } = priorityPrefix(line.trim());

  let words = rest
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  let assigneeId: string | null = null;
  let assigneeName: string | null = null;
  let hitl = false;
  let deadline: string | null = null;

  // Trailing marks, in any order, until a word is just a word.
  while (words.length > 0) {
    const last = words[words.length - 1] ?? "";

    if (last.toLowerCase() === "#hitl") {
      hitl = true;
      words = words.slice(0, -1);
      continue;
    }

    const parsedDate = parseDeadline(last);
    if (parsedDate !== null) {
      deadline = parsedDate;
      words = words.slice(0, -1);
      continue;
    }

    if (last.startsWith("@") && last.length > 1) {
      const wanted = last.slice(1).toLowerCase();
      const agent = agents.find(
        (candidate) =>
          candidate.name.toLowerCase() === wanted || candidate.slug.toLowerCase() === wanted,
      );
      // An unknown handle stays in the title — see the module header.
      if (agent === undefined) break;
      assigneeId = agent.id;
      assigneeName = agent.name;
      words = words.slice(0, -1);
      continue;
    }

    break;
  }

  const title = words.join(" ").trim().slice(0, TITLE_MAX);
  if (title.length === 0) return null;

  return {
    title,
    priority,
    assignee_id: assigneeId,
    assignee_name: assigneeName,
    is_ai_blocker: hitl,
    deadline_at: deadline,
  };
}

/** Every non-empty line of `text`, parsed in order. Pure — the preview and the submit share it. */
export function parseQuickTasks(
  text: string,
  agents: readonly AgentOption[] = [],
): QuickTaskDraft[] {
  return text
    .split(/\r?\n/)
    .map((line) => parseQuickTask(line, agents))
    .filter((draft): draft is QuickTaskDraft => draft !== null);
}

/* -------------------------------------------------------------------------- */
/* component                                                                   */
/* -------------------------------------------------------------------------- */

export type QuickAddResult = { ok: true } | { ok: false; error: { message: string } };

export interface QuickAddTasksProps {
  readonly agents: readonly AgentOption[];
  readonly pending?: boolean;
  /** The panel's batch write; it owns the optimistic rows and the Server Action. */
  readonly onSubmit: (drafts: readonly QuickTaskDraft[]) => Promise<QuickAddResult>;
  readonly onClose: () => void;
}

type Mode = "list" | "one";

/**
 * The multi-add box grows with its content instead of a fixed 7rem pane. `scrollHeight`
 * needs a layout engine, so this is a no-op in jsdom (the test mocks it); `MAX_TEXTAREA_PX` keeps a
 * 200-line paste from pushing the submit button off-screen.
 */
const MAX_TEXTAREA_PX = 480;

function DraftRow({ draft }: { draft: QuickTaskDraft }) {
  return (
    <li className="text-data flex items-center gap-3" data-testid="quick-add-preview-item">
      <PriorityDot priority={draft.priority} />
      <span className="text-text min-w-0 flex-1 wrap-anywhere">{draft.title}</span>
      {draft.assignee_name === null ? null : (
        <span className="text-text-muted shrink-0 text-xs">
          {tr("for {assignee_name}", { assignee_name: draft.assignee_name })}
        </span>
      )}
      {draft.is_ai_blocker ? (
        <span className="text-terracotta shrink-0 text-xs font-medium">HITL</span>
      ) : null}
      {draft.deadline_at === null ? null : (
        <time
          dateTime={draft.deadline_at}
          className="text-text-muted shrink-0 text-xs tabular-nums"
        >
          {formatDateShort(draft.deadline_at, new Date())}
        </time>
      )}
    </li>
  );
}

export function QuickAddTasks({ agents, pending = false, onSubmit, onClose }: QuickAddTasksProps) {
  const [mode, setMode] = useState<Mode>("list");
  const [text, setText] = useState("");
  const [line, setLine] = useState("");
  const [chips, setChips] = useState<readonly QuickTaskDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Size the textarea to its content (and back down when lines are removed).
  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_TEXTAREA_PX)}px`;
  }, [text, mode]);

  const listDrafts = useMemo(() => parseQuickTasks(text, agents), [agents, text]);
  const drafts = mode === "list" ? listDrafts : chips;
  const busy = pending || saving;

  function addChip(): void {
    const draft = parseQuickTask(line, agents);
    if (draft === null) return;
    setChips((current) => [...current, draft]);
    setLine("");
    inputRef.current?.focus();
  }

  function handleLineKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") {
      event.preventDefault();
      addChip();
      return;
    }
    if (event.key === "Backspace" && line.length === 0 && chips.length > 0) {
      event.preventDefault();
      setChips((current) => current.slice(0, -1));
    }
  }

  async function submit(): Promise<void> {
    if (busy) return;
    // "Uma a uma": a line typed but not yet Entered is folded into the batch instead
    // of being silently ignored while it still stares back at the user.
    const pendingLine =
      mode === "one" && line.trim().length > 0 ? parseQuickTask(line, agents) : null;
    const finalDrafts = pendingLine === null ? drafts : [...drafts, pendingLine];
    if (finalDrafts.length === 0) return;
    setError(null);
    setSaving(true);
    const result = await onSubmit(finalDrafts);
    setSaving(false);

    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    // Emptied, not closed: the button keeps adding.
    setText("");
    setChips([]);
    setLine("");
  }

  return (
    // A form inside the panel, marked by a Teal rail rather than a card of
    // its own (one level of card).
    <div data-testid="quick-add-tasks" className="border-teal/50 space-y-3 border-l-2 pl-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={tr("Mode")} className="flex gap-2">
          <button
            type="button"
            className={mode === "list" ? BUTTON_PRIMARY : BUTTON}
            aria-pressed={mode === "list"}
            onClick={() => setMode("list")}
          >
            {tr("List")}
          </button>
          <button
            type="button"
            className={mode === "one" ? BUTTON_PRIMARY : BUTTON}
            aria-pressed={mode === "one"}
            onClick={() => setMode("one")}
          >
            {tr("One by one")}
          </button>
        </div>
        <button type="button" className={cx(BUTTON_QUIET, "ml-auto")} onClick={onClose}>
          {tr("Close")}
        </button>
      </div>

      {mode === "list" ? (
        <div>
          <label className={FIELD_LABEL} htmlFor="quick-add-list">
            {tr("One task per line")}
          </label>
          <textarea
            id="quick-add-list"
            ref={textareaRef}
            data-testid="quick-add-textarea"
            className={cx(FIELD, "max-h-[45vh] min-h-28 resize-none overflow-y-auto")}
            value={text}
            autoFocus
            placeholder={tr(
              "!! Review contract @dev 2026-09-30\nSchedule meeting #hitl\n~ Clean up backlog",
            )}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
      ) : (
        <div>
          <label className={FIELD_LABEL} htmlFor="quick-add-one">
            {tr("Type and press Enter")}
          </label>
          <input
            id="quick-add-one"
            ref={inputRef}
            data-testid="quick-add-input"
            className={FIELD}
            value={line}
            autoFocus
            autoComplete="off"
            maxLength={TITLE_MAX + 60}
            placeholder={tr("! Prepare demo @dev")}
            onChange={(event) => setLine(event.target.value)}
            onKeyDown={handleLineKeyDown}
          />
        </div>
      )}

      {/* The line syntax, one mark per item (no " · " string; the marks are code, so mono). */}
      <ul
        aria-label={tr("Line markers")}
        className="text-text-muted flex flex-wrap gap-x-4 gap-y-1 text-xs"
      >
        <li>
          <code className="text-terracotta font-mono">!!</code> {tr("urgent")}
        </li>
        <li>
          <code className="text-orange font-mono">!</code> {tr("high")}
        </li>
        <li>
          <code className="text-teal font-mono">~</code> {tr("low")}
        </li>
        <li>
          <code className="font-mono">{tr("@name")}</code> {tr("assignee")}
        </li>
        <li>
          <code className="font-mono">#hitl</code> {tr("waiting for you")}
        </li>
        <li>
          <code className="font-mono">{tr("YYYY-MM-DD")}</code> {tr("deadline")}
        </li>
      </ul>

      {drafts.length === 0 ? null : (
        <ul className="space-y-1.5" data-testid="quick-add-preview">
          {drafts.map((draft, index) => (
            <DraftRow key={`${draft.title}-${index}`} draft={draft} />
          ))}
        </ul>
      )}

      {error === null ? null : (
        <p role="alert" className="text-terracotta text-xs">
          {error}
        </p>
      )}

      <button
        type="button"
        data-testid="quick-add-submit"
        className={cx(BUTTON_PRIMARY, "w-full")}
        disabled={busy || drafts.length === 0}
        onClick={() => void submit()}
      >
        {busy
          ? tr("Creating…")
          : drafts.length === 1
            ? tr("Create {count} task", { count: drafts.length })
            : tr("Create {count} tasks", { count: drafts.length })}
      </button>
    </div>
  );
}
