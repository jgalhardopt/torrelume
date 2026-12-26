import { createHash, randomBytes, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { authEnvReady, test as authTest } from "./auth";

/**
 * Share-link e2e fixture.
 *
 * Reuses the auth fixture's `adminPage` (real Supabase magic-link session, see
 * e2e/fixtures/auth.ts) and adds `createShareLink`: a factory that writes a project, a task and
 * a `share_links` row directly with the service-role client, the same "real session, no mock"
 * philosophy applied one layer down.
 *
 * Direct inserts rather than driving the share dialog for every scenario: the security cases below
 * need exact control over `expires_at`/`revoked_at`/scope that would make a UI-only setup path slow
 * and brittle for no extra coverage — the UI creation path itself is exercised once, end to end, in
 * share.spec.ts's "admin creates a share link via the slide-over" test.
 *
 * The token is hashed exactly as `src/lib/auth/share-token.ts` / `src/lib/crypto/hash.ts` do —
 * `sha256(token + pepper)`, hex — reimplemented here with bare `node:crypto` instead of importing
 * `@/lib/crypto/hash` so this file has no dependency on the `@/*` path alias inside Playwright's
 * TS loader (no other e2e file uses it — see e2e/fixtures/auth.ts, e2e/realtime.spec.ts).
 */

const SHARE_TOKEN_PEPPER = process.env.SHARE_TOKEN_PEPPER;
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

/** Everything `createShareLink` needs: a real Supabase project plus the token pepper. */
export const shareEnvReady = authEnvReady && Boolean(SHARE_TOKEN_PEPPER);

export const SHARE_SKIP_REASON =
  "no Supabase project configured: set E2E_ADMIN_EMAIL, SUPABASE_SERVICE_ROLE_KEY, " +
  "NEXT_PUBLIC_SUPABASE_URL and SHARE_TOKEN_PEPPER to run this against a throwaway project";

function hashShareToken(token: string, pepper: string): string {
  return createHash("sha256").update(`${token}${pepper}`, "utf8").digest("hex");
}

function generateShareToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface ShareLinkFixture {
  /** The raw, unhashed token — the guest-facing credential. */
  token: string;
  /** `/share/<token>`, relative — pass to `page.goto()` or `request.post(apiPath, …)`. */
  path: string;
  apiPath: (suffix?: string) => string;
  linkId: string;
  /** `share_links.label` — deterministic, so a UI test can find this exact link in the dialog list. */
  label: string;
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  /** Service-role client, for assertions/mutations a scenario needs beyond the option bag. */
  supabase: SupabaseClient;
}

export interface CreateShareLinkOptions {
  scope?: "project" | "task_list";
  canComplete?: boolean;
  /** `null` (default) never expires; a past ISO string makes the link already expired. */
  expiresAt?: string | null;
  /** Sets `revoked_at` to now at creation time. */
  revoked?: boolean;
  projectName?: string;
  taskTitle?: string;
  /** Extra tasks in the same project, for "wrong task id" style scenarios. */
  extraTaskTitles?: readonly string[];
}

export interface CreatedExtra {
  id: string;
  title: string;
}

export const test = authTest.extend<{
  createShareLink: (
    options?: CreateShareLinkOptions,
  ) => Promise<ShareLinkFixture & { extraTasks: CreatedExtra[] }>;
}>({
  createShareLink: async ({}, provide, testInfo) => {
    if (!shareEnvReady) {
      testInfo.skip(true, SHARE_SKIP_REASON);
      return;
    }

    const supabase = createClient(SUPABASE_URL as string, SERVICE_ROLE_KEY as string, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const projectIds: string[] = [];
    const taskIds: string[] = [];
    const linkIds: string[] = [];

    async function factory(options: CreateShareLinkOptions = {}) {
      const stamp = Date.now();
      const suffix = randomUUID().slice(0, 8);
      const projectName = options.projectName ?? `E2E Share Project ${stamp}`;
      const taskTitle = options.taskTitle ?? `E2E Share Task ${stamp}`;

      const { data: project, error: projectError } = await supabase
        .from("projects")
        .insert({ name: projectName, slug: `e2e-share-${stamp}-${suffix}` })
        .select("id,name")
        .single();
      if (projectError !== null || project === null) {
        throw new Error(`share fixture: failed to create project — ${projectError?.message}`);
      }
      projectIds.push(project.id);

      const { data: task, error: taskError } = await supabase
        .from("tasks")
        .insert({ title: taskTitle, project_id: project.id })
        .select("id,title")
        .single();
      if (taskError !== null || task === null) {
        throw new Error(`share fixture: failed to create task — ${taskError?.message}`);
      }
      taskIds.push(task.id);

      const extraTasks: CreatedExtra[] = [];
      for (const extraTitle of options.extraTaskTitles ?? []) {
        const { data: extra, error: extraError } = await supabase
          .from("tasks")
          .insert({ title: extraTitle, project_id: project.id })
          .select("id,title")
          .single();
        if (extraError !== null || extra === null) {
          throw new Error(`share fixture: failed to create extra task — ${extraError?.message}`);
        }
        taskIds.push(extra.id);
        extraTasks.push({ id: extra.id, title: extra.title });
      }

      const scope = options.scope ?? "project";
      const token = generateShareToken();
      const label = `E2E ${scope} ${stamp}`;

      const { data: link, error: linkError } = await supabase
        .from("share_links")
        .insert({
          token_hash: hashShareToken(token, SHARE_TOKEN_PEPPER as string),
          label,
          scope,
          project_id: scope === "project" ? project.id : null,
          task_ids: scope === "task_list" ? [task.id] : null,
          can_complete: options.canComplete ?? true,
          expires_at: options.expiresAt ?? null,
          revoked_at: options.revoked === true ? new Date().toISOString() : null,
        })
        .select("id")
        .single();
      if (linkError !== null || link === null) {
        throw new Error(`share fixture: failed to create share link — ${linkError?.message}`);
      }
      linkIds.push(link.id);

      return {
        token,
        path: `/share/${token}`,
        apiPath: (path = "") => `/api/share/${token}${path}`,
        linkId: link.id,
        label,
        projectId: project.id,
        projectName: project.name,
        taskId: task.id,
        taskTitle: task.title,
        supabase,
        extraTasks,
      };
    }

    await provide(factory);

    // Best-effort teardown: children first (FK: share_links.project_id, tasks.project_id → projects).
    if (linkIds.length > 0) await supabase.from("share_links").delete().in("id", linkIds);
    if (taskIds.length > 0) await supabase.from("tasks").delete().in("id", taskIds);
    if (projectIds.length > 0) await supabase.from("projects").delete().in("id", projectIds);
  },
});

export { expect } from "./auth";
