import { log } from "@/lib/log";

/**
 * One failed read must not take the whole page down, and must not look like an empty
 * list. A section's loader either gives its data or `{ ok: false }`; the page draws an
 * `ErrorState` with a retry in that section and keeps the others.
 */
export type Loaded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

export async function attempt<T>(what: string, load: () => Promise<T>): Promise<Loaded<T>> {
  try {
    return { ok: true, value: await load() };
  } catch (error) {
    log("error", "settings.load_failed", {
      what,
      message: error instanceof Error ? error.message : String(error),
    });
    return { ok: false };
  }
}
