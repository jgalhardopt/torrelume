/** The in-memory counterpart of `tasks_external_ref_guard` (migration 121), for the unit tests. */
interface CardRow {
  readonly id: string;
  readonly source: string | null;
  readonly external_ref: string | null;
  readonly deleted_at?: string | null;
}

export function guardExternalRef(tasks: readonly CardRow[], row: CardRow): void {
  if (row.external_ref === null) return;
  const taken = tasks.some(
    (task) =>
      task.id !== row.id &&
      task.external_ref === row.external_ref &&
      (task.deleted_at ?? null) === null &&
      (task.source === null || row.source === null || task.source !== row.source),
  );
  if (!taken) return;
  throw Object.assign(
    new Error('duplicate key value violates unique constraint "tasks_external_ref_live"'),
    { code: "23505" },
  );
}
