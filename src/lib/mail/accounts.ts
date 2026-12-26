import { tr } from "@/i18n/mail";
import "server-only";

/**
 * Correio (ADR-0024 D2) — mail accounts and their passwords, through the service-role
 * client. The callers (part 2's Server Actions and route handlers) **must check the admin session
 * first** (`getAdminUser` or the route's own check): the service role bypasses RLS.
 *
 * The password comes from Vault (`mail_account_password`, service_role only) and lives only inside a
 * `MailCredentials` object for one request. Never return one to the browser: `MailAccount` is the
 * shape for that (no password, `hasPassword` instead).
 */
import type { Database } from "@/lib/db/types";
import { createServiceClient } from "@/lib/supabase/service";

import { sanitizeOutgoingHtml } from "./compose-html";
import { MailError } from "./errors";
import type { MailAccount, MailCredentials } from "./types";

type Row = Database["public"]["Tables"]["mail_accounts"]["Row"];

const COLUMNS =
  "id, label, email, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls, username, append_sent, sort_order, password_secret_id, signature_html, from_name";

export function toMailAccount(
  row: Pick<Row, Exclude<keyof Row, "created_at" | "updated_at">>,
): MailAccount {
  return {
    id: row.id,
    label: row.label,
    email: row.email,
    imapHost: row.imap_host,
    imapPort: row.imap_port,
    imapTls: row.imap_tls,
    smtpHost: row.smtp_host,
    smtpPort: row.smtp_port,
    smtpTls: row.smtp_tls,
    username: row.username,
    appendSent: row.append_sent,
    sortOrder: row.sort_order,
    hasPassword: row.password_secret_id !== null,
    // Sanitised again on the way out: the admin session can write the column directly (D2).
    fromName: row.from_name ?? null,
    signatureHtml: row.signature_html ? sanitizeOutgoingHtml(row.signature_html) || null : null,
  };
}

/** Every account, in panel order. No passwords. */
export async function listMailAccounts(): Promise<MailAccount[]> {
  const { data, error } = await createServiceClient()
    .from("mail_accounts")
    .select(COLUMNS)
    .order("sort_order", { ascending: true })
    .order("label", { ascending: true });
  if (error) throw new Error(`mail_accounts: ${error.message}`);
  return (data ?? []).map(toMailAccount);
}

/** One account, or null. No password. */
export async function getMailAccount(id: string): Promise<MailAccount | null> {
  const { data, error } = await createServiceClient()
    .from("mail_accounts")
    .select(COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`mail_accounts: ${error.message}`);
  return data ? toMailAccount(data) : null;
}

async function passwordFor(id: string): Promise<string | null> {
  const { data, error } = await createServiceClient().rpc("mail_account_password", {
    p_account_id: id,
  });
  if (error) throw new Error(`mail_account_password: ${error.message}`);
  return typeof data === "string" && data !== "" ? data : null;
}

/** An account with its password, for one IMAP/SMTP operation. Throws `not_found` / `no_password`. */
export async function loadMailCredentials(id: string): Promise<MailCredentials> {
  const account = await getMailAccount(id);
  if (!account) throw new MailError("not_found", tr("Mail account not found."));
  const password = account.hasPassword ? await passwordFor(id) : null;
  if (!password) {
    throw new MailError(
      "no_password",
      tr('The account "{label}" has no saved password.', { label: account.label }),
    );
  }
  return { ...account, password };
}

/** Every account that has a password (for the unified inbox), and the ones that do not. */
export async function loadAllMailCredentials(): Promise<{
  credentials: MailCredentials[];
  missing: MailAccount[];
}> {
  const accounts = await listMailAccounts();
  const credentials: MailCredentials[] = [];
  const missing: MailAccount[] = [];
  for (const account of accounts) {
    const password = account.hasPassword ? await passwordFor(account.id) : null;
    if (password) credentials.push({ ...account, password });
    else missing.push(account);
  }
  return { credentials, missing };
}

/**
 * Stores (or replaces) the account's password in Vault. Changing the host, port, TLS mode or username
 * clears it in the database (trigger `mail_accounts_reset_password`), so save those first, then call
 * this with the password the form just sent.
 */
export async function setMailAccountPassword(id: string, password: string): Promise<void> {
  if (!password || password.length > 1024) {
    throw new MailError("invalid", tr("The password must be 1 to 1024 characters."));
  }
  const { error } = await createServiceClient().rpc("mail_account_set_password", {
    p_account_id: id,
    p_password: password,
  });
  if (error) throw new Error(`mail_account_set_password: ${error.message}`);
}
