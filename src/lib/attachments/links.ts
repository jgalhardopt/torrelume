/**
 * The pure half of project links (ADR-0008 §3).
 *
 * `project_links.url` is constrained to `https://` in the database, so everything here assumes
 * the constraint exists and exists to fail *earlier* and with a readable message. Nothing in
 * this module performs I/O: `refreshGithubMeta` in `src/actions/links.ts` does the fetch and
 * hands the parsed JSON to `readGithubMeta`, which is what makes the cache rules testable
 * without a network.
 */
import { langTag } from "@/i18n/config";
import type { Json } from "@/lib/db/types";

export type LinkKind = "github" | "website" | "docs" | "other";

/** `meta` is refreshed at most once an hour (ADR-0008 §3: "never authoritative"). */
export const GITHUB_META_TTL_MS = 60 * 60 * 1000;

/** `https://` only, and short enough for the column (`between 12 and 2048`). */
export function isHttpsUrl(value: string): boolean {
  if (value.length < 12 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** `https://github.com/a/b` → `github.com`. Returns `""` for anything unparseable. */
export function hostnameOf(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * The kind a pasted URL gets when the caller does not say.
 *
 * Only GitHub is detected with confidence; `docs` is intentionally left to an explicit choice,
 * because "is this a docs site" is a guess and a wrong glyph is worse than a neutral one.
 */
export function detectLinkKind(value: string): LinkKind {
  const host = hostnameOf(value);
  if (host === "github.com" || host.endsWith(".github.com")) return "github";
  return host.length > 0 ? "website" : "other";
}

export type GithubRepo = { readonly owner: string; readonly repo: string };

const SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * `https://github.com/owner/repo(/tree/main…)` → `{ owner, repo }`, `null` for a profile, an
 * org page or anything with a segment that could escape the API path.
 */
export function parseGithubRepo(value: string): GithubRepo | null {
  if (detectLinkKind(value) !== "github") return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  const [owner, repo] = url.pathname.split("/").filter((part) => part.length > 0);
  if (owner === undefined || repo === undefined) return null;
  if (!SEGMENT.test(owner) || !SEGMENT.test(repo)) return null;

  return { owner, repo: repo.replace(/\.git$/, "") };
}

/** The GitHub API URL for a repo. Segments are encoded even though `SEGMENT` already ran. */
export const githubApiUrl = ({ owner, repo }: GithubRepo): string =>
  `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

/** The cached subset of `GET /repos/:owner/:repo` that the link row renders. */
export type GithubMeta = {
  readonly full_name: string | null;
  readonly description: string | null;
  readonly stars: number | null;
  readonly default_branch: string | null;
  readonly pushed_at: string | null;
  /** ISO-8601; the whole point of the column, since the TTL is read from it. */
  readonly fetched_at: string;
};

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

/**
 * Narrow the GitHub payload. Every field is optional because the API is not our contract.
 *
 * `stars` is read from either spelling so this doubles as the reader for what was already
 * stored: the API sends `stargazers_count`, the column holds the narrowed `stars`.
 */
export function readGithubMeta(payload: unknown, fetchedAt: string): GithubMeta {
  const body = (payload ?? {}) as Record<string, unknown>;
  const stars = body["stargazers_count"] ?? body["stars"];

  return {
    full_name: str(body["full_name"]),
    description: str(body["description"]),
    stars: typeof stars === "number" && Number.isFinite(stars) ? Math.trunc(stars) : null,
    default_branch: str(body["default_branch"]),
    pushed_at: str(body["pushed_at"]),
    fetched_at: fetchedAt,
  };
}

/** Read back what `readGithubMeta` stored. `null` when the column is still `{}`. */
export function metaOf(meta: Json | null | undefined): GithubMeta | null {
  if (meta === null || meta === undefined || typeof meta !== "object" || Array.isArray(meta)) {
    return null;
  }
  const record = meta as Record<string, unknown>;
  const fetchedAt = str(record["fetched_at"]);
  if (fetchedAt === null) return null;
  return readGithubMeta(record, fetchedAt);
}

/** `true` while the cached copy is younger than an hour, i.e. "do not call GitHub again". */
export function isMetaFresh(meta: Json | null | undefined, now: number = Date.now()): boolean {
  const parsed = metaOf(meta);
  if (parsed === null) return false;
  const at = Date.parse(parsed.fetched_at);
  return Number.isFinite(at) && now - at < GITHUB_META_TTL_MS;
}

const RELATIVE: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 365 * 24 * 60 * 60 * 1000],
  ["month", 30 * 24 * 60 * 60 * 1000],
  ["day", 24 * 60 * 60 * 1000],
  ["hour", 60 * 60 * 1000],
  ["minute", 60 * 1000],
];

/**
 * `2026-09-15T…` → `yesterday` / `3 days ago`. `Intl` rather than a hand-rolled table so the
 * wording and its plurals come from the platform, in the instance's language.
 */
export function relativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (iso === null || iso === undefined) return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";

  const delta = at - now;
  const format = new Intl.RelativeTimeFormat(langTag(), { numeric: "auto" });

  for (const [unit, ms] of RELATIVE) {
    if (Math.abs(delta) >= ms) return format.format(Math.round(delta / ms), unit);
  }
  return format.format(0, "minute");
}
