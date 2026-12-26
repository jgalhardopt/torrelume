/**
 * The few Bifrost admin calls torrelume makes (`GET/PUT/DELETE
 * /api/governance/virtual-keys`, `GET /api/logs`, `GET /api/logs/dropped`, `GET /api/rss/settings`).
 *
 * Bifrost's admin API returns every virtual key's **plaintext value**, so this module is
 * the only place that ever holds an admin response, and it never lets one out: each method parses
 * the JSON, copies the named fields it needs into a fresh object (never `value`), and drops the rest.
 * Errors carry a kind and an HTTP status, never a body. Bodies of PUT/DELETE are discarded unread.
 *
 * There is no method that creates or enables a key: granting is the owner's admin session, and
 * the reconciler that uses this client can only take access away.
 */

export type FetchLike = typeof fetch;

export interface BifrostAdminConfig {
  /**
   * The app: http://torrelume-llm:8080 on torrelume-llm-admin, with the admin credential. The ledger puller:
   * http://torrelume-llm-ledger-proxy:8081 and NO credential (the proxy injects it, GET /api/logs only).
   */
  readonly baseUrl: string;
  readonly user?: string | null;
  readonly password?: string | null;
  readonly timeoutMs?: number;
}

export type BifrostErrorKind =
  "unreachable" | "timeout" | "auth_failed" | "http_error" | "bad_response";

export class BifrostError extends Error {
  constructor(
    readonly kind: BifrostErrorKind,
    readonly status: number | null = null,
  ) {
    super(`bifrost: ${kind}${status === null ? "" : ` (HTTP ${status})`}`);
    this.name = "BifrostError";
  }
}

export interface VirtualKeyProvider {
  readonly provider: string;
  readonly allowedModels: readonly string[];
  /** Provider keys the virtual key may use; null when the response does not say. */
  readonly keyIds: readonly string[] | null;
}

export interface VirtualKeyBudget {
  readonly maxLimit: number;
  readonly resetDuration: string;
  /** What the gateway has counted against this budget since `lastReset` (€, the datasheet is €). */
  readonly currentUsage: number | null;
  readonly lastReset: string | null;
}

/** The key list, read to the end: what could be used, and what could not (reported as drift). */
export interface VirtualKeyList {
  readonly keys: readonly VirtualKeyInfo[];
  /** Ids (as sent) of keys whose id the client refuses to put in a URL. */
  readonly badIds: readonly string[];
  /** Keys that could not be read at all (no id, not an object). */
  readonly unparsed: number;
  /** False when the list could not be read to its end (too many pages, a repeating page). */
  readonly complete: boolean;
}

/** A virtual key as the reconciler sees it: identifiers and limits, never the key value. */
export interface VirtualKeyInfo {
  readonly id: string;
  readonly name: string | null;
  readonly isActive: boolean | null;
  readonly expiresAt: string | null;
  readonly providers: readonly VirtualKeyProvider[];
  readonly budgets: readonly VirtualKeyBudget[];
  readonly tokenMaxLimit: number | null;
}

/** One per-call row of `GET /api/logs` (content is never logged: `disable_content_logging`). */
export interface BifrostLogRow {
  readonly id: string;
  readonly timestamp: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly status: string | null;
  readonly virtualKeyId: string | null;
  readonly latencyMs: number | null;
  readonly promptTokens: number | null;
  readonly cachedReadTokens: number | null;
  readonly completionTokens: number | null;
  /** € (the datasheet is in euros). May be NaN/∞/negative in a broken row: the mapper decides. */
  readonly cost: number | null;
  readonly errorType: string | null;
  readonly summary: string | null;
}

export interface LogPage {
  readonly rows: readonly BifrostLogRow[];
  readonly total: number | null;
}

export interface BifrostAdmin {
  /** Every key, page by page to the end; never drops one silently (see VirtualKeyList). */
  listVirtualKeys(): Promise<VirtualKeyList>;
  disableVirtualKey(id: string): Promise<void>;
  deleteVirtualKey(id: string): Promise<void>;
  listLogs(query: { start: string; end: string; offset: number; limit: number }): Promise<LogPage>;
  droppedLogs(): Promise<number | null>;
  newsFeedEnabled(): Promise<boolean | null>;
}

const KEY_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const KEY_PAGE = 100;
const KEY_PAGES_MAX = 200;
const DEFAULT_TIMEOUT_MS = 10_000;

export function isGatewayKeyId(value: unknown): value is string {
  return typeof value === "string" && KEY_ID_RE.test(value);
}

/* -------------------------------------------------------------------------- */
/* picking fields out of untrusted JSON                                       */
/* -------------------------------------------------------------------------- */

type Json = Record<string, unknown>;

const obj = (value: unknown): Json | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown, max = 200): string | null =>
  typeof value === "string" && value.length > 0 ? value.slice(0, max) : null;
/** A number as Bifrost sent it (NaN and ∞ included: the ledger mapper treats them as an error row). */
const num = (value: unknown): number | null => {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return null;
};
const strings = (value: unknown): string[] =>
  arr(value)
    .map((item) => text(item, 160))
    .filter((item): item is string => item !== null);

function pickProvider(raw: unknown): VirtualKeyProvider | null {
  const p = obj(raw);
  const provider = text(p?.provider, 40);
  if (!p || !provider) return null;
  let keyIds: string[] | null = null;
  if (Array.isArray(p.key_ids)) keyIds = strings(p.key_ids);
  else if (Array.isArray(p.keys)) {
    keyIds = arr(p.keys)
      .map((k) => (typeof k === "string" ? k : (text(obj(k)?.key_id) ?? text(obj(k)?.id))))
      .filter((k): k is string => k !== null);
  }
  return { provider, allowedModels: strings(p.allowed_models), keyIds };
}

function pickBudgets(raw: Json): VirtualKeyBudget[] {
  const list = Array.isArray(raw.budgets) ? raw.budgets : raw.budget ? [raw.budget] : [];
  return list.flatMap((item) => {
    const b = obj(item);
    const maxLimit = num(b?.max_limit);
    const resetDuration = text(b?.reset_duration, 16);
    const usage = num(b?.current_usage);
    return maxLimit !== null && Number.isFinite(maxLimit) && resetDuration
      ? [
          {
            maxLimit,
            resetDuration,
            currentUsage: usage !== null && Number.isFinite(usage) ? usage : null,
            lastReset: text(b?.last_reset, 40),
          },
        ]
      : [];
  });
}

export function pickVirtualKey(raw: unknown): VirtualKeyInfo | null {
  const k = obj(raw);
  if (!k || !isGatewayKeyId(k.id)) return null;
  const rate = obj(k.rate_limit);
  const tokenMax = num(rate?.token_max_limit);
  return {
    id: k.id,
    name: text(k.name, 120),
    isActive: typeof k.is_active === "boolean" ? k.is_active : null,
    expiresAt: text(k.expires_at, 40),
    providers: arr(k.provider_configs)
      .map(pickProvider)
      .filter((p): p is VirtualKeyProvider => p !== null),
    budgets: pickBudgets(k),
    tokenMaxLimit: tokenMax !== null && Number.isFinite(tokenMax) ? tokenMax : null,
  };
}

export function pickLogRow(raw: unknown): BifrostLogRow | null {
  const r = obj(raw);
  const id = text(r?.id, 200);
  if (!r || !id) return null;
  const usage = obj(r.token_usage);
  const details = obj(usage?.prompt_tokens_details);
  const errorDetails = obj(r.error_details);
  return {
    id,
    timestamp: text(r.timestamp, 64),
    provider: text(r.provider, 64),
    model: text(r.model, 160),
    status: text(r.status, 32),
    virtualKeyId: text(r.virtual_key_id, 100),
    latencyMs: num(r.latency),
    promptTokens: num(usage?.prompt_tokens),
    cachedReadTokens: num(details?.cached_read_tokens ?? details?.cached_tokens),
    completionTokens: num(usage?.completion_tokens),
    cost: num(r.cost ?? obj(usage?.cost)?.total_cost),
    errorType: text(errorDetails?.type ?? r.error_type, 64),
    summary: text(r.content_summary, 200),
  };
}

/* -------------------------------------------------------------------------- */
/* the client                                                                 */
/* -------------------------------------------------------------------------- */

export function createBifrostAdmin(
  config: BifrostAdminConfig,
  doFetch: FetchLike = fetch,
): BifrostAdmin {
  const base = new URL(config.baseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:")
    throw new BifrostError("bad_response");
  const auth =
    config.user && config.password
      ? `Basic ${Buffer.from(`${config.user}:${config.password}`, "utf8").toString("base64")}`
      : null;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call(
    method: "GET" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const url = new URL(path, base);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(url, {
        method,
        headers: {
          ...(auth === null ? {} : { authorization: auth }),
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
        redirect: "error",
        cache: "no-store",
      });
      if (response.status === 401 || response.status === 403) {
        await discard(response);
        throw new BifrostError("auth_failed", response.status);
      }
      if (!response.ok) {
        await discard(response);
        throw new BifrostError("http_error", response.status);
      }
      return response;
    } catch (error) {
      if (error instanceof BifrostError) throw error;
      if (error instanceof Error && error.name === "AbortError") throw new BifrostError("timeout");
      throw new BifrostError("unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  async function json(method: "GET", path: string): Promise<unknown> {
    const response = await call(method, path);
    try {
      return await response.json();
    } catch {
      throw new BifrostError("bad_response", response.status);
    }
  }

  const keyPath = (id: string): string => {
    if (!isGatewayKeyId(id)) throw new BifrostError("bad_response");
    return `/api/governance/virtual-keys/${encodeURIComponent(id)}`;
  };

  return {
    async listVirtualKeys() {
      const keys: VirtualKeyInfo[] = [];
      const badIds: string[] = [];
      const seen = new Set<string>();
      let unparsed = 0;
      let complete = false;
      for (let page = 0; page < KEY_PAGES_MAX; page += 1) {
        const body = obj(
          await json(
            "GET",
            `/api/governance/virtual-keys?limit=${KEY_PAGE}&offset=${page * KEY_PAGE}`,
          ),
        );
        // Bifrost v2.4.0 answers `"virtual_keys": null` (a nil Go slice) when there is no key at all
        // on the page: an empty page, not a malformed one.
        const pageKeys: unknown =
          body && body.virtual_keys === null && num(body.total_count) === 0
            ? []
            : body?.virtual_keys;
        if (!body || !Array.isArray(pageKeys)) throw new BifrostError("bad_response");
        let fresh = 0;
        for (const raw of pageKeys) {
          const id = obj(raw)?.id;
          if (typeof id === "string" && seen.has(id)) continue;
          if (typeof id === "string") seen.add(id);
          fresh += 1;
          const key = pickVirtualKey(raw);
          if (key) keys.push(key);
          else if (typeof id === "string" && id.length > 0) badIds.push(id.slice(0, 120));
          else unparsed += 1;
        }
        // `count` is the length of this page in Bifrost v2.4.0, not the total:
        // reading it as the total stopped the walk after the first full page.
        const total = num(body.total_count ?? obj(body.pagination)?.total_count);
        // The end: a short page, a page with nothing new (pagination ignored), or the total reached.
        if (pageKeys.length < KEY_PAGE || fresh === 0 || (total !== null && seen.size >= total)) {
          complete = true;
          break;
        }
      }
      return { keys, badIds, unparsed, complete };
    },
    async disableVirtualKey(id) {
      await discard(await call("PUT", keyPath(id), { is_active: false }));
    },
    async deleteVirtualKey(id) {
      await discard(await call("DELETE", keyPath(id)));
    },
    async listLogs(query) {
      const params = new URLSearchParams({
        start_time: query.start,
        end_time: query.end,
        sort_by: "timestamp",
        order: "asc",
        limit: String(Math.max(1, Math.min(1000, Math.floor(query.limit)))),
        offset: String(Math.max(0, Math.floor(query.offset))),
      });
      const body = obj(await json("GET", `/api/logs?${params.toString()}`));
      if (!body || !Array.isArray(body.logs)) throw new BifrostError("bad_response");
      const total = num(obj(body.pagination)?.total_count);
      return {
        rows: body.logs.map(pickLogRow).filter((r): r is BifrostLogRow => r !== null),
        total: total !== null && Number.isFinite(total) ? total : null,
      };
    },
    async droppedLogs() {
      const body = obj(await json("GET", "/api/logs/dropped"));
      const dropped = num(body?.dropped_requests);
      return dropped !== null && Number.isFinite(dropped) ? dropped : null;
    },
    async newsFeedEnabled() {
      const body = obj(await json("GET", "/api/rss/settings"));
      return typeof body?.enabled === "boolean" ? body.enabled : null;
    },
  };
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* nothing to free */
  }
}
