/**
 * A board rendered inline: the slide-over picker, the settings manager, a list row.
 *
 * Deliberately not a client component (no state, no handler), exactly like `TagChip`. The canvas
 * has the loud presentation of the same row (`BoardNode`, a 240×140 title card); this is the
 * quiet one. It is squarer than a tag chip on purpose — a board is a card, a tag is a pill — so
 * the two never read as the same thing in a list that shows both.
 */
import { TAG_CHIP_CLASS, tagColour } from "@/components/tags/tag-colour";

export type BoardChipProps = {
  readonly board: { readonly title: string; readonly colour: string };
  /** Rendered after the title — the member count in the manager, for instance. */
  readonly suffix?: string;
  readonly className?: string;
};

export const BOARD_CHIP_BASE =
  "inline-flex max-w-[14rem] items-center gap-1 truncate rounded-[var(--radius-control)] border px-1.5 py-0.5 text-xs leading-4";

export function BoardChip({ board, suffix, className = "" }: BoardChipProps) {
  return (
    <span
      data-testid="board-chip"
      data-colour={tagColour(board.colour)}
      className={`${BOARD_CHIP_BASE} ${TAG_CHIP_CLASS[tagColour(board.colour)]} ${className}`}
    >
      <span className="truncate">{board.title}</span>
      {suffix === undefined ? null : <span className="opacity-60">{suffix}</span>}
    </span>
  );
}
