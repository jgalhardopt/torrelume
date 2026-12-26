/**
 * Correio — the account form's schema. Pure (zod only), safe in the browser and in the
 * Server Action. Mirrors the `mail_accounts` checks in migration 090, including the port allowlist
 * (IMAP 993/143, SMTP 465/587/25). The host rules here are only the shape; the real SSRF guard is
 * `resolveMailHost` (net.ts) on every connection.
 */
import { tr } from "@/i18n/mail";
import { z } from "zod";

export const IMAP_PORT_VALUES = [993, 143] as const;
export const SMTP_PORT_VALUES = [465, 587, 25] as const;

const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))+$/, tr("Invalid server."))
  .refine(
    (h) => !/^(\d+|0x[0-9a-f]*)$/i.test(h.split(".").at(-1) ?? ""),
    tr("Use the server name, not an IP address."),
  );

const port = <T extends readonly number[]>(values: T, label: string) =>
  z.coerce
    .number()
    .int()
    .refine(
      (p) => (values as readonly number[]).includes(p),
      `${label}: use ${values.join(", ")}.`,
    );

/** Everything but the password (it is written separately, to Vault). */
export const mailAccountSchema = z.object({
  label: z.string().trim().min(1, tr("Name the account.")).max(60),
  email: z.email(tr("Invalid address.")).max(254),
  imapHost: hostname,
  imapPort: port(IMAP_PORT_VALUES, tr("IMAP port")),
  imapTls: z.boolean(),
  smtpHost: hostname,
  smtpPort: port(SMTP_PORT_VALUES, tr("SMTP port")),
  smtpTls: z.boolean(),
  username: z.string().trim().min(1).max(254),
  appendSent: z.boolean(),
  sortOrder: z.coerce.number().int().default(0),
  /** ADR-0028 D2 — the signature as the editor wrote it; the server sanitises it before storing. */
  signatureHtml: z.string().max(20_000, tr("Signature too long.")).optional(),
  /** ADR-0028 A3 — "Alex Morgan"; blank = the bare address. One line, no <>". */
  fromName: z
    .string()
    .trim()
    .max(100, tr("Name too long."))
    .refine((v) => !/[\r\n<>"]/.test(v), tr("The name cannot contain <, > or quotes."))
    .optional(),
});

export type MailAccountFormValues = z.infer<typeof mailAccountSchema>;

/** A password as typed (never trimmed: spaces may be part of it, e.g. Gmail app passwords). */
export const mailPasswordSchema = z.string().min(1, tr("Enter the password.")).max(1024);
