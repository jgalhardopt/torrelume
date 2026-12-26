import "server-only";

/**
 * The only Bifrost calls that give access: creating a mandate's virtual
 * key (the owner creates an `api` mandate, or "Nova chave" / resume / extend repair one that has none),
 * and the owner's "retomar" and "prolongar" on the Sentinela page (ADR-0021 D4: the sentinel and the
 * reconciler can pause and revoke, never grant).
 *
 * Deliberately a separate module from `./bifrost`: the reconciler, the ledger puller and
 * the sentinel worker image import that one, and it has no method that creates or enables a key.
 * Nothing but the admin's Server Actions (`src/actions/mandates.ts`, after `getAdminUser()`) imports
 * this file, so the worker image never bundles it.
 *
 * Calls ("verified" = tried against Bifrost v2.4; the rest is from its handler source):
 *   - mandate created       `POST /api/governance/virtual-keys  {name: "m-<mandate uuid>", …}`
 *                            → `{"message": …, "virtual_key": {"id": …, "value": "sk-bf-…"}}`
 *                            (verified; 409 = the name is taken, Bifrost source)
 *   - rollback              `DELETE /api/governance/virtual-keys/{id}` (verified; 404 = already gone)
 *   - resumed (owner)        `PUT /api/governance/virtual-keys/{id}  {"is_active": true}`  (verified)
 *   - expiry extended       `PUT /api/governance/virtual-keys/{id}  {"expires_at": …}`    (same
 *                            endpoint, not verified: best effort, reported)
 *   - budget edited (owner)  `PUT /api/governance/virtual-keys/{id}  {"budgets": […], "rate_limit": …}`
 *                            (verified: the full `budgets` list replaces the key's; best effort,
 *                            reported; it never touches `is_active`)
 * Same hygiene as `./bifrost`: credentials from the server env only, `redirect: "error"`, a timeout,
 * errors carry a kind and an HTTP status, never a body. A Bifrost response can carry a key's
 * plaintext: PUT/DELETE bodies are discarded unread, and the one body read (the POST) is cut down to
 * `{id, value}` at once. The value goes back to the caller once; nothing here logs (no logging at all).
 */
import { BifrostError, isGatewayKeyId, type FetchLike } from "./bifrost";

/* -------------------------------------------------------------------------- */
/* the POST body                                                              */
/* -------------------------------------------------------------------------- */

/** A mandate's limits as the database stored them: € per day and month, tokens per minute. */
export interface VirtualKeyLimitsSource {
  readonly eur_per_day: number | null;
  readonly eur_per_month: number | null;
  readonly tokens_per_minute: number | null;
}

/** What a virtual key is built from: the mandate as the database stored it. */
export interface VirtualKeyMandate extends VirtualKeyLimitsSource {
  readonly id: string;
  readonly allowed_models: readonly string[];
  readonly expires_at: string;
}

/** A `gateway_priced_models` row, as far as the key needs it: which provider serves the model. */
export interface PricedProvider {
  readonly model: string;
  readonly provider: string;
}

/** One Bifrost budget: € (the price sheet is in euros) per calendar day or month. */
export interface VirtualKeyBudget {
  readonly max_limit: number;
  readonly reset_duration: "1d" | "1M";
}

export interface VirtualKeyRateLimit {
  readonly token_max_limit: number;
  readonly token_reset_duration: "1m";
}

export interface VirtualKeySpec {
  readonly name: string;
  readonly metadata: { readonly mandate_id: string };
  readonly provider_configs: readonly {
    readonly provider: string;
    readonly allowed_models: readonly string[];
    /** Always `["*"]`: an empty list means no provider key may serve it (`no_key_supports_model`). */
    readonly key_ids: readonly ["*"];
  }[];
  readonly budgets?: readonly VirtualKeyBudget[];
  readonly rate_limit?: VirtualKeyRateLimit;
  readonly calendar_aligned: true;
  readonly expires_at: string;
}

/** The PUT body of a budget edit: the whole `budgets` list (it replaces the key's) and `rate_limit`. */
export interface VirtualKeyLimits {
  readonly budgets: readonly VirtualKeyBudget[];
  readonly rate_limit: VirtualKeyRateLimit;
}

export class VirtualKeySpecError extends Error {
  constructor(
    readonly reason: "unpriced_model" | "bad_mandate",
    /** Model ids (not secrets) the gateway does not price. */
    readonly models: readonly string[] = [],
  ) {
    super(`virtual key spec: ${reason}`);
    this.name = "VirtualKeySpecError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_SUFFIX_RE = /^[a-z0-9]{1,16}$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** The key's name: `m-<mandate uuid>`, plus a suffix when that name is taken (a repair). */
export function virtualKeyName(mandateId: string, suffix?: string): string {
  if (!UUID_RE.test(mandateId)) throw new VirtualKeySpecError("bad_mandate");
  if (suffix !== undefined && !NAME_SUFFIX_RE.test(suffix)) {
    throw new VirtualKeySpecError("bad_mandate");
  }
  return `m-${mandateId.toLowerCase()}${suffix === undefined ? "" : `-${suffix}`}`;
}

const finiteEur = (value: number | null): number | null => {
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new VirtualKeySpecError("bad_mandate");
  return n;
};

/**
 * The mandate's € per day and per month as Bifrost budgets (`1d`, `1M`), only the ones that are set,
 * and its tokens/min as the rate limit (null when unset). The one place both the create body and a
 * budget edit build them, so the reconciler (`budgetsOffMandate`) sees the same figures either way.
 */
function limitsOf(mandate: VirtualKeyLimitsSource): {
  budgets: VirtualKeyBudget[];
  rateLimit: VirtualKeyRateLimit | null;
} {
  const day = finiteEur(mandate.eur_per_day);
  const month = finiteEur(mandate.eur_per_month);
  const budgets: VirtualKeyBudget[] = [
    ...(day === null ? [] : [{ max_limit: day, reset_duration: "1d" as const }]),
    ...(month === null ? [] : [{ max_limit: month, reset_duration: "1M" as const }]),
  ];
  const tpm = mandate.tokens_per_minute;
  if (tpm !== null && (!Number.isInteger(tpm) || tpm <= 0)) {
    throw new VirtualKeySpecError("bad_mandate");
  }
  return {
    budgets,
    rateLimit: tpm === null ? null : { token_max_limit: tpm, token_reset_duration: "1m" },
  };
}

/**
 * The PUT body for "Editar orçamento": the full `budgets` list, which
 * replaces the key's, and the rate limit. Refused (`bad_mandate`,
 * before any request) when it would leave the key with no € budget or no rate limit: this call never
 * uncaps a key, and `mandate_set_budget` (086) never stores such a mandate. `reset_budget_usage` is
 * not sent: the spend counted so far stays counted.
 */
export function virtualKeyLimits(mandate: VirtualKeyLimitsSource): VirtualKeyLimits {
  const { budgets, rateLimit } = limitsOf(mandate);
  if (budgets.length === 0 || rateLimit === null) throw new VirtualKeySpecError("bad_mandate");
  return { budgets, rate_limit: rateLimit };
}

/**
 * The POST body for a mandate's virtual key: exactly the mandate's models, grouped by the provider
 * the price list names (the model id sent without its `<provider>/` prefix when it has one), its €
 * per day and per month as budgets, its tokens/min as the rate limit (only the ones that are set),
 * calendar-aligned, expiring with the mandate. Never `allowed_models: ["*"]`. A model the gateway
 * does not price is refused (mint_mandate_key would refuse the mandate anyway).
 */
export function virtualKeySpec(
  mandate: VirtualKeyMandate,
  priced: readonly PricedProvider[],
  options: { readonly nameSuffix?: string } = {},
): VirtualKeySpec {
  const name = virtualKeyName(mandate.id, options.nameSuffix);
  const expiry = Date.parse(mandate.expires_at);
  if (!Number.isFinite(expiry)) throw new VirtualKeySpecError("bad_mandate");
  const models = [...new Set(mandate.allowed_models)];
  if (models.length === 0) throw new VirtualKeySpecError("bad_mandate");

  const providerOf = new Map(priced.map((row) => [row.model, row.provider]));
  const unpriced = models.filter((model) => !providerOf.has(model)).sort();
  if (unpriced.length > 0) throw new VirtualKeySpecError("unpriced_model", unpriced);

  const byProvider = new Map<string, Set<string>>();
  for (const model of models) {
    const provider = providerOf.get(model) as string;
    if (!PROVIDER_RE.test(provider)) throw new VirtualKeySpecError("bad_mandate");
    const prefix = `${provider}/`;
    const served = model.startsWith(prefix) ? model.slice(prefix.length) : model;
    if (served.length === 0 || served === "*") throw new VirtualKeySpecError("bad_mandate");
    const set = byProvider.get(provider) ?? new Set<string>();
    set.add(served);
    byProvider.set(provider, set);
  }

  const { budgets, rateLimit } = limitsOf(mandate);

  return {
    name,
    metadata: { mandate_id: mandate.id.toLowerCase() },
    provider_configs: [...byProvider.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([provider, set]) => ({
        provider,
        allowed_models: [...set].sort(),
        key_ids: ["*"] as const,
      })),
    ...(budgets.length === 0 ? {} : { budgets }),
    ...(rateLimit === null ? {} : { rate_limit: rateLimit }),
    calendar_aligned: true,
    // Never later than the mandate (Date drops the microseconds Postgres keeps).
    expires_at: new Date(expiry).toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* the client                                                                 */
/* -------------------------------------------------------------------------- */

/** A created virtual key: its id (stored on the mandate) and its value (shown once, never kept). */
export interface CreatedVirtualKey {
  readonly id: string;
  readonly value: string;
}

export interface GatewayGrant {
  createVirtualKey(spec: VirtualKeySpec): Promise<CreatedVirtualKey>;
  /** Rollback of a key that could not be bound; a key that is already gone (404) is fine. */
  deleteVirtualKey(id: string): Promise<void>;
  enableVirtualKey(id: string): Promise<void>;
  setVirtualKeyExpiry(id: string, expiresAt: string): Promise<void>;
  /**
   * "Editar orçamento": replaces the key's budgets and sets its rate limit (`virtualKeyLimits`).
   * Never enables a key: a disabled key stays disabled.
   */
  setVirtualKeyLimits(id: string, limits: VirtualKeyLimitsSource): Promise<void>;
}

export interface GatewayGrantConfig {
  readonly baseUrl: string;
  readonly user: string;
  readonly password: string;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
/** A create response is one key; anything far larger is not one. */
const MAX_CREATE_BODY = 256 * 1024;
const KEY_VALUE_RE = /^sk-bf-[A-Za-z0-9_-]{8,200}$/;
const KEYS_PATH = "/api/governance/virtual-keys";

export function createGatewayGrant(
  config: GatewayGrantConfig,
  doFetch: FetchLike = fetch,
): GatewayGrant {
  const base = new URL(config.baseUrl);
  if (base.protocol !== "http:" && base.protocol !== "https:")
    throw new BifrostError("bad_response");
  const auth = `Basic ${Buffer.from(`${config.user}:${config.password}`, "utf8").toString("base64")}`;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const keyPath = (id: string): string => {
    if (!isGatewayKeyId(id)) throw new BifrostError("bad_response");
    return `${KEYS_PATH}/${encodeURIComponent(id)}`;
  };

  /**
   * One request under one timeout (the body read included). A non-2xx answer is discarded unread
   * and becomes a kind + status; a 2xx is handed to `read` (or discarded when there is none).
   */
  async function send<T>(
    method: "POST" | "PUT" | "DELETE",
    path: string,
    body: unknown,
    read?: (response: Response) => Promise<T>,
  ): Promise<T | undefined> {
    const url = new URL(path, base);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response: Response;
      try {
        response = await doFetch(url, {
          method,
          headers: {
            authorization: auth,
            accept: "application/json",
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal,
          redirect: "error",
          cache: "no-store",
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError")
          throw new BifrostError("timeout");
        throw new BifrostError("unreachable");
      }
      if (!response.ok || read === undefined) {
        await discard(response);
        if (response.status === 401 || response.status === 403) {
          throw new BifrostError("auth_failed", response.status);
        }
        if (!response.ok) throw new BifrostError("http_error", response.status);
        return undefined;
      }
      try {
        return await read(response);
      } catch (error) {
        if (error instanceof BifrostError) throw error;
        if (error instanceof Error && error.name === "AbortError")
          throw new BifrostError("timeout");
        throw new BifrostError("bad_response", response.status);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** `{id, value}` out of the create response, and nothing else of it. */
  async function readCreated(response: Response): Promise<CreatedVirtualKey> {
    const text = await response.text();
    if (text.length > MAX_CREATE_BODY) throw new BifrostError("bad_response", response.status);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new BifrostError("bad_response", response.status);
    }
    const vk =
      parsed !== null && typeof parsed === "object"
        ? (parsed as { virtual_key?: unknown }).virtual_key
        : undefined;
    const id = vk !== null && typeof vk === "object" ? (vk as { id?: unknown }).id : undefined;
    const value =
      vk !== null && typeof vk === "object" ? (vk as { value?: unknown }).value : undefined;
    if (!isGatewayKeyId(id) || typeof value !== "string" || !KEY_VALUE_RE.test(value)) {
      throw new BifrostError("bad_response", response.status);
    }
    return { id, value };
  }

  const put = async (id: string, body: Record<string, unknown>): Promise<void> => {
    await send("PUT", keyPath(id), body);
  };

  return {
    async createVirtualKey(spec) {
      const created = await send("POST", KEYS_PATH, spec, readCreated);
      if (created === undefined) throw new BifrostError("bad_response");
      return created;
    },
    async deleteVirtualKey(id) {
      try {
        await send("DELETE", keyPath(id), undefined);
      } catch (error) {
        if (error instanceof BifrostError && error.kind === "http_error" && error.status === 404) {
          return;
        }
        throw error;
      }
    },
    enableVirtualKey: (id) => put(id, { is_active: true }),
    setVirtualKeyExpiry: (id, expiresAt) => {
      const at = Date.parse(expiresAt);
      if (!Number.isFinite(at)) throw new BifrostError("bad_response");
      return put(id, { expires_at: new Date(at).toISOString() });
    },
    setVirtualKeyLimits: async (id, limits) => {
      // Built (and refused) before the request: a body that would uncap the key is never sent.
      const body = virtualKeyLimits(limits);
      await put(id, { budgets: body.budgets, rate_limit: body.rate_limit });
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

/** Null when the gateway is not installed (LLM_ADMIN_URL / user / password absent). */
export function gatewayGrantFromEnv(
  env: Record<string, string | undefined> = process.env,
): GatewayGrant | null {
  const baseUrl = env.LLM_ADMIN_URL?.trim();
  const user = env.LLM_ADMIN_USER?.trim();
  const password = env.LLM_ADMIN_PASSWORD;
  if (!baseUrl || !user || !password) return null;
  return createGatewayGrant({ baseUrl, user, password });
}

/** What the page says about the gateway step of an action. */
export type GatewayStep = "done" | "not_needed" | "not_configured" | "failed";

export async function runGatewayStep(
  gatewayKeyId: string | null,
  step: (grant: GatewayGrant, id: string) => Promise<void>,
  grant: GatewayGrant | null = gatewayGrantFromEnv(),
): Promise<GatewayStep> {
  if (gatewayKeyId === null) return "not_needed";
  if (grant === null) return "not_configured";
  try {
    await step(grant, gatewayKeyId);
    return "done";
  } catch {
    return "failed";
  }
}
