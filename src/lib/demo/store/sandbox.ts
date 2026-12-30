/**
 * One visitor's copy of the demo.
 *
 * Everybody reads the same frozen baseline; the first write to a table gives the visitor their own
 * list of its rows (the untouched rows stay shared). What a visitor types is therefore in their
 * sandbox and nowhere else. Sandboxes live in this process's memory only: they go after 30 idle
 * minutes, when there are too many, or when the process restarts.
 */
import { createRateLimiter, type RateLimiter } from "../../ratelimit";
import {
  MAX_ROW_BYTES,
  MAX_SANDBOX_BYTES,
  MAX_SANDBOXES,
  MAX_TOTAL_BYTES,
  NEW_SANDBOX_LIMIT,
  SANDBOX_IDLE_MS,
} from "../constants";
import { DemoRefused } from "../refusal";
import type { Visitor } from "../visitor";
import type { Json, Row, Tables } from "./types";

export type Baseline = {
  /** Epoch ms every seeded date is relative to. */
  readonly anchor: number;
  readonly tables: Tables;
};

/** What an array, an object or an entry of one costs in memory beyond its text. */
const NODE_BYTES = 24;

/** JSON size plus the nodes: `[[],[],[]…]` is a few bytes as text and many times that in memory. */
function bytesOf(value: unknown): number {
  let nodes = 0;
  const text = JSON.stringify(value, (_key, part: unknown) => {
    if (typeof part === "object" && part !== null) nodes += 1 + Object.keys(part).length;
    return part;
  });
  return Buffer.byteLength(text ?? "", "utf8") + nodes * NODE_BYTES;
}

/** The nodes of the row itself are its columns, which every row has: only its values count. */
const bytesOfRow = (row: Row): number => bytesOf(row) - (1 + Object.keys(row).length) * NODE_BYTES;

export class Sandbox {
  private readonly own = new Map<string, readonly Row[]>();
  /** Size of each row this visitor wrote; a seeded row costs nothing. */
  private readonly sizes = new Map<Row, number>();
  /** Things that are not tables (mail flags, chat messages), by feature. */
  private readonly notes = new Map<string, { readonly value: Json; readonly bytes: number }>();
  private used = 0;
  private sequence = 0;
  lastSeen = 0;

  constructor(readonly baseline: Baseline) {}

  rows(table: string): readonly Row[] {
    return this.own.get(table) ?? this.baseline.tables[table] ?? [];
  }

  get bytes(): number {
    return this.used;
  }

  /** The next value of an identity column: above every seeded one. */
  nextId(table: string): number {
    this.sequence += 1;
    const seeded = this.baseline.tables[table]?.reduce(
      (max, row) => Math.max(max, Number(row.id)),
      0,
    );
    return (seeded ?? 0) + this.sequence;
  }

  /**
   * Replaces a table's rows. `written` are the rows created or changed by this statement; the
   * caller hands in all changes of a statement together, so a refusal leaves nothing half done.
   */
  commit(changes: ReadonlyMap<string, TableChange>): void {
    let used = this.used;
    let writtenBytes = 0;
    const added = new Map<Row, number>();
    for (const { rows, before, written } of changes.values()) {
      for (const row of written) {
        const size = bytesOfRow(row);
        if (size > MAX_ROW_BYTES) throw new DemoRefused("too_long");
        added.set(row, size);
        used += size;
        writtenBytes += size;
        // More than both what may be held and what these rows can replace: no need to measure the rest.
        if (writtenBytes > 2 * MAX_SANDBOX_BYTES) throw new DemoRefused("full");
      }
      const kept = new Set(rows);
      for (const row of before) if (!kept.has(row)) used -= this.sizes.get(row) ?? 0;
    }
    if (used > MAX_SANDBOX_BYTES && used > this.used) throw new DemoRefused("full");
    for (const [table, { rows, before }] of changes) {
      const kept = new Set(rows);
      for (const row of before) if (!kept.has(row)) this.sizes.delete(row);
      this.own.set(table, rows);
    }
    for (const [row, size] of added) this.sizes.set(row, size);
    this.used = used;
  }

  /**
   * All of `run` or none of it, as a database function is: when it throws, the tables are what they
   * were before. Rows are never changed in place, so the lists of before are enough to go back to.
   */
  atomically<T>(run: () => T): T {
    const own = new Map(this.own);
    const sizes = new Map(this.sizes);
    const { used, sequence } = this;
    try {
      return run();
    } catch (error) {
      this.own.clear();
      for (const [table, rows] of own) this.own.set(table, rows);
      this.sizes.clear();
      for (const [row, size] of sizes) this.sizes.set(row, size);
      this.used = used;
      this.sequence = sequence;
      throw error;
    }
  }

  note<T extends Json>(name: string, fallback: T): T {
    return (this.notes.get(name)?.value as T | undefined) ?? fallback;
  }

  setNote(name: string, value: Json): void {
    const bytes = bytesOf(value);
    const used = this.used - (this.notes.get(name)?.bytes ?? 0) + bytes;
    if (used > MAX_SANDBOX_BYTES && used > this.used) throw new DemoRefused("full");
    this.notes.set(name, { value, bytes });
    this.used = used;
  }
}

export type TableChange = {
  readonly before: readonly Row[];
  readonly rows: readonly Row[];
  readonly written: readonly Row[];
};

export type SandboxStoreOptions = {
  readonly baseline: (anchor: number) => Baseline;
  readonly now?: () => number;
};

/** All sandboxes of this process, least recently used first. */
export class SandboxStore {
  private readonly sandboxes = new Map<string, Sandbox>();
  private readonly limiter: RateLimiter;
  private readonly now: () => number;

  constructor(private readonly options: SandboxStoreOptions) {
    this.now = options.now ?? Date.now;
    this.limiter = createRateLimiter(this.now);
  }

  get size(): number {
    return this.sandboxes.size;
  }

  baseline(visitor: Visitor | null): Baseline {
    return this.options.baseline(visitor?.anchor ?? this.now());
  }

  /** The visitor's sandbox if they have one. Any visit, reading included, keeps it alive. */
  find(visitor: Visitor | null): Sandbox | null {
    if (visitor === null) return null;
    this.sweep();
    const sandbox = this.sandboxes.get(visitor.id);
    if (sandbox === undefined) return null;
    this.touch(visitor.id, sandbox);
    return sandbox;
  }

  /** The visitor's sandbox, made on their first write. `ip` null means this machine: not limited. */
  open(visitor: Visitor | null, ip: string | null): Sandbox {
    if (visitor === null) throw new DemoRefused();
    const existing = this.find(visitor);
    // Every write comes through here, so the total is never more than one statement past the limit.
    this.evict();
    if (existing !== null) return existing;
    if (ip !== null && !this.limiter.check(ip, NEW_SANDBOX_LIMIT).ok) throw new DemoRefused("busy");
    const sandbox = new Sandbox(this.baseline(visitor));
    this.touch(visitor.id, sandbox);
    this.evict();
    return sandbox;
  }

  /** The least recently used sandboxes go while there are too many, or they hold too much. */
  private evict(): void {
    let total = 0;
    for (const sandbox of this.sandboxes.values()) total += sandbox.bytes;
    for (const [id, sandbox] of this.sandboxes) {
      if (this.sandboxes.size <= MAX_SANDBOXES && total <= MAX_TOTAL_BYTES) return;
      // Never the one in use, which `touch` put last.
      if (this.sandboxes.size === 1) return;
      this.sandboxes.delete(id);
      total -= sandbox.bytes;
    }
  }

  /** Forgets a visitor's changes. */
  reset(visitor: Visitor | null): void {
    if (visitor !== null) this.sandboxes.delete(visitor.id);
  }

  private touch(id: string, sandbox: Sandbox): void {
    sandbox.lastSeen = this.now();
    // Re-inserted last, so the map's own order is the order of use.
    this.sandboxes.delete(id);
    this.sandboxes.set(id, sandbox);
  }

  private sweep(): void {
    const cutoff = this.now() - SANDBOX_IDLE_MS;
    for (const [id, sandbox] of this.sandboxes) {
      if (sandbox.lastSeen > cutoff) return;
      this.sandboxes.delete(id);
    }
  }
}
