import "server-only";

import { NextResponse } from "next/server";

import { log } from "@/lib/log";

import { createAgentDeps } from "./deps";
import type { AgentDeps, AgentOutcome } from "./http";

/**
 * The bit every Agent API route file repeats: build the dependencies, write one
 * structured log line via `src/lib/log.ts`, map the outcome onto a
 * `NextResponse`. Errors are already reduced to the `{ error: { code, message } }`
 * envelope by the service, so the only thing that can land in the catch is
 * dependency construction (missing env) — and that must not leak a stack trace
 * either. That path logs to stderr (`level: "error"`) with the message; every
 * other outcome logs to stdout (`info`/`warn` by status).
 *
 * `request` is optional only so existing callers keep compiling; every route
 * file passes it through so the log line carries a `request_id` (the caller's
 * `x-request-id` header, or a generated uuid).
 */
export async function runAgentHandler<T>(
  route: string,
  run: (deps: AgentDeps) => Promise<AgentOutcome<T>>,
  request?: Request,
): Promise<NextResponse> {
  const startedAt = Date.now();
  const requestId = request?.headers.get("x-request-id") ?? crypto.randomUUID();

  let outcome: AgentOutcome<T>;
  try {
    outcome = await run(createAgentDeps());
  } catch (error) {
    log("error", route, {
      route,
      request_id: requestId,
      status: 500,
      error: "internal_error",
      message: error instanceof Error ? error.message : "unknown",
      duration: Date.now() - startedAt,
    });
    return NextResponse.json(
      { error: { code: "internal_error", message: "Internal error" } },
      { status: 500 },
    );
  }

  const level = outcome.status >= 500 ? "error" : outcome.status >= 400 ? "warn" : "info";
  log(level, route, {
    ...outcome.log,
    request_id: requestId,
    duration: Date.now() - startedAt,
  });
  return NextResponse.json(outcome.body, { status: outcome.status, headers: outcome.headers });
}
