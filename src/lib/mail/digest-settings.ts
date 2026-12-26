/**
 * ADR-0026 D3, amendment A4 — the setting behind Definições → Correio → Resumo agendado.
 *
 * Stored in `app_settings` under `mail_digest` (the house settings row, docs/01 §9.12): which
 * accounts, which folders, which times (the instance's clock) on which weekdays. There is no
 * scope here on purpose: a digest is always headers (sender, subject, date, account), and the run
 * never reads a body whatever this row holds (`digest-run.ts` has no body reader, the run window is
 * `headers` in SQL). The schema strips unknown keys, so a tampered row with `scope: "content"`
 * changes nothing.
 *
 * Pure: safe in client components (the panel) and in server code (the action, the cron run).
 */
import { tr } from "@/i18n/mail";
import { z } from "zod";

export const MAIL_DIGEST_SETTING_KEY = "mail_digest";

/** D5: one listing is 50 messages at most; ten accounts is the limit of a mail window. */
export const DIGEST_MAX_ACCOUNTS = 10;
export const DIGEST_MAX_FOLDERS = 5;
export const DIGEST_MAX_TIMES = 6;

/** ISO weekday (1 = Monday … 7 = Sunday) → the short label the panel shows. */
export const DIGEST_WEEKDAYS: readonly { readonly day: number; readonly label: string }[] = [
  { day: 1, label: tr("Mon") },
  { day: 2, label: tr("Tue") },
  { day: 3, label: tr("Wed") },
  { day: 4, label: tr("Thu") },
  { day: 5, label: tr("Fri") },
  { day: 6, label: tr("Sat") },
  { day: 7, label: tr("Sun") },
];

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, tr("Invalid time (HH:MM)."));

/** An IMAP folder path as the Correio shows it (`INBOX`, `[Gmail]/Important`); no control characters. */
const folderSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\u0000-\u001f\u007f]+$/, tr("Invalid folder."));

const sortedUnique = <T extends string | number>(values: readonly T[]): T[] =>
  [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

export const mailDigestSettingsSchema = z
  .object({
    enabled: z.boolean(),
    account_ids: z.array(z.uuid()).max(DIGEST_MAX_ACCOUNTS),
    folders: z.array(folderSchema).min(1).max(DIGEST_MAX_FOLDERS),
    times: z.array(timeSchema).min(1).max(DIGEST_MAX_TIMES),
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  })
  .refine((s) => !s.enabled || s.account_ids.length > 0, {
    message: tr("Choose at least one account."),
    path: ["account_ids"],
  })
  .transform((s) => ({
    enabled: s.enabled,
    account_ids: sortedUnique(s.account_ids),
    folders: [...new Set(s.folders)],
    times: sortedUnique(s.times),
    weekdays: sortedUnique(s.weekdays),
  }));

export type MailDigestSettings = z.output<typeof mailDigestSettingsSchema>;
export type MailDigestSettingsInput = z.input<typeof mailDigestSettingsSchema>;

export const DEFAULT_MAIL_DIGEST_SETTINGS: MailDigestSettings = {
  enabled: false,
  account_ids: [],
  folders: ["INBOX"],
  times: ["08:15"],
  weekdays: [1, 2, 3, 4, 5],
};

/**
 * The stored row as the run and the panel use it. A missing or unreadable row is the default
 * (switched off): a broken setting stops the digest, it never widens it.
 */
export function parseStoredDigestSettings(value: unknown): MailDigestSettings {
  const parsed = mailDigestSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_MAIL_DIGEST_SETTINGS;
}
