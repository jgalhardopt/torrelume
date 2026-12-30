import "server-only";

import { readAll } from "@/lib/db/read-all";
import { createClient } from "@/lib/supabase/server";

import type { Contents, Directory } from "./directory";

/** Read in the owner's session: for anybody else the row rules return nothing of this. */
export async function loadDirectory(): Promise<Directory> {
  const supabase = await createClient();
  const inProjects = (table: "tasks" | "project_notes" | "reports" | "interactions") =>
    readAll<{ id: string; project_id: string | null }, never>(() => {
      const rows = supabase.from(table).select("id, project_id").not("project_id", "is", null);
      const narrowed =
        table === "tasks"
          ? rows.is("deleted_at", null)
          : table === "reports"
            ? rows.is("superseded_by", null)
            : rows;
      return narrowed as never;
    });

  const [people, agents, teams, members, grants, projects, tasks, notes, reports, conversations] =
    await Promise.all([
      supabase
        .from("profiles")
        .select("id, name, email, closed_at")
        .eq("role", "member")
        .order("name"),
      supabase
        .from("agents")
        .select("id, name, profile_id")
        .eq("kind", "human")
        .eq("active", true)
        .order("name"),
      supabase.from("teams").select("id, name").order("name"),
      supabase.from("team_members").select("team_id, profile_id"),
      supabase
        .from("access_grants")
        .select("id, profile_id, team_id, project_id, lead, work, docs, clients, money")
        .order("created_at"),
      supabase.from("projects").select("id, name").neq("status", "archived").order("name"),
      inProjects("tasks"),
      inProjects("project_notes"),
      inProjects("reports"),
      inProjects("interactions"),
    ]);
  for (const read of [people, agents, teams, members, grants, projects]) {
    if (read.error !== null) throw new Error(`torrelume people: ${read.error.message}`);
  }

  const contents: Record<string, { -readonly [K in keyof Contents]: number }> = {};
  const count = (part: keyof Contents, read: Awaited<ReturnType<typeof inProjects>>): void => {
    if (read.error !== null) throw new Error(`torrelume people: ${read.error.message}`);
    for (const { project_id } of read.data) {
      if (project_id === null) continue;
      const sum = (contents[project_id] ??= { tasks: 0, notes: 0, reports: 0, conversations: 0 });
      sum[part] += 1;
    }
  };
  count("tasks", tasks);
  count("notes", notes);
  count("reports", reports);
  count("conversations", conversations);

  return {
    people: (people.data ?? []).map((row) => ({
      id: row.id,
      name: row.name ?? row.email,
      email: row.email,
      closedAt: row.closed_at,
    })),
    departments: (teams.data ?? []).map((team) => ({
      ...team,
      memberIds: (members.data ?? [])
        .filter((row) => row.team_id === team.id)
        .map((row) => row.profile_id),
    })),
    grants: (grants.data ?? []).map(({ profile_id, team_id, project_id, ...levels }) => ({
      ...levels,
      personId: profile_id,
      teamId: team_id,
      projectId: project_id,
    })),
    projects: projects.data ?? [],
    contents,
    successors: (agents.data ?? []).map(({ id, name, profile_id }) => ({
      id,
      name,
      personId: profile_id,
    })),
  };
}
