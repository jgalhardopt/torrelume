/**
 * ADR-0026 D10, A6 — what torrelume's bot says to the owner about one of Atlas's mail requests,
 * and the buttons under it. Pure: no IO.
 *
 * D10: the message says exactly what a tap grants, from the stored request (accounts, the scope in
 * words, the length asked), with Atlas's reason below as quoted text marked "não verificado". It
 * never carries a word of any email: a request has none, only account names and addresses the owner
 * gave his own accounts. The buttons name the request's scope and a fixed length ("Permitir
 * cabeçalhos 30 min", "… 2 h", "Recusar"); a content request gets no headers-looking button, and
 * anything else (another length, headers only on a content request) is decided in the app.
 *
 * The final text is a function of the request's state alone, so a tap, a second tap, a replayed
 * update, a decision in the app and a lapsed request all end in the same words.
 */
import { tr } from "@/i18n/atlas";
import {
  MAIL_WINDOW_MAX_MINUTES,
  SCOPE_WORDS,
  clock,
  isAnswerable,
  minutesLabel,
  type MailGrantScope,
  type MailGrantView,
} from "@/lib/mail/atlas-access";
import { escapeHtml } from "@/lib/telegram/client";

/** `m1:<nonce>` (versioned): 3 + 43 bytes, inside Telegram's 64-byte callback_data. */
export const CALLBACK_PREFIX = "m1:";
const CALLBACK_RE = /^m1:([A-Za-z0-9_-]{32,60})$/;

/** The nonce in a button's callback_data, or null when it is not one of torrelume's buttons. */
export function nonceFromCallbackData(data: string | undefined): string | null {
  if (data === undefined) return null;
  const match = CALLBACK_RE.exec(data);
  return match === null ? null : match[1]!;
}

export interface ButtonSpec {
  readonly label: string;
  readonly decision: "allow" | "refuse";
  /** Allow buttons only. */
  readonly minutes?: number;
}

/** D10's fixed lengths: 30 minutes (the default) and 2 hours (the cap). */
export const BUTTON_MINUTES = [30, MAIL_WINDOW_MAX_MINUTES] as const;

const BUTTON_SCOPE_WORD: Readonly<Record<MailGrantScope, string>> = {
  headers: tr("headers"),
  content: tr("content"),
};

/** Rows of buttons: [Permitir <scope> 30 min, Permitir <scope> 2 h], [Recusar]. */
export function buttonsFor(scope: MailGrantScope): readonly (readonly ButtonSpec[])[] {
  return [
    BUTTON_MINUTES.map((minutes) => ({
      label: tr("Allow {value} {minutes}", {
        value: BUTTON_SCOPE_WORD[scope],
        minutes: minutesLabel(minutes),
      }),
      decision: "allow" as const,
      minutes,
    })),
    [{ label: tr("Deny"), decision: "refuse" as const }],
  ];
}

const SCOPE_DETAIL: Readonly<Record<MailGrantScope, string>> = {
  headers: tr("sender, subject and date"),
  content: tr("the text of the emails"),
};

function accountLines(view: MailGrantView): string[] {
  if (view.accounts.length === 0) return [tr("removed account")];
  return view.accounts.map((a) =>
    a.label === null
      ? tr("removed account")
      : a.email === null
        ? `<b>${escapeHtml(a.label)}</b>`
        : `<b>${escapeHtml(a.label)}</b> (${escapeHtml(a.email)})`,
  );
}

/** What the request asks, in the words of the decision page. Shared by the first and last text. */
function requestBody(view: MailGrantView): string[] {
  const scope =
    view.scope === "content"
      ? `<b>${SCOPE_WORDS.content}</b> (${SCOPE_DETAIL.content})`
      : `<b>${SCOPE_WORDS.headers}</b> (${SCOPE_DETAIL.headers})`;
  const lines = [
    tr("✉️ <b>Atlas is asking to read your mail</b>"),
    "",
    tr("Accounts: {value}", { value: accountLines(view).join(", ") }),
    tr("What: {scope}", { scope }),
    tr("Requested: {minutes}", { minutes: minutesLabel(view.minutes) }),
  ];
  if (view.reason !== null && view.reason.trim() !== "") {
    lines.push(
      "",
      tr("Atlas's reason (not verified):"),
      `<blockquote>${escapeHtml(view.reason.trim())}</blockquote>`,
    );
  }
  return lines;
}

function decisionPath(view: MailGrantView): string {
  return `/approvals/mail/${view.id}`;
}

/** The message the owner gets when Atlas asks. */
export function requestMessage(view: MailGrantView, siteUrl: string | null): string {
  const link =
    siteUrl === null
      ? tr("Another duration or less access: decide in the app, under Approvals.")
      : tr("Another duration or less access: decide in the app.\n{value}", {
          value: escapeHtml(siteUrl + decisionPath(view)),
        });
  return [
    ...requestBody(view),
    "",
    tr("Reply by {pendingUntil}; after that the request expires.", {
      pendingUntil: clock(view.pendingUntil),
    }),
    link,
  ].join("\n");
}

/**
 * The outcome line, or null while the request is still answerable (the buttons stay).
 *
 *   ✅ Permitido: só cabeçalhos, 30 min, às 10:12 (até 10:42).
 *   ✅ Já decidido na app: permitido, só cabeçalhos, 1 h, às 10:12 (até 11:12).
 *   ❌ Recusado às 10:12.            ❌ Já decidido na app: recusado às 10:12.
 *   ⌛ Expirou sem resposta.          ❌ Recusado por Parar tudo.
 */
export function outcomeLine(view: MailGrantView, now: Date): string | null {
  if (view.status === "pending") {
    return isAnswerable(view, now) ? null : tr("⌛ Expired with no reply.");
  }
  const inApp = view.decidedVia === "web";
  const at =
    view.decidedAt === null ? "" : tr(" at {decidedAt}", { decidedAt: clock(view.decidedAt) });
  const atAfterList =
    view.decidedAt === null ? "" : tr(", at {decidedAt}", { decidedAt: clock(view.decidedAt) });
  if (view.status === "refused") {
    switch (view.closedReason) {
      case "pending_expired":
        return tr("⌛ Expired with no reply.");
      case "key_suspended":
        return tr("❌ Refused by Stop everything.");
      case "key_revoked":
        return tr("❌ Refused: the Atlas key was revoked.");
      default:
        return inApp
          ? tr("❌ Already decided in the app: refused{at}.", { at })
          : tr("❌ Refused{at}.", { at });
    }
  }
  // open or closed: it was allowed (the closing line, from Atlas's bot, says what was read).
  const what = `${SCOPE_WORDS[view.scope]}, ${minutesLabel(view.minutes)}`;
  const until =
    view.expiresAt === null ? "" : tr(" (until {expiresAt})", { expiresAt: clock(view.expiresAt) });
  return inApp
    ? tr("✅ Already decided in the app: allowed, {what}{atAfterList}{until}.", {
        what,
        atAfterList,
        until,
      })
    : tr("✅ Allowed: {what}{atAfterList}{until}.", { what, atAfterList, until });
}

/** The message after the outcome: the same request, then what became of it, no buttons. */
export function settledMessage(view: MailGrantView, outcome: string): string {
  return [...requestBody(view), "", `<b>${escapeHtml(outcome)}</b>`].join("\n");
}

/** The short toast on the owner's phone after a tap, from `mail_grant_bot_decide`'s answer. */
export function tapToast(answer: { ok: boolean; status?: string; reason?: string }): string {
  if (answer.ok) return answer.status === "open" ? tr("Allowed.") : tr("Refused.");
  switch (answer.reason) {
    case "not_pending":
    case "nonce_used":
      return tr("Already decided.");
    case "nonce_expired":
    case "pending_expired":
      return tr("The request expired.");
    case "scope_mismatch":
      return tr("This button does not match the request. Decide in the app.");
    default:
      return tr("Invalid button.");
  }
}

/** The reply to the owner's /start: proof at go-live that the bot reaches him and hears him. */
export const START_REPLY = tr(
  "Hello. This is the {app} bot: Atlas's requests to read your mail arrive here, with buttons to decide. I only reply to you.",
);
