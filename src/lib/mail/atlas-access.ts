/**
 * ADR-0026 D2, D6, A3 — the owner's side of Atlas's mail windows: the shapes the screens
 * share (Aprovações, `/approvals/mail/<id>`, Correio › Contas, Sentinela) and the words they use.
 * Pure: no IO, safe in client components and in the cron route.
 *
 * Nothing here reads mail. A window is a row in `mail_grants`; what Atlas did inside it is
 * `mail_grant_uses` (UIDs and counts, never a subject or a body), and that is all these views show.
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/mail";
import { localTime } from "@/lib/calendar/time";

export type MailGrantScope = "headers" | "content";
export type MailGrantStatus = "pending" | "open" | "refused" | "closed";

/** D2: the longest window the owner may open or allow (also checked by the table and the functions). */
export const MAIL_WINDOW_MAX_MINUTES = 120;
/** D2: the default length. */
export const MAIL_WINDOW_DEFAULT_MINUTES = 30;
/** The lengths the screens offer. */
export const MAIL_WINDOW_CHOICES = [15, 30, 60, 120] as const;
/** D5: texts per window. */
export const MAIL_BODIES_PER_WINDOW = 20;

export interface MailAccountRef {
  readonly id: string;
  /** The owner's own name for the account; null when the account was removed since. */
  readonly label: string | null;
  readonly email: string | null;
}

/** One request or window, as the decision page reads it. */
export interface MailGrantView {
  readonly id: string;
  readonly status: MailGrantStatus;
  readonly scope: MailGrantScope;
  readonly minutes: number;
  /** Atlas's reason (or the owner's note): untrusted text, shown quoted. */
  readonly reason: string | null;
  readonly openedBy: "atlas" | "owner";
  readonly requestedAt: string;
  readonly pendingUntil: string;
  readonly decidedVia: string | null;
  readonly decidedAt: string | null;
  readonly openedAt: string | null;
  readonly expiresAt: string | null;
  readonly closedAt: string | null;
  readonly closedReason: string | null;
  readonly accounts: readonly MailAccountRef[];
  readonly headersListed: number;
  readonly bodiesRead: number;
  readonly draftsSaved: number;
}

/** One account in Correio › Contas › "O Atlas e o correio". */
export interface AtlasAccountView {
  readonly id: string;
  readonly label: string;
  readonly email: string;
  /** In `mail_agent_accounts`: Atlas may be given a window on it. */
  readonly allowed: boolean;
}

/** One row of the recent mail calls on Sentinela (`mail_grant_uses`). */
export interface MailUseView {
  readonly id: number;
  readonly at: string;
  readonly accountLabel: string | null;
  readonly action: "list" | "body" | "draft";
  readonly messages: number;
  readonly outcome: "allowed" | "refused";
  readonly reason: string | null;
  /** Identical refusals folded into this row within a minute (A3). */
  readonly repeats: number;
  /** False: a key that is not Atlas's mail key (the sentinel's critical rule). */
  readonly fromAtlas: boolean;
}

/** Everything the Correio panel and Sentinela need about Atlas and mail. */
export interface AtlasMailState {
  /** A live, unsuspended global key with `mail:read` whose agent is the active `atlas`. */
  readonly hasMailKey: boolean;
  readonly accounts: readonly AtlasAccountView[];
  /** Open and unexpired, soonest to end first. */
  readonly windows: readonly MailGrantView[];
  /** The request waiting for the owner, if any (one at most). */
  readonly pending: MailGrantView | null;
}

export const SCOPE_WORDS: Readonly<Record<MailGrantScope, string>> = {
  headers: tr("headers only"),
  content: tr("message content"),
};

/** "30 min", "1 h", "1 h 30 min", "2 h". */
export function minutesLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** "HH:MM" of an instant, on the instance's clock. */
export function clock(iso: string): string {
  return localTime(new Date(iso), timeZone());
}

/** The accounts as the owner named them; a removed one says so. */
export function accountsLine(accounts: readonly Pick<MailAccountRef, "label">[]): string {
  if (accounts.length === 0) return tr("account removed");
  return accounts.map((a) => a.label ?? tr("account removed")).join(", ");
}

/** Is a pending request still answerable at `now` (it lapses after 15 minutes)? */
export function isAnswerable(
  grant: Pick<MailGrantView, "status" | "pendingUntil">,
  now: Date,
): boolean {
  return grant.status === "pending" && Date.parse(grant.pendingUntil) > now.getTime();
}

/** Is a window open at `now` (expiry is computed, never swept)? */
export function isOpenAt(grant: Pick<MailGrantView, "status" | "expiresAt">, now: Date): boolean {
  return (
    grant.status === "open" &&
    grant.expiresAt !== null &&
    Date.parse(grant.expiresAt) > now.getTime()
  );
}

/** One word for where a request or window stands now. */
export function statusWords(grant: MailGrantView, now: Date): string {
  switch (grant.status) {
    case "pending":
      return isAnswerable(grant, now)
        ? tr("waiting for your decision")
        : tr("expired without an answer");
    case "open":
      return isOpenAt(grant, now)
        ? tr("open until {value}", { value: clock(grant.expiresAt!) })
        : tr("ended");
    case "refused":
      return grant.closedReason === "pending_expired"
        ? tr("expired without an answer")
        : grant.closedReason === "key_suspended"
          ? tr("refused by Stop everything")
          : grant.closedReason === "key_revoked"
            ? tr("refused: key revoked")
            : tr("refused");
    case "closed":
      return grant.closedReason === "owner"
        ? tr("closed by you")
        : grant.closedReason === "key_suspended"
          ? tr("closed by Stop everything")
          : grant.closedReason === "key_revoked"
            ? tr("closed: key revoked")
            : tr("closed");
  }
}

/** The mail-grant refusal codes, in the owner's words (Sentinela's recent calls). */
export const MAIL_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  not_mail_key: tr("key without mail access"),
  unknown_key: tr("unknown key"),
  key_revoked: tr("key revoked"),
  key_suspended: tr("key suspended"),
  account_not_allowed: tr("account not open to Atlas"),
  no_open_window: tr("no open window"),
  scope_headers_only: tr("headers-only window"),
  window_limit_reached: tr("window limit"),
  rate_limited: tr("over 10 per minute"),
  no_draft_scope: tr("no draft access"),
  invalid_action: tr("invalid request"),
  invalid_request: tr("invalid request"),
};

export const MAIL_ACTION_WORDS: Readonly<Record<MailUseView["action"], string>> = {
  list: tr("list"),
  body: tr("text"),
  draft: tr("draft"),
};

export interface ClosingLineInput {
  readonly accountLabels: readonly string[];
  /** How many accounts the window covered (a removed one has no label left). */
  readonly accounts: number;
  readonly openedAt: string;
  readonly endedAt: string;
  /** `expired`, `owner`, `key_suspended`, `key_revoked`. */
  readonly endedHow: string;
  readonly headersListed: number;
  readonly bodiesRead: number;
  readonly draftsSaved: number;
}

/**
 * D6: the one Telegram line the owner gets when a window ends. Counts, his own account names and the
 * times; never an address, a subject, a sender or a word of a message.
 *
 *   ✉️ Atlas read 12 headers and 3 messages (Gmail, 09:12–09:42).
 *   ✉️ Atlas read 4 headers and saved 2 drafts (Gmail, 09:12–09:42). Closed by you.
 *   ✉️ Atlas read nothing (Gmail, 09:12–09:42). Closed by Stop everything.
 */
export function closingLine(input: ClosingLineInput): string {
  const { headersListed, bodiesRead, draftsSaved } = input;
  const headers = headersListed === 1 ? tr("1 header") : tr("{n} headers", { n: headersListed });
  const messages = bodiesRead === 1 ? tr("1 message") : tr("{n} messages", { n: bodiesRead });
  const saved = draftsSaved === 1 ? tr("1 draft") : tr("{n} drafts", { n: draftsSaved });
  const read =
    headersListed > 0 && bodiesRead > 0
      ? tr("{headers} and {messages}", { headers, messages })
      : headersListed > 0
        ? headers
        : bodiesRead > 0
          ? messages
          : null;

  let what: string;
  if (read !== null && draftsSaved > 0) {
    what = tr("read {read} and saved {saved}", { read, saved });
  } else if (read !== null) what = tr("read {read}", { read });
  else if (draftsSaved > 0) what = tr("saved {saved}", { saved });
  else what = tr("read nothing");

  const labels = input.accountLabels.length > 0 ? [...input.accountLabels] : [];
  const removed = Math.max(0, input.accounts - labels.length);
  if (removed > 0)
    labels.push(
      removed === 1 ? tr("account removed") : tr("{removed} accounts removed", { removed }),
    );
  const where = labels.join(", ");

  const how =
    input.endedHow === "owner"
      ? tr(" Closed by you.")
      : input.endedHow === "key_suspended"
        ? tr(" Closed by Stop everything.")
        : input.endedHow === "key_revoked"
          ? tr(" Closed: Atlas's key was revoked.")
          : "";

  return tr("✉️ Atlas {what} ({where}, {openedAt}–{endedAt}).{how}", {
    what,
    where,
    openedAt: clock(input.openedAt),
    endedAt: clock(input.endedAt),
    how,
  });
}
