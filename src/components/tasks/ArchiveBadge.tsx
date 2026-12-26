import { tr } from "@/i18n/work";
import { cx, PILL_TONE } from "@/components/ui";
import { formatDate } from "@/lib/format";

/**
 * The mark an archived task wears (ADR-0008 §5).
 *
 * Muted on purpose. docs/03 §1 reserves Teal for healthy flow and Terracotta/Orange for urgency
 * and AI work; an archived task is neither — it is finished work whose files are gone and which
 * should recede. ADR-0022: it is a state, so it wears the kit's pill shape (round, 12 px
 * sans, sentence case) in the muted tone; the date reads `13 nov 2026` (`formatDate`).
 */
export interface ArchiveBadgeProps {
  /** `tasks.archived_at`. Rendered as a pt-PT date in the tooltip when present. */
  archivedAt?: string | null;
  className?: string;
}

/** `null` for an unparseable timestamp rather than "Invalid Date" on screen. */
export function formatArchivedAt(iso: string | null | undefined): string | null {
  if (typeof iso !== "string" || iso.length === 0) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : formatDate(date);
}

export function ArchiveBadge({ archivedAt = null, className }: ArchiveBadgeProps) {
  const formatted = formatArchivedAt(archivedAt);

  return (
    <span
      data-testid="archive-badge"
      title={formatted === null ? tr("Archived") : tr("Archived on {formatted}", { formatted })}
      className={cx(
        "inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        PILL_TONE.muted,
        className,
      )}
    >
      {/* "Arquivada", matching the detail banner; the badge used to say "Arquivo",
          which is the *place*, not the state the row is in. */}
      {tr("Archived")}
    </span>
  );
}
