/**
 * Correio — server settings of the common providers, from their own help pages (checked on
 * 26 December 2026). Pure data, safe in the browser: the account form prefills from these.
 *
 *   Gmail       developers.google.com/workspace/gmail/imap/imap-smtp
 *   iCloud      support.apple.com/102525
 *   Fastmail    fastmail.com/help/articles/1500000278342
 *   Outlook     support.microsoft.com "POP, IMAP, and SMTP settings for Outlook.com"
 *   Hostinger   hostinger.com/support/1575756
 */
import { tr } from "@/i18n/mail";
import type { MailAccount } from "./types";

export type MailPresetId = "gmail" | "icloud" | "fastmail" | "outlook" | "hostinger";

export type MailPreset = Pick<
  MailAccount,
  "imapHost" | "imapPort" | "imapTls" | "smtpHost" | "smtpPort" | "smtpTls" | "appendSent"
> & {
  id: MailPresetId;
  name: string;
  /** Shown under the password field. */
  passwordHint: string;
  /** Shown under the provider buttons: what this provider asks for, or refuses. */
  note?: string;
};

export const MAIL_PRESETS: Record<MailPresetId, MailPreset> = {
  gmail: {
    id: "gmail",
    name: "Gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapTls: true,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpTls: true,
    // Gmail's SMTP already files a copy in "[Gmail]/Sent Mail"; an APPEND would store it twice.
    appendSent: false,
    passwordHint: tr(
      "An app password (Google Account → Security → 2-Step Verification → App passwords), not the account password.",
    ),
    note: tr(
      "Gmail requires 2-Step Verification and an app password: the normal Google account password is refused.",
    ),
  },
  icloud: {
    id: "icloud",
    name: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapTls: true,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpTls: false,
    appendSent: true,
    passwordHint: tr(
      "An app-specific password (account.apple.com → Sign-In and Security → App-Specific Passwords), not the Apple Account password.",
    ),
    note: tr("iCloud requires an app-specific password. The username is the full iCloud address."),
  },
  fastmail: {
    id: "fastmail",
    name: "Fastmail",
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    imapTls: true,
    smtpHost: "smtp.fastmail.com",
    smtpPort: 465,
    smtpTls: true,
    // Fastmail's SMTP files a copy in Sent by default.
    appendSent: false,
    passwordHint: tr(
      "An app password (Settings → Privacy & Security → Manage app passwords), not the account password.",
    ),
    note: tr("Fastmail requires an app password. The username is the full address."),
  },
  outlook: {
    id: "outlook",
    name: "Outlook",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapTls: true,
    smtpHost: "smtp-mail.outlook.com",
    smtpPort: 587,
    smtpTls: false,
    // Microsoft's SMTP files a copy in Sent Items.
    appendSent: false,
    passwordHint: "",
    note: tr(
      "Outlook.com, Hotmail and Microsoft 365 accept only Microsoft's own sign-in (OAuth), which {app} does not have yet: a password or an app password is refused.",
    ),
  },
  hostinger: {
    id: "hostinger",
    name: "Hostinger Mail",
    imapHost: "imap.hostinger.com",
    imapPort: 993,
    imapTls: true,
    smtpHost: "smtp.hostinger.com",
    smtpPort: 465,
    smtpTls: true,
    appendSent: true,
    passwordHint: tr("The mailbox password (hPanel → Emails)."),
  },
};

/** The preset whose IMAP host matches, if any (to show the right hint when editing). */
export function presetForHost(imapHost: string): MailPreset | null {
  const host = imapHost.trim().toLowerCase();
  return Object.values(MAIL_PRESETS).find((p) => p.imapHost === host) ?? null;
}
