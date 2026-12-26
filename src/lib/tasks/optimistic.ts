/**
 * Optimistic draft tasks — the rows a panel paints *before* the server has an id for them.
 *
 * `SlideOverPanel`'s `draftTask` mints `<prefix><random uuid>` so React has a stable key while
 * `createTasks`/`createSubtask` are in flight; once the action answers, the panel swaps the
 * draft's id for the server's. Until that swap a draft row is **not
 * writable**: every mutation would fail its `uuid` zod parse with a misleading
 * "Estado inválido." — so surfaces either guard on this predicate (the panel's actions) or
 * mark the row (TaskItem's `data-optimistic`) so tests and readers can tell the two apart.
 */
export const TEMP_PREFIX = "optimistic:";

export function isOptimisticTaskId(id: string): boolean {
  return id.startsWith(TEMP_PREFIX);
}
