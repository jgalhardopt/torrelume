import { tr } from "@/i18n/agents";
import type { PostKanbanErrorCode } from "./client";

/**
 * What a failed call to the Hermes bridge reads as on screen, in pt-PT. The bridge's
 * own text ("hermes: HTTP 502", "HERMES_WEBHOOK_BASE_URL is not configured") stays in the log
 * and in `tasks.metadata.delegation_error`; the admin sees the cause in words, with the HTTP
 * status as a figure when there is one.
 */
export function hermesFailurePhrase(code: PostKanbanErrorCode, status?: number | null): string {
  switch (code) {
    case "unconfigured":
      return tr("the Hermes connection is not configured on the server");
    case "timeout":
      return tr("Hermes did not respond in time");
    case "network_error":
      return tr("could not reach Hermes");
    case "http_error":
      return typeof status === "number"
        ? tr("Hermes refused the request (HTTP {status})", { status })
        : tr("Hermes refused the request");
    // The type is exhaustive, but the code comes from the runtime: a code
    // added on the bridge side must still read as a sentence, never as "undefined".
    default:
      return tr("the Hermes request failed");
  }
}
