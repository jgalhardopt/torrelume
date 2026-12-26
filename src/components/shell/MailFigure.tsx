import { tr } from "@/i18n/common";
import { cx } from "@/components/ui";

/**
 * The unread figure beside Mail (in the bar, the phone's top bar and "More"). A count,
 * so plain text, not a pill (ADR-0022 rule 4); neutral ink: unread mail is news, not urgency or AI
 * work, so it takes neither Orange nor Terracotta. Its slot is kept while the figure is unknown or
 * zero, so nothing shifts when it arrives after paint. `aria-hidden`: the link's name carries it
 * (`correioName`).
 */
export function MailFigure({
  value,
  menu = false,
  badge = false,
}: {
  readonly value: number | null;
  /** In a menu row: pushed to the row's end. */
  readonly menu?: boolean;
  /** Over the phone bar's icon, at its top-right corner. */
  readonly badge?: boolean;
}) {
  const shown = value !== null && value > 0;
  const text = shown ? (value > 99 ? "99+" : String(value)) : null;
  if (badge) {
    return shown ? (
      <span
        aria-hidden="true"
        data-testid="mail-unread-badge"
        className="bg-bg text-text pointer-events-none absolute top-0.5 right-0 rounded-full px-1 font-mono text-xs leading-4 tabular-nums"
      >
        {text}
      </span>
    ) : null;
  }
  return (
    <span
      aria-hidden="true"
      data-testid={shown ? "mail-unread" : undefined}
      className={cx(
        "text-text inline-block min-w-[2ch] font-mono text-xs tabular-nums",
        menu && "ml-auto text-right",
        !shown && "invisible",
      )}
    >
      {text}
    </span>
  );
}

/** "Mail", or "Mail, 3 unread messages". */
export function correioName(count: number | null): string {
  if (count === null || count <= 0) return tr("Mail");
  return count === 1
    ? tr("Mail, 1 unread message")
    : tr("Mail, {count} unread messages", { count });
}
