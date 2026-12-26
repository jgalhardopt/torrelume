// @vitest-environment node
/**
 * Row Level Security proof: only the admin signs in, and anon or a non-admin
 * gets nothing through RLS.
 *
 * These are the only tests in the repo that need a live Postgres. They are therefore
 * **opt-in**: without credentials the whole suite reports as skipped with the reason,
 * so `npm run check` stays green on a laptop, in CI and in a fork. Give it a project
 * and it runs for real:
 *
 *   RLS_TEST_LIVE=1 \
 *   NEXT_PUBLIC_SUPABASE_URL=… \
 *   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=… \
 *   SUPABASE_SERVICE_ROLE_KEY=… \
 *   npx vitest run src/test/rls
 *
 * Point it at a disposable project (or a Supabase branch), never at production: it
 * creates two auth users, inserts one project row, and deletes all three again in
 * `afterAll`. The assertions go through PostgREST rather than a raw connection:
 * supabase-js is the only database client this repo depends on.
 *
 * What is proved, per docs/01 §5:
 *  1. `anon` (the publishable key with no session) gets nothing from any table:
 *     the role holds no grant and no policy, so PostgREST answers with an error or
 *     an empty set — never a row.
 *  2. An authenticated user whose `profiles.role` is the default `viewer` is in the
 *     same position: the `admin_all` policy calls `is_admin()`, which is false, so
 *     every select is an empty set. It must not see the seeded project, and it must
 *     not be able to write either — including self-promotion to `admin`.
 *  3. The admin sees the seeded project. Without this the first two assertions would
 *     also pass against an empty or broken database.
 */
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Every table docs/01 §5 puts behind the `admin_all` policy, plus the view. */
const PROTECTED_TABLES = [
  "profiles",
  "agents",
  "api_keys",
  "projects",
  "project_edges",
  "tasks",
  "task_events",
  "approvals",
  "atlas_decisions",
  "share_links",
  // These tables were added after this list; cover them too.
  "tags",
  "project_tags",
  "project_links",
  "project_repos",
  "task_attachments",
  "archive_purge_queue",
  "boards",
  "board_projects",
  "regions",
  "project_notes",
  "app_settings",
] as const;

const PROTECTED_VIEWS = ["project_stats"] as const;

/** Both buckets are private (migration 000020); only the admin may read/write. */
const PRIVATE_BUCKETS = ["project-covers", "task-media"] as const;

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Asked for by name: the suite creates an admin account, so having a project's keys in the
// environment must not be enough to start it.
const configured =
  process.env.RLS_TEST_LIVE === "1" &&
  typeof url === "string" &&
  url.length > 0 &&
  typeof publishableKey === "string" &&
  publishableKey.length > 0 &&
  typeof serviceRoleKey === "string" &&
  serviceRoleKey.length > 0;

const SKIP_REASON =
  "RLS tests need a live database you can spare: set RLS_TEST_LIVE=1, NEXT_PUBLIC_SUPABASE_URL, " +
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY and SUPABASE_SERVICE_ROLE_KEY " +
  "and re-run.";

/** A fresh anonymous browser-shaped client: publishable key, no session. */
function anonClient(): SupabaseClient {
  return createClient(url ?? "", publishableKey ?? "", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function serviceClient(): SupabaseClient {
  return createClient(url ?? "", serviceRoleKey ?? "", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

interface TempUser {
  id: string;
  email: string;
  password: string;
}

const suite = configured ? describe : describe.skip;

suite("RLS (live database)", () => {
  const service = configured ? serviceClient() : (null as unknown as SupabaseClient);
  const stamp = Date.now();

  let viewer: TempUser | null = null;
  let admin: TempUser | null = null;
  let viewerClient: SupabaseClient | null = null;
  let adminClient: SupabaseClient | null = null;
  let projectId: string | null = null;
  const projectSlug = `rls-probe-${stamp}`;

  async function createUser(kind: "viewer" | "admin"): Promise<TempUser> {
    const email = `rls-${kind}-${stamp}@torrelume-rls-test.invalid`;
    // Random: a run that is killed leaves the account behind.
    const password = randomBytes(24).toString("base64url");
    const { data, error } = await service.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error !== null || data.user === null) {
      throw new Error(`could not create the ${kind} test user: ${error?.message ?? "no user"}`);
    }
    return { id: data.user.id, email, password };
  }

  async function signedInClient(user: TempUser): Promise<SupabaseClient> {
    const client = anonClient();
    const { error } = await client.auth.signInWithPassword({
      email: user.email,
      password: user.password,
    });
    if (error !== null) throw new Error(`could not sign in ${user.email}: ${error.message}`);
    return client;
  }

  beforeAll(async () => {
    // One row the admin must see and nobody else may.
    const inserted = await service
      .from("projects")
      .insert({ slug: projectSlug, name: "RLS probe" })
      .select("id")
      .single();
    if (inserted.error !== null) {
      throw new Error(`could not seed the probe project: ${inserted.error.message}`);
    }
    projectId = (inserted.data as { id: string }).id;

    viewer = await createUser("viewer");
    admin = await createUser("admin");

    // `handle_new_user()` (migration 000010) already inserted both profiles rows with
    // the default role `viewer`; promote one of them with the service role, exactly as
    // the operator bootstrap does.
    const promoted = await service
      .from("profiles")
      .update({ role: "admin" })
      .eq("id", admin.id)
      .select("id, role")
      .maybeSingle();
    if (promoted.error !== null || promoted.data === null) {
      throw new Error(
        `could not promote the admin test user (is the handle_new_user trigger installed?): ` +
          `${promoted.error?.message ?? "no profiles row"}`,
      );
    }

    viewerClient = await signedInClient(viewer);
    adminClient = await signedInClient(admin);
  }, 60_000);

  afterAll(async () => {
    // Self-cleaning, best effort: a failed assertion must not leave rows behind.
    if (projectId !== null) await service.from("projects").delete().eq("id", projectId);
    // `profiles.id references auth.users(id) on delete cascade`, so deleting the auth
    // user removes its profile too.
    for (const user of [viewer, admin]) {
      if (user !== null) await service.auth.admin.deleteUser(user.id);
    }
    await viewerClient?.auth.signOut();
    await adminClient?.auth.signOut();
  }, 60_000);

  describe("anon (publishable key, no session)", () => {
    it.each(PROTECTED_TABLES)("returns no rows from %s", async (table) => {
      const { data, error } = await anonClient().from(table).select("*").limit(5);
      // Either shape is a pass: `revoke all … from anon` usually surfaces as an error,
      // and a grant without a policy surfaces as an empty set. A row is the failure.
      expect(error !== null || (data ?? []).length === 0).toBe(true);
      expect(data ?? []).toHaveLength(0);
    });

    it.each(PROTECTED_VIEWS)("returns no rows from the %s view", async (view) => {
      const { data, error } = await anonClient().from(view).select("*").limit(5);
      expect(error !== null || (data ?? []).length === 0).toBe(true);
      expect(data ?? []).toHaveLength(0);
    });

    it("cannot insert a project", async () => {
      const { error } = await anonClient()
        .from("projects")
        .insert({ slug: `anon-${stamp}`, name: "nope" });
      expect(error).not.toBeNull();
    });

    it("cannot call the atlas_notify webhook helper over RPC", async () => {
      // `security definer` + the default PUBLIC grant would let
      // anon make the database POST a forged, secret-signed payload to /api/jarvis/monitor.
      const { error } = await anonClient().rpc("atlas_notify", {
        payload: { type: "INSERT", table: "tasks" },
      });
      expect(error).not.toBeNull();
    });

    it.each(PRIVATE_BUCKETS)("cannot list the private %s bucket", async (bucket) => {
      const { data, error } = await anonClient().storage.from(bucket).list("");
      expect(error !== null || (data ?? []).length === 0).toBe(true);
    });
  });

  describe("authenticated non-admin (profiles.role = viewer)", () => {
    it.each(PROTECTED_TABLES)("returns no rows from %s", async (table) => {
      const { data, error } = await (viewerClient as SupabaseClient)
        .from(table)
        .select("*")
        .limit(5);
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(0);
    });

    it("cannot see its own profiles row", async () => {
      const { data } = await (viewerClient as SupabaseClient)
        .from("profiles")
        .select("*")
        .eq("id", (viewer as TempUser).id);
      expect(data ?? []).toHaveLength(0);
    });

    it("cannot see the seeded project", async () => {
      const { data } = await (viewerClient as SupabaseClient)
        .from("projects")
        .select("*")
        .eq("slug", projectSlug);
      expect(data ?? []).toHaveLength(0);
    });

    it("cannot promote itself to admin", async () => {
      await (viewerClient as SupabaseClient)
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", (viewer as TempUser).id);

      const { data } = await service
        .from("profiles")
        .select("role")
        .eq("id", (viewer as TempUser).id)
        .single();
      expect((data as { role: string }).role).toBe("viewer");
    });

    it("cannot call promote_admin over RPC", async () => {
      const { error } = await (viewerClient as SupabaseClient).rpc("promote_admin", {
        email: (viewer as TempUser).email,
      });
      expect(error).not.toBeNull();
    });

    it.each(PRIVATE_BUCKETS)("cannot list the private %s bucket", async (bucket) => {
      const { data, error } = await (viewerClient as SupabaseClient).storage.from(bucket).list("");
      expect(error !== null || (data ?? []).length === 0).toBe(true);
    });
  });

  describe("admin (profiles.role = admin)", () => {
    it("sees the seeded project", async () => {
      const { data, error } = await (adminClient as SupabaseClient)
        .from("projects")
        .select("id, slug")
        .eq("slug", projectSlug);
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(1);
    });

    it("sees its own profiles row", async () => {
      const { data, error } = await (adminClient as SupabaseClient)
        .from("profiles")
        .select("id, role")
        .eq("id", (admin as TempUser).id);
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(1);
    });

    it("sees the project_stats view", async () => {
      const { data, error } = await (adminClient as SupabaseClient)
        .from("project_stats")
        .select("project_id")
        .eq("project_id", projectId as string);
      expect(error).toBeNull();
      expect(data ?? []).toHaveLength(1);
    });
  });
});

if (!configured) {
  describe.skip(`RLS (skipped) — ${SKIP_REASON}`, () => {
    it("is skipped", () => {
      expect(true).toBe(true);
    });
  });
}
