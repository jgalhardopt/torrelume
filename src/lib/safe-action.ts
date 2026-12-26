import { tr } from "@/i18n/common";
import type { ActionError } from "@/actions/projects";

/**
 * A rejected Server Action must not take the page down with it.
 *
 * A Server Action invoked from a React transition (`startTransition(async () => {
 * const result = await action() })`) rejects when the request never completes: the
 * deploy restarts the server, the network blinks, Caddy answers 502. React re-throws
 * a rejection that escapes an async transition during render, so the whole workspace
 * lands on the error boundary and the operator has to refresh by hand.
 *
 * `safeAction` wraps the call and turns a rejection into the same `{ ok: false, error }`
 * envelope the actions already return, so the per-surface error handling keeps working
 * and the pending/busy state always clears.
 */
export const ACTION_OFFLINE_ERROR: ActionError = {
  code: "internal_error",
  message: tr("No connection to the server. Try again."),
};

export async function safeAction<T extends { readonly ok: boolean }>(
  call: () => Promise<T>,
): Promise<T | { readonly ok: false; readonly error: ActionError }> {
  try {
    return await call();
  } catch (error) {
    console.error("torrelume action: server action rejected", error);
    return { ok: false, error: ACTION_OFFLINE_ERROR };
  }
}
