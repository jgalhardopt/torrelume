"use client";

/**
 * The unified inbox: every account's INBOX, newest first. Unread rows are bold and
 * carry a Teal dot (and say "não lida" to a screen reader), a flagged one a terracotta star; the
 * account's name sits on every row because the list mixes accounts. "Carregar mais" pages each
 * account on from its own cursor.
 */
import { tr } from "@/i18n/mail";
import { BUTTON, cx, FOCUS_RING } from "@/components/ui";
import { formatDateTime, formatDateTimeShort } from "@/lib/format";
import type { MessageSummary } from "@/lib/mail/types";

export function messageKey(m: Pick<MessageSummary, "accountId" | "mailbox" | "uid">): string {
  return `${m.accountId}:${m.mailbox}:${m.uid}`;
}

export interface InboxListProps {
  readonly messages: readonly MessageSummary[];
  readonly accountLabels: Readonly<Record<string, string>>;
  readonly selectedKey: string | null;
  readonly onSelect: (message: MessageSummary) => void;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
  /** ADR-0028 D3 — drafts show who they are for, not who wrote them. */
  readonly show?: "from" | "to";
  /** The tag names to show on a row. */
  readonly tagNames?: (m: MessageSummary) => readonly string[];
}

function sender(m: MessageSummary, show: "from" | "to" = "from"): string {
  const first = show === "to" ? m.to[0] : m.from[0];
  if (!first) return show === "to" ? tr("(no recipient)") : tr("(no sender)");
  return first.name || first.address;
}

export function InboxList({
  messages,
  accountLabels,
  selectedKey,
  onSelect,
  hasMore,
  loadingMore,
  onLoadMore,
  show = "from",
  tagNames,
}: InboxListProps) {
  return (
    <div className="flex flex-col">
      <ul aria-label={tr("Messages")} className="divide-border flex flex-col divide-y">
        {messages.map((m) => {
          const key = messageKey(m);
          const selected = key === selectedKey;
          const when = m.receivedAt ?? m.date;
          return (
            <li key={key}>
              <button
                type="button"
                onClick={() => onSelect(m)}
                aria-current={selected ? "true" : undefined}
                data-unread={m.seen ? undefined : "true"}
                className={cx(
                  "flex w-full flex-col gap-0.5 px-3 py-2.5 text-left transition-colors",
                  selected ? "bg-teal/10" : "hover:bg-surface",
                  FOCUS_RING,
                )}
              >
                <span className="flex items-baseline gap-2">
                  {m.seen ? null : (
                    <span aria-hidden="true" className="bg-teal size-2 shrink-0 rounded-full" />
                  )}
                  <span
                    className={cx(
                      "min-w-0 flex-1 truncate text-sm",
                      m.seen ? "text-text-muted" : "text-text font-semibold",
                    )}
                  >
                    {m.seen ? null : <span className="sr-only">{tr("Unread.")} </span>}
                    {sender(m, show)}
                  </span>
                  {m.flagged ? (
                    <span className="text-terracotta text-xs" title={tr("Flagged")}>
                      <span aria-hidden="true">★</span>
                      <span className="sr-only">{tr("Flagged")}</span>
                    </span>
                  ) : null}
                  <time
                    dateTime={when ?? undefined}
                    title={when ? formatDateTime(when) : undefined}
                    className="text-text-muted shrink-0 font-mono text-xs tabular-nums"
                  >
                    {formatDateTimeShort(when)}
                  </time>
                </span>
                <span
                  className={cx(
                    "truncate text-sm",
                    m.seen ? "text-text-muted" : "text-text font-semibold",
                  )}
                >
                  {m.subject || tr("(no subject)")}
                </span>
                <span className="text-text-muted flex gap-2 text-xs">
                  <span className="truncate">{accountLabels[m.accountId] ?? tr("Account")}</span>
                  {m.hasAttachments ? <span>{tr("Has attachments")}</span> : null}
                  {(tagNames?.(m) ?? []).map((name) => (
                    <span
                      key={name}
                      className="border-border rounded-full border px-1.5"
                      data-testid="row-tag"
                    >
                      {name}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {hasMore ? (
        <div className="flex justify-center p-3">
          <button type="button" className={BUTTON} onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? tr("Loading…") : tr("Load more")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
