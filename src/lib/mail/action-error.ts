import "server-only";

/**
 * Correio — a mail failure as the app's action envelope. The mail library throws
 * `MailError` (or whatever imapflow/nodemailer/Supabase threw); actions and routes never let that
 * reach the browser as a digest. The envelope keeps the four `ActionErrorCode`s and carries the mail
 * code in `details.mailCode`, so the panel can tell "wrong password" from "server unreachable". The
 * message is the fixed PT-PT text from `errors.ts`, never the server's own reply; anything
 * unclassified (`server_error`) is logged here with its cause, for the server journal only.
 */
import type { ActionError } from "@/actions/projects";

import { toClientError, type MailErrorCode } from "./errors";

export type MailActionError = ActionError & { readonly details?: { mailCode: MailErrorCode } };

export function mailActionError(err: unknown): MailActionError {
  const { code, message } = toClientError(err);
  const actionCode: ActionError["code"] =
    code === "not_found" || code === "no_folder"
      ? "not_found"
      : code === "invalid" || code === "too_large"
        ? "validation_failed"
        : "internal_error";
  if (code === "server_error") console.error("torrelume mail: unclassified failure", err);
  return { code: actionCode, message, details: { mailCode: code } };
}
