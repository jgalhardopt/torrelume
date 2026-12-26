"use client";

/**
 * The last row of the Sala's "Hoje" block: how many messages are unread across the
 * accounts' INBOX, and a way into the Correio. It reads the figure the bar already reads
 * (`ShellNav` → `useMailUnread`), so the Sala makes no second request and never waits on IMAP.
 * Unknown (still reading, the read failed, or outside a `ShellNav`) is "Abrir o Correio", never 0.
 */
import { tr } from "@/i18n/pages";
import Link from "next/link";

import { NavIcon } from "@/components/shell/nav-icons";
import { useShellNav } from "@/components/shell/ShellNav";
import { cx } from "@/components/ui";

import { ROW_LINK } from "./Block";

export function mailLine(count: number | null, setUp = true): string {
  if (!setUp) return tr("Add an account");
  if (count === null) return tr("Open Mail");
  if (count === 0) return tr("Nothing unread");
  return count === 1 ? tr("1 unread message") : tr("{count} unread messages", { count });
}

export function MailUnreadRow() {
  const nav = useShellNav();
  const count = nav?.mailUnread ?? null;
  return (
    <Link
      href="/correio"
      data-testid="sala-today-mail"
      data-count={count ?? undefined}
      className={cx(
        ROW_LINK,
        "border-border flex min-h-11 items-center gap-3 border-t px-4 py-2.5",
      )}
    >
      <NavIcon name="correio" className="text-text-muted size-4" />
      <span className="text-text-muted text-data">{tr("Mail")}</span>
      <span
        className={cx(
          "text-data ml-auto",
          count !== null && count > 0 ? "text-text font-medium tabular-nums" : "text-text-muted",
        )}
      >
        {mailLine(count, nav?.mailSetUp)}
      </span>
    </Link>
  );
}
