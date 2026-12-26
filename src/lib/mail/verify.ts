import "server-only";

/**
 * Correio — "Testar ligação": logs in to IMAP and SMTP with what the account form sent,
 * before anything is saved. Both halves run (in parallel) and report separately; nothing throws.
 * Kept out of imap.ts / smtp.ts so neither imports the other in a cycle.
 */
import { toMailError } from "./errors";
import { verifyImap } from "./imap";
import { verifySmtp } from "./smtp";
import type { ConnectionCheck, MailAccountInput } from "./types";

export async function testConnection(input: MailAccountInput): Promise<ConnectionCheck> {
  const [imap, smtp] = await Promise.allSettled([verifyImap(input), verifySmtp(input)]);
  const outcome = (r: PromiseSettledResult<void>) => {
    if (r.status === "fulfilled") return { ok: true as const };
    const e = toMailError(r.reason);
    return { ok: false as const, code: e.code, message: e.message };
  };
  return { imap: outcome(imap), smtp: outcome(smtp) };
}
