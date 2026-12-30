/**
 * Agent API — a project's money, for the person Atlas is answering (ADR-0032 D5a, docs/02 §4
 * addendum "Money").
 *
 *   GET /api/agent/money?project=<uuid|slug>   money:read   → 200 { projects, lines_limit }
 *
 * The scope says that Atlas may ask; who may see the answer is the person's own right, checked in
 * the database (`atlas_money_read`, migration 163). In this release only the owner talks to Atlas, so
 * the store passes the owner. The same function will answer for others when they get Atlas.
 *
 * And the way back: a key that holds `money:read` cannot write one of the amounts it was given in
 * the last day anywhere but under Money (`refuseShownAmounts` in `src/lib/money/guard.ts`, called for every write of the Agent
 * API and of ingest, the voice call's included).
 */
import { z } from "zod";

import { ApiError } from "@/lib/auth/errors";
import { amountsIn } from "@/lib/money/amounts";
import type { ShownAmounts } from "@/lib/money/guard";

import { parseQuery, runAgentRoute, type AgentDeps, type AgentOutcome } from "./http";

const totals = z.object({ planned: z.number(), invoiced: z.number(), paid: z.number() });

export const moneyProjectSchema = z.object({
  project: z.object({ id: z.uuid(), slug: z.string(), name: z.string(), archived: z.boolean() }),
  currency: z.string(),
  agreed_value: z.number().nullable(),
  income: totals,
  cost: totals,
  /** Only when one project was asked for. */
  note_md: z.string().nullable(),
  lines: z
    .array(
      z.object({
        id: z.uuid(),
        kind: z.enum(["income", "cost"]),
        status: z.enum(["planned", "invoiced", "paid"]),
        label: z.string(),
        amount: z.number(),
        issued_on: z.string().nullable(),
        due_on: z.string().nullable(),
        paid_on: z.string().nullable(),
      }),
    )
    .nullable(),
  lines_total: z.number(),
});

export const moneyReadSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    projects: z.array(moneyProjectSchema),
    lines_limit: z.number(),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["money_not_allowed", "no_person", "nothing_to_see"]),
  }),
]);
export type MoneyRead = z.infer<typeof moneyReadSchema>;

export interface AgentMoneyStore extends ShownAmounts {
  /** What the person being answered may see: one project, or every one (`null`). */
  read(keyId: string, projectId: string | null): Promise<MoneyRead>;
}

export interface AgentMoneyResponse {
  projects: z.infer<typeof moneyProjectSchema>[];
  lines_limit: number;
}

/**
 * Amounts that an answer names in its note and in the labels of its lines, in units. Years and the
 * numbers of documents are left out.
 */
export function writtenAmounts(projects: AgentMoneyResponse["projects"]): number[] {
  const found = projects.flatMap((item) => [
    ...(item.note_md === null ? [] : amountsIn(item.note_md, { references: false })),
    ...(item.lines ?? []).flatMap((line) => [...amountsIn(line.label, { references: false })]),
  ]);
  return [...new Set(found)].map((inCents) => inCents / 100);
}

const querySchema = z.strictObject({ project: z.string().trim().min(1).max(200).optional() });

/** `GET /api/agent/money` — scope `money:read`. */
export function handleReadMoney(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<AgentMoneyResponse>> {
  return runAgentRoute(
    deps,
    request,
    { route: "agent.money.read", scope: "money:read" },
    async (key) => {
      const { project: ref } = parseQuery(request, querySchema);
      if (deps.money === undefined) throw ApiError.notImplemented("Money is not wired here");
      const project = ref === undefined ? null : await deps.repo.findProject(ref);
      if (ref !== undefined && project === null) throw ApiError.notFound("Project not found");

      const result = await deps.money.read(key.id, project?.id ?? null);
      if (!result.ok) {
        // "Not yours to see" and "not there" are one answer.
        if (result.reason === "nothing_to_see") throw ApiError.notFound("Project not found");
        throw ApiError.forbidden("Money is not open to this key", { reason: result.reason });
      }
      return { status: 200, body: { projects: result.projects, lines_limit: result.lines_limit } };
    },
  );
}
