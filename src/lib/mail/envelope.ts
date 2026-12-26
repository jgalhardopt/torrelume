import "server-only";

/**
 * One message's headers (ENVELOPE only, no body): what "Associar a projeto" stores
 * (ADR-0027 D4, headers only). Read on the server, as `createTaskFromEmail` reads its message, so
 * the stored sender and Message-ID are the mail server's, not the browser's.
 */
import { withImap, withMailbox } from "./imap";
import type { MailCredentials } from "./types";

export interface MessageEnvelope {
  readonly messageId: string | null;
  readonly from: string | null;
  /** To and Cc, lowercased. */
  readonly recipients: readonly string[];
  readonly subject: string;
  /** The Date header, ISO 8601, or the server's INTERNALDATE, or null. */
  readonly date: string | null;
}

const iso = (value: Date | string | undefined): string | null => {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const addresses = (list: { address?: string }[] | undefined): string[] =>
  (list ?? []).map((a) => (a.address ?? "").trim().toLowerCase()).filter((a) => a.includes("@"));

/** The headers of one message, or null when the UID is gone from that folder. */
export async function fetchEnvelope(
  account: MailCredentials,
  mailbox: string,
  uid: number,
): Promise<MessageEnvelope | null> {
  return withImap(account, (client) =>
    withMailbox(
      client,
      mailbox,
      async () => {
        const m = await client.fetchOne(
          String(uid),
          { uid: true, envelope: true, internalDate: true },
          { uid: true },
        );
        if (!m) return null;
        const env = m.envelope;
        return {
          messageId: env?.messageId ?? null,
          from: addresses(env?.from)[0] ?? null,
          recipients: [...new Set([...addresses(env?.to), ...addresses(env?.cc)])],
          subject: env?.subject ?? "",
          date: iso(env?.date) ?? iso(m.internalDate),
        };
      },
      { readOnly: true },
    ),
  );
}
