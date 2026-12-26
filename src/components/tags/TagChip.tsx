/**
 * A tag rendered inline: master-list rows, the slide-over, the settings list.
 *
 * Deliberately not a client component: it has no state and no handler, so it renders on the
 * server inside a Server Component and hydrates as nothing inside a client one.
 *
 * The canvas has its own, much louder, presentation of the same row (`TagNode`); this is the
 * quiet version. ADR-0022 D1–D2: 12 px, sans, the tag's own spelling (it was 10 px mono
 * capitals).
 */
import { TAG_CHIP_CLASS, tagColour } from "./tag-colour";

export type TagChipProps = {
  readonly tag: { readonly name: string; readonly colour: string };
  /** Rendered after the name — the usage count in the manager, for instance. */
  readonly suffix?: string;
  readonly className?: string;
};

export const TAG_CHIP_BASE =
  "inline-flex max-w-[12rem] items-center gap-1 truncate rounded-control border px-2 text-xs leading-5";

export function TagChip({ tag, suffix, className = "" }: TagChipProps) {
  return (
    <span
      data-testid="tag-chip"
      data-colour={tagColour(tag.colour)}
      className={`${TAG_CHIP_BASE} ${TAG_CHIP_CLASS[tagColour(tag.colour)]} ${className}`}
    >
      <span className="truncate">{tag.name}</span>
      {suffix === undefined ? null : <span className="opacity-60">{suffix}</span>}
    </span>
  );
}
