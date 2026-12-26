/**
 * Tag normalisation for `project_notes.tags` (docs/01 §9.10).
 *
 * `tags` is a `text[]` with no constraint beyond "it is an array", because the shape of a tag is
 * a *product* rule, not a storage one: the admin types them into a field, an agent posts them as
 * JSON, and neither should be able to create `Infra`, `infra ` and `#infra` as three different
 * buckets. One normaliser, applied by every writer (`src/actions/notes.ts` and the guest notes
 * API), is what makes `tags @> '{infra}'` a reliable filter.
 *
 * It corrects rather than rejects: a note that arrives with eleven sloppy tags is worth keeping
 * with ten tidy ones. The only thing that can fail validation is a payload that is not an array
 * of strings at all, and Zod catches that before this function is reached.
 */
import { NOTE_TAG_MAX, NOTE_TAGS_MAX } from "@/lib/contracts/share";

/**
 * trim → drop a leading `#` → collapse inner whitespace → lowercase → truncate to 32 → dedupe,
 * first occurrence wins → at most 10.
 *
 * `toLowerCase()`, never the locale-aware form: a stored tag must not depend on the language of the
 * instance that wrote it.
 */
export function normaliseTags(input: readonly string[] | null | undefined): string[] {
  if (input === null || input === undefined) return [];

  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of input) {
    if (typeof raw !== "string") continue;

    const tag = raw
      .trim()
      .replace(/^#+/, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .slice(0, NOTE_TAG_MAX)
      .trim();

    if (tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length === NOTE_TAGS_MAX) break;
  }

  return out;
}

export { NOTE_TAG_MAX, NOTE_TAGS_MAX };
