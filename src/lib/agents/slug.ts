import { OWNER_SLUG } from "./owner";

/** The assistant's row, created with the install; its key, chat and calls are tied to this slug. */
export const ASSISTANT_SLUG = "atlas";

export const AGENT_SLUG_MAX = 40;

/** The shape of every slug in the database (`tags`, `boards`): words joined by single dashes. */
export const AGENT_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Slugs that already mean somebody: the owner's row and the assistant's, and the two actor names
 * the audit log writes for the owner and for the app itself.
 */
const RESERVED: ReadonlySet<string> = new Set([OWNER_SLUG, ASSISTANT_SLUG, "admin", "torrelume"]);

export const isReservedAgentSlug = (slug: string): boolean => RESERVED.has(slug);

/** The owner and the assistant come with the install: they are renamed, never switched off. */
export const isBuiltInAgent = (slug: string): boolean =>
  slug === OWNER_SLUG || slug === ASSISTANT_SLUG;

/** A slug from a name: no accents, lower case, dashes. Empty when the name has no letter to use. */
export function agentSlugFrom(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, AGENT_SLUG_MAX)
    .replace(/^-+|-+$/g, "");
}
