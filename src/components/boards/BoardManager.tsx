"use client";

/**
 * The one place a board is renamed, recoloured or deleted (/settings).
 *
 * `TagManager` for boards, with one addition: the member count is the only warning a delete
 * gets, because `board_projects` cascades (docs/01 §9.7) and removing a board silently ungroups
 * every project under it at once. The delete is therefore two-step — the button arms, a second
 * click confirms — and only the confirmation wears `--color-danger` (docs/03 §1).
 *
 * The slug is not editable: it is the handle in `?board=<slug>`, and rewriting it would break
 * links already shared (see `updateBoard` in `src/actions/boards.ts`).
 */
import { tr } from "@/i18n/canvas";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteBoard, updateBoard } from "@/actions/boards";
import { BUTTON, BUTTON_DANGER, BUTTON_QUIET, EmptyState, FIELD } from "@/components/ui";
import { TAG_COLOURS, TAG_COLOUR_LABEL, type TagColour } from "@/components/tags/tag-colour";
import type { BoardProjectRow, BoardRow } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import { BoardChip } from "./BoardChip";

export type BoardManagerProps = {
  readonly boards: readonly BoardRow[];
  readonly boardProjects: readonly BoardProjectRow[];
};

export function BoardManager({ boards, boardProjects }: BoardManagerProps) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [, startTransition] = useTransition();

  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const link of boardProjects) {
      counts.set(link.board_id, (counts.get(link.board_id) ?? 0) + 1);
    }
    return counts;
  }, [boardProjects]);

  const run = (
    boardId: string,
    work: () => Promise<{ ok: boolean; error?: { message: string } }>,
  ) => {
    setBusyId(boardId);
    setError(null);
    startTransition(async () => {
      const result = await safeAction(work);
      setBusyId(null);
      if (!result.ok) {
        setError(result.error?.message ?? tr("Could not save the board."));
        return;
      }
      // Same as TagManager: without a refresh the colour select snapped back to the
      // old value and a deleted row stayed on screen.
      setDrafts((current) => {
        const next = { ...current };
        delete next[boardId];
        return next;
      });
      router.refresh();
    });
  };

  const rename = (board: BoardRow): void => {
    const title = (drafts[board.id] ?? board.title).trim();
    if (title.length === 0 || title === board.title) return;
    run(board.id, () => updateBoard(board.id, { title }));
  };

  return (
    // The section recipe the rest of Definições uses (and `TagManager`), in
    // pt-PT: "Quadros", not a bare "Boards" label outside any panel.
    <section data-testid="board-manager" className="panel rounded-panel p-4 sm:p-6">
      <h2 className="text-text text-base font-semibold">{tr("Boards")}</h2>
      <p className="text-text-muted mt-1 max-w-prose text-sm leading-relaxed">
        {tr(
          "Boards group projects on the canvas. Deleting a board ungroups all the projects in it.",
        )}
      </p>

      {boards.length === 0 ? (
        <EmptyState
          title={tr("No boards yet")}
          description={tr(
            "Create the first one on the canvas, in the New menu, or in a project's panel.",
          )}
        />
      ) : null}

      <ul className="mt-4 flex flex-col gap-2">
        {boards.map((board) => {
          const count = usage.get(board.id) ?? 0;
          const busy = busyId === board.id;

          return (
            <li
              key={board.id}
              data-testid="board-manager-row"
              data-board-slug={board.slug}
              className="border-border rounded-control flex flex-wrap items-center gap-2 border px-2 py-2 max-sm:flex-col max-sm:items-stretch"
            >
              <BoardChip board={board} />

              <label className="sr-only" htmlFor={`board-title-${board.id}`}>
                {tr("Title of board {title}", { title: board.title })}
              </label>
              <input
                id={`board-title-${board.id}`}
                value={drafts[board.id] ?? board.title}
                maxLength={80}
                disabled={busy}
                onChange={(event) =>
                  setDrafts((current) => ({ ...current, [board.id]: event.target.value }))
                }
                onBlur={() => rename(board)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  rename(board);
                }}
                className={`${FIELD} min-w-0 flex-1 sm:w-auto`}
              />

              <label className="sr-only" htmlFor={`board-colour-${board.id}`}>
                {tr("Color of board {title}", { title: board.title })}
              </label>
              <select
                id={`board-colour-${board.id}`}
                value={board.colour}
                disabled={busy}
                onChange={(event) =>
                  run(board.id, () =>
                    updateBoard(board.id, { colour: event.target.value as TagColour }),
                  )
                }
                className={`${FIELD} sm:w-auto`}
              >
                {TAG_COLOURS.map((colour) => (
                  <option key={colour} value={colour}>
                    {TAG_COLOUR_LABEL[colour]}
                  </option>
                ))}
              </select>

              <span className="label tabular-nums whitespace-nowrap" data-testid="board-usage">
                {count} {count === 1 ? tr("project") : tr("projects")}
              </span>

              {armedId === board.id ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setArmedId(null);
                      run(board.id, () => deleteBoard(board.id));
                    }}
                    className={BUTTON_DANGER}
                  >
                    {tr("Confirm")}
                  </button>
                  <button type="button" onClick={() => setArmedId(null)} className={BUTTON_QUIET}>
                    {tr("Cancel")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setArmedId(board.id)}
                  className={BUTTON}
                  aria-label={tr("Delete {title}", { title: board.title })}
                >
                  {tr("Delete")}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {error === null ? null : (
        <p role="alert" className="text-terracotta mt-3 text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
