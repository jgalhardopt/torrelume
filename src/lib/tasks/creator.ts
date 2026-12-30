/**
 * ADR-0021 D6 — who created a task: the owner, an agent, Atlas, a guest or an integration.
 *
 * One task list for the owner and the agents means every list has to say whose work a row is. The answer
 * is already on the row: `tasks.origin` (how it arrived) and `tasks.source` (who sent it, docs/01 §3):
 *
 * | origin    | source                     | creator                          |
 * | --------- | -------------------------- | -------------------------------- |
 * | `ui`      | —                          | the owner, or the person in `created_by` |
 * | `mcp`     | `agent:<slug>`             | the agent              |
 * | `hermes`  | `hermes:<profile>` / name  | the Hermes worker                |
 * | `atlas`   | —                          | Atlas                            |
 * | `webhook` | `atlas`                    | Atlas (its ingest key, docs/02)  |
 * | `webhook` | `hermes:<p>` / `agent:<s>` | the agent                        |
 * | `webhook` | `make`, `n8n`, …           | an integration                   |
 * | `share`   | —                          | a guest (`/share/<token>`)       |
 * | `seed`    | —                          | the system                       |
 *
 * An origin this module does not know yet (a later version's) reads `agent:<slug>` from the
 * source when it is there, otherwise it is shown as the system: never as the owner.
 *
 * The "só meus / só agentes / todos" filter: `mine` = whoever is looking; `agents` = agents and Atlas. Guests,
 * integrations and the system appear only under `all`.
 */
import { tr } from "@/i18n/work";
import type { PeopleNames } from "@/lib/people/viewer";
import type { TaskRow } from "./sort";

export type TaskCreatorKind =
  "owner" | "person" | "agent" | "atlas" | "guest" | "integration" | "system";

export interface TaskCreator {
  readonly kind: TaskCreatorKind;
  /** Short label for the chip: "Alex", "builder-1", "Atlas", tr("guest"), "n8n", "Sistema". */
  readonly label: string;
}

export type CreatorFilter = "all" | "mine" | "agents";

export const CREATOR_FILTERS: readonly CreatorFilter[] = ["all", "mine", "agents"];

export const CREATOR_FILTER_LABEL: Readonly<Record<CreatorFilter, string>> = {
  all: tr("All"),
  mine: tr("Only mine"),
  agents: tr("Only agents"),
};

/** Accessible sentence for the chip ("Created by the owner"). */
export const CREATOR_KIND_LABEL: Readonly<Record<TaskCreatorKind, string>> = {
  owner: tr("{owner}"),
  person: tr("colleague"),
  agent: tr("agent"),
  atlas: "Atlas",
  guest: tr("guest"),
  integration: tr("integration"),
  system: tr("system"),
};

const LABEL_MAX = 40;

/** A label from untrusted text: trimmed, single-line, short. Never markup (rendered as text). */
function clean(value: string): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > LABEL_MAX ? `${flat.slice(0, LABEL_MAX - 1)}…` : flat;
}

/** `agent:<slug>` / `hermes:<profile>` → the name after the colon, or null. */
function suffixOf(source: string, prefix: "agent:" | "hermes:"): string | null {
  if (!source.startsWith(prefix)) return null;
  const rest = clean(source.slice(prefix.length));
  return rest.length > 0 ? rest : null;
}

/** `created_by` is the person who made the task in the app, when it was not the owner (ADR-0032). */
export type CreatorFacts = Pick<TaskRow, "origin" | "source"> &
  Partial<Pick<TaskRow, "created_by">>;

export function taskCreator(task: CreatorFacts, names: PeopleNames = {}): TaskCreator {
  const source = task.source?.trim() ?? "";
  switch (task.origin) {
    case "ui":
      return task.created_by
        ? { kind: "person", label: names[task.created_by] ?? tr("colleague") }
        : { kind: "owner", label: tr("{owner}") };
    case "share":
      return { kind: "guest", label: tr("guest") };
    case "atlas":
      return { kind: "atlas", label: "Atlas" };
    case "seed":
      // A row the seed script wrote is the system's, in words: never the raw "seed".
      return { kind: "system", label: tr("System") };
    case "mcp":
      return { kind: "agent", label: suffixOf(source, "agent:") ?? (clean(source) || tr("Agent")) };
    case "hermes":
      return {
        kind: "agent",
        label:
          suffixOf(source, "hermes:") ?? suffixOf(source, "agent:") ?? (clean(source) || "Hermes"),
      };
    case "webhook": {
      if (source.toLowerCase() === "atlas") return { kind: "atlas", label: "Atlas" };
      const agent = suffixOf(source, "agent:") ?? suffixOf(source, "hermes:");
      if (agent !== null) return { kind: "agent", label: agent };
      // An integration with no name reads as one, never the raw origin "webhook".
      return { kind: "integration", label: clean(source) || tr("Integration") };
    }
    default: {
      const agent = suffixOf(source, "agent:");
      if (agent !== null) return { kind: "agent", label: agent };
      // An origin this switch does not know is the system's, in words, not the raw enum.
      return { kind: "system", label: tr("System") };
    }
  }
}

export function matchesCreatorFilter(
  task: CreatorFacts,
  filter: CreatorFilter,
  /** The profile of whoever looks, when it is not the owner: "Only mine" is then theirs. */
  me: string | null = null,
): boolean {
  if (filter === "all") return true;
  const { kind } = taskCreator(task);
  if (filter === "mine" && me !== null) return task.created_by === me;
  return filter === "mine" ? kind === "owner" : kind === "agent" || kind === "atlas";
}

export function parseCreatorFilter(value: string | null | undefined): CreatorFilter {
  return value === "mine" || value === "agents" ? value : "all";
}
