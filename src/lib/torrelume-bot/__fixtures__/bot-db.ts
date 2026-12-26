import { vi } from "vitest";

/**
 * An in-memory stand-in for the service client in the torrelume bot tests: the tables the
 * bot reads and writes (`mail_grants`, `mail_accounts`, `torrelume_bot_messages`, `torrelume_bot_state`)
 * with the filters it uses (eq, in, is, lt, order, limit), `maybeSingle`, inserts, updates, and
 * `rpc` answered by the test. The SQL itself is covered by pgTAP 119-torrelume-bot.
 */
export type Row = Record<string, unknown>;

export interface BotDbOptions {
  grants?: Row[];
  accounts?: Row[];
  messages?: Row[];
  offset?: number;
  /** When the offset last moved (default: 12 minutes before the tests' 10:12). */
  offsetUpdatedAt?: string;
  rpc?: (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown };
  /** Tables whose reads or writes answer an error. */
  failing?: { table: string; op: "select" | "insert" | "update" }[];
}

export function botDb(opts: BotDbOptions = {}) {
  const tables: {
    mail_grants: Row[];
    mail_accounts: Row[];
    torrelume_bot_messages: Row[];
    torrelume_bot_state: Row[];
  } = {
    mail_grants: opts.grants ?? [],
    mail_accounts: opts.accounts ?? [],
    torrelume_bot_messages: opts.messages ?? [],
    torrelume_bot_state: [
      {
        id: 1,
        update_offset: opts.offset ?? 0,
        updated_at: opts.offsetUpdatedAt ?? "2026-12-10T10:00:00Z",
      },
    ],
  };
  const writes: { table: string; op: "insert" | "update"; values: Row; filters: string[] }[] = [];
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) =>
    opts.rpc ? opts.rpc(fn, args) : { data: { ok: true }, error: null },
  );

  const from = (table: string) => {
    const rows = (tables as Record<string, Row[] | undefined>)[table];
    if (rows === undefined) throw new Error(`unexpected table ${table}`);
    const filters: ((r: Row) => boolean)[] = [];
    const described: string[] = [];
    let op: "select" | "insert" | "update" = "select";
    let values: Row | null = null;
    let limit = Infinity;
    const fails = () => (opts.failing ?? []).some((f) => f.table === table && f.op === op);
    const run = () => {
      if (fails()) return { data: null, error: { message: "boom" } };
      if (op === "insert") {
        rows.push({ ...values });
        writes.push({ table, op, values: values!, filters: described });
        return { data: null, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r))).slice(0, limit);
      if (op === "update") {
        for (const r of hit) Object.assign(r, values);
        writes.push({ table, op, values: values!, filters: described });
      }
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (v: Row) => ((op = "insert"), (values = v), b),
      update: (v: Row) => ((op = "update"), (values = v), b),
      eq: (k: string, v: unknown) => (
        filters.push((r) => r[k] === v),
        described.push(`${k}=${String(v)}`),
        b
      ),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      is: (k: string, v: null) => (
        filters.push((r) => (r[k] ?? null) === v),
        described.push(`${k} is null`),
        b
      ),
      lt: (k: string, v: number) => (
        filters.push((r) => (r[k] as number) < v),
        described.push(`${k}<${v}`),
        b
      ),
      order: () => b,
      limit: (n: number) => ((limit = n), b),
      maybeSingle: () => {
        const r = run();
        return Promise.resolve({
          data: Array.isArray(r.data) ? (r.data[0] ?? null) : null,
          error: r.error,
        });
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    };
    return b;
  };

  return { db: { from, rpc } as never, rpc, tables, writes };
}

/** A pending headers request Atlas made at 10:00 (Lisbon = UTC in December). */
export function grantRow(overrides: Row = {}): Row {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    status: "pending",
    scope: "headers",
    minutes: 30,
    reason: "Alex pediu o email do contabilista",
    opened_by: "atlas",
    requested_at: "2026-12-10T10:00:00Z",
    pending_until: "2026-12-10T10:15:00Z",
    decided_via: null,
    decided_at: null,
    opened_at: null,
    expires_at: null,
    closed_at: null,
    closed_reason: null,
    account_ids: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
    headers_listed: 0,
    bodies_read: 0,
    drafts_saved: 0,
    ...overrides,
  };
}

export const ACCOUNT: Row = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  label: "Gmail",
  email: "alex@example.test",
};

/** A Telegram Bot API stub: answers every method `{ok: true}`, records method and body. */
export function telegramStub(
  answer: (
    method: string,
    body: Record<string, unknown>,
  ) => { ok: boolean; result?: unknown; description?: string } = (method) => ({
    ok: true,
    result: method === "sendMessage" ? { message_id: 777 } : true,
  }),
) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const method = url.slice(url.lastIndexOf("/") + 1);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ method, body });
    const a = answer(method, body);
    return new Response(JSON.stringify(a), { status: a.ok ? 200 : 400 });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, raw: fetch };
}
