import { expect } from "vitest";

/**
 * An in-memory stand-in for the service client in the outbox tests: `mail_outbox` rows
 * with the filters the outbox uses (eq, in, lt, lte, order, limit), updates that return the rows
 * they changed, `maybeSingle`, and the `mail-outbox` bucket.
 */
export type Row = Record<string, unknown> & { id: string; status: string };

/** `cron_heartbeats` as `src/lib/cron/heartbeat.ts` uses it: an upsert, and a read by job. */
export function heartbeats(beats: Map<string, string>) {
  let job = "";
  const b = {
    upsert: async (row: { job: string; last_run_at: string }) => {
      beats.set(row.job, row.last_run_at);
      return { data: null, error: null };
    },
    select: () => b,
    eq: (_column: string, value: string) => ((job = value), b),
    maybeSingle: async () => {
      const at = beats.get(job);
      return { data: at === undefined ? null : { last_run_at: at }, error: null };
    },
  };
  return b;
}

export function fakeDb(rows: Row[], opts: { failInsert?: boolean } = {}) {
  const files = new Map<string, Buffer>();
  const removed: string[] = [];
  /** Heartbeats left by the cron route, by job. */
  const beats = new Map<string, string>();
  const from = (table: string) => {
    if (table === "cron_heartbeats") return heartbeats(beats);
    expect(table).toBe("mail_outbox");
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Record<string, unknown> | null = null;
    let insert: Row | null = null;
    let limit = Infinity;
    const run = () => {
      if (insert) {
        if (opts.failInsert) return { data: null, error: { message: "x" } };
        rows.push(insert);
        return { data: null, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r))).slice(0, limit);
      if (patch) for (const r of hit) Object.assign(r, patch);
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b,
      update: (p: Record<string, unknown>) => ((patch = p), b),
      insert: (r: Row) => ((insert = r), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      lt: (k: string, v: string) => (filters.push((r) => String(r[k]) < v), b),
      lte: (k: string, v: string) => (filters.push((r) => String(r[k]) <= v), b),
      order: () => b,
      limit: (n: number) => ((limit = n), b),
      maybeSingle: () => {
        const r = run();
        return Promise.resolve({
          data: Array.isArray(r.data) ? (r.data[0] ?? null) : null,
          error: r.error,
        });
      },
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return b;
  };
  const storage = {
    from: (bucket: string) => {
      expect(bucket).toBe("mail-outbox");
      return {
        upload: async (path: string, raw: Buffer) => (files.set(path, raw), { error: null }),
        download: async (path: string) => {
          const raw = files.get(path);
          return raw
            ? { data: new Blob([new Uint8Array(raw)]), error: null }
            : { data: null, error: { message: "missing" } };
        },
        remove: async (paths: string[]) => {
          for (const p of paths) {
            files.delete(p);
            removed.push(p);
          }
          return { error: null };
        },
      };
    },
  };
  return { db: { from, storage } as never, files, removed, beats };
}
