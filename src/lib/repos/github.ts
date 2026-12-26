/**
 * The pure half of the project ↔ GitHub repo bridge (ADR-0017).
 *
 * `project_repos.repo_url` is stored normalised to `https://github.com/<owner>/<name>`
 * (no trailing slash, no `.git` suffix) and the database checks enforce exactly that
 * shape. This module is what produces the normal form; keeping it I/O-free means the
 * rules are testable without a network and the same function can run in the action,
 * the delegate core and the form.
 */

/** One normalised repo, exactly the two fields the bridge payload carries (docs/02 §6.1). */
export type ProjectRepoRef = {
  /** `https://github.com/owner/name` */
  readonly url: string;
  /** `owner/name` — the clone-cache key and the brief label. */
  readonly name: string;
};

/** A GitHub path segment: what `owner`/`name` may contain (`repo_url` check in docs/01 §9.13). */
const SEGMENT = /^[A-Za-z0-9_.-]+$/;

/** The hard cap in docs/01 §9.13, shared by the action and the panel so they cannot drift. */
export const MAX_PROJECT_REPOS = 2;

/**
 * Normalise a pasted GitHub repo URL.
 *
 * Accepts `https://github.com/owner/name`, with an optional trailing slash and an
 * optional `.git` suffix (the two shapes a browser or `git clone` produces), and
 * returns the canonical `{ url, name }`. Returns `null` for anything that is not a
 * repository root: a profile/org page, a `/tree/...` deep link, another host, or a
 * segment that could escape the GitHub path.
 *
 * Never throws — the caller turns `null` into a field error.
 */
export function parseProjectRepoUrl(value: string): ProjectRepoRef | null {
  const raw = value.trim();
  if (raw.length === 0 || raw.length > 2048) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== "https:") return null;
  if (url.hostname !== "github.com") return null;
  // A query or a fragment is not part of a repository's identity.
  if (url.search.length > 0 || url.hash.length > 0) return null;

  const segments = url.pathname.split("/").filter((part) => part.length > 0);
  if (segments.length !== 2) return null;

  const owner = segments[0] as string;
  const repo = (segments[1] as string).replace(/\.git$/, "");

  if (!SEGMENT.test(owner) || !SEGMENT.test(repo)) return null;

  const name = `${owner}/${repo}`;
  return { url: `https://github.com/${name}`, name };
}
