/**
 * Who is looking at the screen, and what they were given (ADR-0032 D7: "the database decides, the
 * interface only follows"). It chooses what to draw: a part that is closed says so, and a control
 * that the database would refuse is not offered. It protects nothing.
 */
import { tr } from "@/i18n/people";
import type { Tables } from "@/lib/db/types";

import { PARTS, type AccessLevel, type AccessLevels, type Part } from "./presets";

/** Names by profile id: history and tasks say `person:<id>`, a screen says who. */
export type PeopleNames = Readonly<Record<string, string>>;

export type Viewer =
  | { readonly role: "owner"; readonly names?: PeopleNames }
  | {
      readonly role: "member";
      readonly id: string;
      readonly name: string | null;
      readonly names?: PeopleNames;
      /** By project id. A project that is not here is closed. */
      readonly access: Readonly<Record<string, AccessLevels>>;
    };

export const OWNER: Viewer = { role: "owner" };

const levels = (level: AccessLevel, lead: boolean): AccessLevels => ({
  lead,
  work: level,
  docs: level,
  clients: level,
  money: level,
});
const EVERYTHING = levels("write", true);
const NOTHING = levels("none", false);

/** What the viewer may do in a project; the owner everything, also in what belongs to no project. */
export const accessTo = (viewer: Viewer, projectId: string | null): AccessLevels =>
  viewer.role === "owner"
    ? EVERYTHING
    : ((projectId === null ? undefined : viewer.access[projectId]) ?? NOTHING);

const ORDER: Readonly<Record<AccessLevel, number>> = { none: 0, read: 1, write: 2 };

/** The strongest level the viewer has in a part, over all their projects. */
export const strongest = (viewer: Viewer, part: Part): AccessLevel =>
  viewer.role === "owner"
    ? "write"
    : Object.values(viewer.access).reduce<AccessLevel>(
        (best, access) => (ORDER[access[part]] > ORDER[best] ? access[part] : best),
        "none",
      );

/**
 * Whether to offer a change of this task. An agent's task is read-only for everybody but the owner until a
 * person has it (`agent_holds_task` in the database, which also looks at open questions).
 */
export const mayChangeTask = (viewer: Viewer, task: TaskFacts): boolean =>
  viewer.role === "owner" ||
  (accessTo(viewer, task.project_id).work === "write" && !agentHas(task));

export type TaskFacts = Pick<
  Tables<"tasks">,
  "project_id" | "assignee_type" | "is_ai_blocker" | "origin" | "status"
>;
const agentHas = (task: TaskFacts): boolean =>
  task.is_ai_blocker ||
  task.assignee_type === "ai" ||
  (task.origin === "mcp" && task.status === "in_progress" && task.assignee_type === "unassigned");

/** Whom the viewer may give a task to: only the owner gives work to agents. */
export const assignable = <A extends { readonly kind: string }>(
  viewer: Viewer,
  agents: readonly A[],
): readonly A[] =>
  viewer.role === "owner" ? agents : agents.filter((agent) => agent.kind === "human");

/** `created_by` of what this viewer made; null for the owner, who may change everything. */
export const makerOf = (viewer: Viewer): string | null =>
  viewer.role === "owner" ? null : `person:${viewer.id}`;

/** The person behind `person:<id>`, or null for any other actor. */
export function personOf(actor: string | null | undefined, names: PeopleNames = {}): string | null {
  if (!actor?.startsWith("person:")) return null;
  return names[actor.slice(7)] ?? tr("a colleague");
}

export type AccessRow = AccessLevels & { readonly project_id: string };

export const accessByProject = (rows: readonly AccessRow[]): Record<string, AccessLevels> =>
  Object.fromEntries(
    rows.map(({ project_id, lead, ...row }) => [
      project_id,
      { lead, ...Object.fromEntries(PARTS.map((part) => [part, row[part]])) } as AccessLevels,
    ]),
  );
