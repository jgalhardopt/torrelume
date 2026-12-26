"use client";

/**
 * The unread figure beside Correio: the total of
 * `GET /api/mail/unread` (every account's INBOX), read in the browser after paint so no page
 * waits on an IMAP server. Read again on every route change, every two minutes while the page is
 * visible, when the page comes back into view, and when the Correio reads, marks or moves a
 * message (`markMailUnreadStale`).
 *
 * `total` is `null` while unknown or when the read fails: the figure is then not drawn, never shown
 * as 0. `setUp` tells an inbox with nothing unread from an install with no mail account.
 */
import { useCallback, useEffect, useRef, useState } from "react";

export const MAIL_UNREAD_URL = "/api/mail/unread";
export const MAIL_UNREAD_REFRESH_MS = 120_000;
/** A window event: the Correio changed what is read; read the figure again. */
export const MAIL_UNREAD_STALE_EVENT = "torrelume:mail-unread-stale";

/** Called by the Correio after a message was read, marked or moved. */
export function markMailUnreadStale(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MAIL_UNREAD_STALE_EVENT));
}

/** The `total` of a 200 answer, or null for anything else. */
export function unreadTotal(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const { ok, total } = body as { ok?: unknown; total?: unknown };
  return ok === true && typeof total === "number" && Number.isInteger(total) && total >= 0
    ? total
    : null;
}

export interface MailUnread {
  /** Unread messages, or `null` while unknown and when the read fails. */
  readonly total: number | null;
  /** `false` only when the server said there is no mail account at all. */
  readonly setUp: boolean;
}

const UNKNOWN: MailUnread = { total: null, setUp: true };

/** A good answer that names no account, neither read nor failed. */
export function hasNoAccount(body: unknown): boolean {
  if (unreadTotal(body) === null) return false;
  const { accounts, failed } = body as { accounts?: unknown; failed?: unknown };
  return (
    Array.isArray(accounts) && accounts.length === 0 && Array.isArray(failed) && failed.length === 0
  );
}

/** One read of the figure; unknown on any failure. Never throws. */
export async function fetchUnread(): Promise<MailUnread> {
  try {
    const response = await fetch(MAIL_UNREAD_URL, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return UNKNOWN;
    const body: unknown = await response.json();
    return { total: unreadTotal(body), setUp: !hasNoAccount(body) };
  } catch {
    return UNKNOWN;
  }
}

export function useMailUnread(enabled: boolean, pathname: string): MailUnread {
  const [unread, setUnread] = useState<MailUnread>(UNKNOWN);
  const seq = useRef(0);

  /** Starts a read; an older answer that arrives late never replaces a newer one. */
  const read = useCallback((): void => {
    const mine = ++seq.current;
    void fetchUnread().then((next) => {
      if (mine === seq.current) setUnread(next);
    });
  }, []);

  // After paint, and again on every route change (leaving the Correio, mainly).
  useEffect(() => {
    if (enabled) read();
  }, [enabled, pathname, read]);

  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") read();
    }, MAIL_UNREAD_REFRESH_MS);
    const onVisible = (): void => {
      if (document.visibilityState === "visible") read();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(MAIL_UNREAD_STALE_EVENT, read);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(MAIL_UNREAD_STALE_EVENT, read);
    };
  }, [enabled, read]);

  return enabled ? unread : UNKNOWN;
}
