"use client";

/**
 * Put one project under boards, and create a board without leaving the panel.
 *
 * Mounted by the slide-over (`<BoardPicker projectId={…} boards={snapshot.boards}
 * boardProjects={snapshot.boardProjects} />`), so the rows always come from the live snapshot and
 * a board created here appears on the canvas over Realtime rather than after a refetch.
 *
 * This is `TagPicker` with `setProjectBoards` in place of `setProjectTags`: the same optimistic
 * override (the whole desired set goes to the server, which diffs it), the same "retire the
 * override as soon as the snapshot agrees" rule, the same restore-and-explain on a rejection.
 * The difference is the vocabulary — a project *belongs to* a board, it *wears* a tag — so the
 * chips read as group membership.
 */
import { tr } from "@/i18n/canvas";
import { useMemo, useState, useTransition } from "react";
import { createBoard, setProjectBoards } from "@/actions/boards";
import { BUTTON, BUTTON_PRIMARY, cx, FIELD, SectionLabel } from "@/components/ui";
import {
  TAG_CHIP_CLASS,
  TAG_COLOURS,
  TAG_COLOUR_LABEL,
  tagColour,
} from "@/components/tags/tag-colour";
import type { TagColour } from "@/components/tags/tag-colour";
import type { BoardProjectRow, BoardRow } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import { BOARD_CHIP_BASE } from "./BoardChip";

export type BoardPickerProps = {
  readonly projectId: string;
  readonly boards: readonly BoardRow[];
  readonly boardProjects: readonly BoardProjectRow[];
};

const OFF = "border-border text-text-muted hover:text-text";

export function BoardPicker({ projectId, boards, boardProjects }: BoardPickerProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [override, setOverride] = useState<ReadonlySet<string> | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftColour, setDraftColour] = useState<TagColour>("teal");

  const serverIds = useMemo(
    () =>
      new Set(
        boardProjects.filter((link) => link.project_id === projectId).map((link) => link.board_id),
      ),
    [boardProjects, projectId],
  );

  // The override is dropped the moment the server agrees, so a stale one can never pin a chip.
  const sameAsServer =
    override !== null &&
    override.size === serverIds.size &&
    [...override].every((id) => serverIds.has(id));
  if (sameAsServer) setOverride(null);

  const assigned = override ?? serverIds;

  const commit = (next: ReadonlySet<string>): void => {
    setOverride(next);
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => setProjectBoards(projectId, [...next]));
      if (!result.ok) {
        setOverride(null);
        setError(result.error.message);
      }
    });
  };

  const toggle = (boardId: string): void => {
    const next = new Set(assigned);
    if (!next.delete(boardId)) next.add(boardId);
    commit(next);
  };

  const create = (): void => {
    const title = draftTitle.trim();
    if (title.length === 0) return;
    setError(null);

    startTransition(async () => {
      const created = await safeAction(() => createBoard({ title, colour: draftColour }));
      if (!created.ok) {
        setError(created.error.message);
        return;
      }
      setDraftTitle("");
      const next = new Set(assigned);
      next.add(created.id);
      setOverride(next);
      const linked = await safeAction(() => setProjectBoards(projectId, [...next]));
      if (!linked.ok) {
        setOverride(null);
        setError(linked.error.message);
      }
    });
  };

  return (
    <section data-testid="board-picker" aria-busy={pending}>
      <SectionLabel as="h3" id="board-picker-label" className="mb-2">
        {tr("Boards")}
      </SectionLabel>

      <div role="group" aria-labelledby="board-picker-label" className="flex flex-wrap gap-2">
        {boards.length === 0 ? (
          <p className="text-text-muted text-sm">
            {tr("No boards yet. Create the first one below; boards group projects on the canvas.")}
          </p>
        ) : null}

        {boards.map((board) => {
          const on = assigned.has(board.id);
          return (
            <button
              key={board.id}
              type="button"
              aria-pressed={on}
              disabled={pending}
              onClick={() => toggle(board.id)}
              // The TagPicker recipe: 32 px, 44 px under a finger
              // (`control-sm`); on = filled with a check mark, off = outlined.
              className={cx(
                BOARD_CHIP_BASE,
                "control-sm focus-visible:ring-teal cursor-pointer whitespace-nowrap outline-none transition-colors focus-visible:ring-2 disabled:opacity-50",
                on ? TAG_CHIP_CLASS[tagColour(board.colour)] : OFF,
              )}
            >
              {on ? <span aria-hidden="true">✓</span> : null}
              {board.title}
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="board-picker-title">
          {tr("New board")}
        </label>
        <input
          id="board-picker-title"
          value={draftTitle}
          maxLength={80}
          placeholder={tr("New board…")}
          disabled={pending}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            create();
          }}
          className={cx(FIELD, "min-w-0 flex-1")}
        />

        <label className="sr-only" htmlFor="board-picker-colour">
          {tr("Color of the new board")}
        </label>
        <select
          id="board-picker-colour"
          value={draftColour}
          disabled={pending}
          onChange={(event) => setDraftColour(event.target.value as TagColour)}
          className={cx(FIELD, "max-w-max")}
        >
          {TAG_COLOURS.map((colour) => (
            <option key={colour} value={colour}>
              {TAG_COLOUR_LABEL[colour]}
            </option>
          ))}
        </select>

        <button
          type="button"
          disabled={pending || draftTitle.trim().length === 0}
          onClick={create}
          className={draftTitle.trim().length === 0 ? BUTTON : BUTTON_PRIMARY}
        >
          {tr("Create")}
        </button>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-terracotta mt-2 text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
