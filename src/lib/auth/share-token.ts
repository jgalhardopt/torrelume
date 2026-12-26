/**
 * Guest share-link authentication — docs/02 §1.5 and §5.
 *
 * The raw token only ever exists in the URL; the server hashes it with the
 * `SHARE_TOKEN_PEPPER` and looks up `share_links`. Revoked, expired and
 * out-of-scope requests all fail before any task data is loaded.
 */
import type { ShareScope } from "@/lib/contracts/common";
import { hashShareToken } from "@/lib/crypto/hash";
import { isBase64UrlToken } from "@/lib/crypto/tokens";

import { ApiError } from "./errors";

/** The `share_links` columns this module needs. */
export interface ShareLinkRecord {
  id: string;
  scope: ShareScope;
  project_id: string | null;
  task_ids: string[] | null;
  can_complete: boolean;
  expires_at: string | null;
  revoked_at: string | null;
}

export type ShareLinkLookup = (
  tokenHash: string,
) => Promise<ShareLinkRecord | null> | ShareLinkRecord | null;

export interface VerifyShareTokenOptions {
  pepper: string | undefined;
  now?: Date;
}

/** `task_events.actor` for anything a guest does. */
export function shareActor(link: Pick<ShareLinkRecord, "id">): string {
  return `guest:${link.id}`;
}

/**
 * Resolves a raw share token to its link.
 * Throws `ApiError` 401 for an unknown, revoked or expired token.
 */
export async function verifyShareToken(
  token: string,
  lookup: ShareLinkLookup,
  { pepper, now = new Date() }: VerifyShareTokenOptions,
): Promise<ShareLinkRecord> {
  if (!pepper) {
    throw ApiError.internal("SHARE_TOKEN_PEPPER is not configured");
  }
  if (!token || !isBase64UrlToken(token)) {
    throw ApiError.unauthorized("Invalid share token");
  }

  const link = await lookup(hashShareToken(token, pepper));
  if (!link) {
    throw ApiError.unauthorized("Invalid share token");
  }
  if (link.revoked_at !== null) {
    throw ApiError.unauthorized("Share link revoked");
  }
  if (link.expires_at !== null && new Date(link.expires_at) <= now) {
    throw ApiError.unauthorized("Share link expired");
  }
  return link;
}

/**
 * Checks that a task is inside the link's scope.
 * `project` links are resolved against the task's project, so the caller passes
 * the task's `project_id`; `task_list` links are resolved against `task_ids`.
 * Throws `ApiError` 404 — an out-of-scope task must not be distinguishable from
 * a task that does not exist.
 */
export function assertTaskInScope(
  link: ShareLinkRecord,
  task: { id: string; project_id: string | null },
): void {
  const inScope =
    link.scope === "project"
      ? link.project_id !== null && link.project_id === task.project_id
      : (link.task_ids ?? []).includes(task.id);
  if (!inScope) {
    throw ApiError.notFound("Task not found");
  }
}

/** Throws `ApiError` 403 when the link is read-only. */
export function requireCanComplete(link: ShareLinkRecord): void {
  if (!link.can_complete) {
    throw ApiError.forbidden("This link cannot complete tasks");
  }
}
