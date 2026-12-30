/**
 * The people of an install, their departments and what each was given, as the owner's screens show it
 * (ADR-0032 D3, D4, D9). Types and the arithmetic only: `load-directory.ts` reads it.
 */
import { PARTS, type AccessLevels } from "./presets";

export interface DirectoryPerson {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  /** Their access ended then. */
  readonly closedAt: string | null;
}

export interface Department {
  readonly id: string;
  readonly name: string;
  readonly memberIds: readonly string[];
}

export interface Grant extends AccessLevels {
  readonly id: string;
  /** One of the two. */
  readonly personId: string | null;
  readonly teamId: string | null;
  /** Null: every project, future ones included. */
  readonly projectId: string | null;
}

/** How much there is to read in a project, so the owner sees it before opening it (D9). */
export interface Contents {
  readonly tasks: number;
  readonly notes: number;
  readonly reports: number;
  readonly conversations: number;
}

export interface Directory {
  readonly people: readonly DirectoryPerson[];
  readonly departments: readonly Department[];
  readonly grants: readonly Grant[];
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly contents: Readonly<Record<string, Contents>>;
  /** Who can take the open tasks of somebody who leaves: agent rows of people. */
  readonly successors: readonly {
    readonly id: string;
    readonly name: string;
    readonly personId: string | null;
  }[];
}

const NOTHING: Contents = { tasks: 0, notes: 0, reports: 0, conversations: 0 };

/** What is in one project, or in all of them. */
export function contentsOf(
  directory: Pick<Directory, "projects" | "contents">,
  projectId: string | null,
): Contents & { readonly projects: number } {
  const ids = projectId === null ? directory.projects.map((project) => project.id) : [projectId];
  return ids.reduce(
    (sum, id) => {
      const more = directory.contents[id] ?? NOTHING;
      return {
        projects: sum.projects,
        tasks: sum.tasks + more.tasks,
        notes: sum.notes + more.notes,
        reports: sum.reports + more.reports,
        conversations: sum.conversations + more.conversations,
      };
    },
    { ...NOTHING, projects: ids.length },
  );
}

/** What a person was given themselves, and what comes from a department. */
export const grantsOf = (directory: Directory, personId: string) => ({
  own: directory.grants.filter((grant) => grant.personId === personId),
  through: directory.departments
    .filter((department) => department.memberIds.includes(personId))
    .flatMap((department) =>
      directory.grants
        .filter((grant) => grant.teamId === department.id)
        .map((grant) => ({ grant, department })),
    ),
});

/** Whether a grant opens anything besides the project's own texts. */
export const opensParts = (levels: AccessLevels): boolean =>
  PARTS.some((part) => levels[part] !== "none");
