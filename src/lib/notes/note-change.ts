/**
 * The pure half of the notes catch-up: one delivered change applied to a list
 * of notes. Kept out of `./live` (the Realtime wiring, which panel tests replace) so the panel
 * and its tests share the real thing.
 */
import type { Tables } from "@/lib/db/types";

type ProjectNoteRow = Tables<"project_notes">;

/** One delivered change to a project's notes. */
export type NoteChange =
  | { readonly kind: "upsert"; readonly note: ProjectNoteRow }
  | { readonly kind: "delete"; readonly id: string };

/** Newest first, ties by id: the order the panel lists notes in. */
export const byNewest = (a: ProjectNoteRow, b: ProjectNoteRow): number =>
  a.created_at === b.created_at ? b.id.localeCompare(a.id) : a.created_at < b.created_at ? 1 : -1;

/** For a note we never had, delivered without its text: empty until the next read brings it. */
const NO_BODY = { body_md: "" } as const;

/**
 * Apply one change to a list of notes, newest first. Pure. Changes are applied in the order they
 * are given, which is delivery order, which is commit order (one channel): the version applied
 * last is the one the database ended with. No `updated_at` comparison:
 * `moddatetime` stamps a transaction's start, so of two overlapping writes the one committed last
 * can carry the older stamp, and the stamps were only compared to the millisecond. Applying a
 * version the list already holds leaves it as it was; a delete of a note that is gone is a no-op.
 *
 * A change goes over the note we have, not in its place: Postgres leaves a long `body_md` out of an
 * update that did not touch it (TOAST), and Realtime then delivers the row without that key.
 */
export function applyNoteChange(
  notes: readonly ProjectNoteRow[],
  change: NoteChange,
): readonly ProjectNoteRow[] {
  if (change.kind === "delete") {
    return notes.some((row) => row.id === change.id)
      ? notes.filter((row) => row.id !== change.id)
      : notes;
  }
  const { note } = change;
  if (!notes.some((row) => row.id === note.id)) {
    return [{ ...NO_BODY, ...note }, ...notes].sort(byNewest);
  }
  return notes.map((row) => (row.id === note.id ? { ...row, ...note } : row));
}
