/**
 * `POST /api/cron/gateway-reconcile`: the reconciler behind `CRON_SECRET`, same pattern as
 * `/api/cron/archive` (header `X-Cron-Secret`, constant-time compare, never logged). Called every
 * minute by the systemd timer `torrelume-gateway-reconcile.timer` on the server.
 *
 * The body is counts only. A gateway that is down is not a failure of this route (200 with
 * `gateway: "unreachable"`): the sentinel turns the heartbeat into the alert. A missing secret is
 * 500, a wrong one 401.
 */
import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";

import { runReconcile, type ReconcileDeps, type ReconcileOutcome } from "./reconcile";

export const CRON_SECRET_HEADER = "X-Cron-Secret";

export interface ReconcileCronDeps {
  readonly cronSecret: string | undefined;
  /** Built lazily, after the secret check, so an unauthenticated call builds no client. */
  readonly reconcile: () => ReconcileDeps;
}

export interface ReconcileCronOutcome {
  readonly status: number;
  readonly body: ReconcileOutcome | ErrorEnvelope;
  readonly log: {
    route: "cron.gateway-reconcile";
    status: number;
    error: string | null;
  } & Partial<ReconcileOutcome>;
}

export async function handleGatewayReconcileCron(
  deps: ReconcileCronDeps,
  request: Request,
): Promise<ReconcileCronOutcome> {
  try {
    if (!deps.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get(CRON_SECRET_HEADER), deps.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: { route: "cron.gateway-reconcile", status: apiError.status, error: apiError.code },
    };
  }

  const outcome = await runReconcile(deps.reconcile());
  return {
    status: 200,
    body: outcome,
    log: { route: "cron.gateway-reconcile", status: 200, error: null, ...outcome },
  };
}
