/**
 * What the admin reads when the database refuses a write.
 *
 * The Server Actions used to hand PostgREST's own text to the screen ("duplicate key value
 * violates unique constraint…", "new row violates row-level security policy…"): raw English,
 * against ADR-0022 D10, and of no use to the person reading it. The screen now gets a pt-PT
 * sentence chosen by the Postgres / PostgREST error code; the original text goes to the server
 * log, where it helps.
 */
import { tr } from "@/i18n/canvas";
import { DEMO_MODE } from "@/lib/demo/flag";
export interface DbErrorLike {
  readonly message?: string;
  readonly code?: string;
}

export function dbErrorMessage(error: DbErrorLike | null | undefined): string {
  const code = error?.code ?? "";
  // The demo says itself what it does not offer (`src/lib/demo/refusal.ts`), and it is no fault.
  if (DEMO_MODE && code === "DEMO" && error?.message) return error.message;
  if (error?.message) console.error(`torrelume db: ${code ? `${code} ` : ""}${error.message}`);
  if (code === "23505") return tr("A record with these details already exists.");
  if (code === "23503") return tr("A record linked to this one no longer exists. Reload the page.");
  if (code === "23502" || code === "23514" || code === "22P02" || code === "22001") {
    return tr("The server rejected the data. Check the fields and try again.");
  }
  // The rules for other people say which one it was (migration 161).
  if (code === "42501") {
    const message = error?.message ?? "";
    if (message.startsWith("agent_holds_task")) {
      return tr(
        "An agent is working on this task or waiting for an answer. Wait until it is done.",
      );
    }
    if (message.startsWith("assignee_not_allowed")) {
      return tr("You cannot give the task to this person or agent.");
    }
    if (message.startsWith("not_yours_to_set") || message.startsWith("parent_not_allowed")) {
      return tr("Your access does not allow this change.");
    }
  }
  if (code === "42501" || code.startsWith("PGRST3")) {
    return tr("You do not have permission for this. Sign in again.");
  }
  if (code === "57014") return tr("The database took too long. Try again.");
  return tr("The database did not accept the operation. Try again shortly.");
}

/**
 * The same idea for Supabase Storage. A `StorageError` (signing an upload,
 * listing, removing) carries no SQLSTATE, so `dbErrorMessage` would blame the database for an
 * outage of the file store. The screen gets one neutral pt-PT sentence about the file storage;
 * the original text and HTTP status go to the server log.
 */
export interface StorageErrorLike {
  readonly message?: string;
  readonly status?: number | undefined;
  readonly statusCode?: string | undefined;
}

export function storageErrorMessage(error: StorageErrorLike | null | undefined): string {
  const status = error?.statusCode ?? (error?.status === undefined ? "" : String(error.status));
  if (error?.message)
    console.error(`torrelume storage: ${status ? `${status} ` : ""}${error.message}`);
  return tr("File storage did not accept the operation. Try again shortly.");
}
