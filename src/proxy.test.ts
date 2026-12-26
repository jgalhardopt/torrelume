/**
 * @vitest-environment node
 *
 * The proxy's own wiring: the routing decision on top of the Supabase session, and the Server
 * Action bounce. The decision itself is unit-tested in `src/lib/supabase/routing.test.ts`.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const createServerClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/ssr", () => ({ createServerClient }));

const { proxy } = await import("./proxy");

const req = (path: string) => new NextRequest(new URL(path, "https://app.example.com"));

afterEach(() => {
  vi.unstubAllEnvs();
  createServerClient.mockReset();
});

describe("proxy, fail closed", () => {
  it("without Supabase env, sends a protected page to /login", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    const response = await proxy(req("/"));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/login");
  });

  it("without Supabase env, opens the component galleries in development and nowhere else", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("NODE_ENV", "development");
    expect((await proxy(req("/dev/components"))).status).toBe(200);
    expect((await proxy(req("/device"))).status).toBe(307);
    vi.stubEnv("NODE_ENV", "production");
    expect((await proxy(req("/dev/components"))).status).toBe(307);
  });

  // an anonymous visit to the list used to come back from /login as the bare root.
  it("keeps the page's query in ?next= when it bounces to /login", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    const response = await proxy(req("/?view=list&project=p1"));
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/?view=list&project=p1");
  });
});

describe("An expired code or session meets a Server Action", () => {
  const ADMIN = "admin@example.com";
  const adminSession = (rotated: boolean) =>
    createServerClient.mockImplementation(
      (_url: string, _key: string, options: { cookies: { setAll: (c: unknown[]) => void } }) => {
        if (rotated) {
          options.cookies.setAll([{ name: "sb-test-auth-token", value: "fresh", options: {} }]);
        }
        return {
          auth: {
            getUser: () =>
              Promise.resolve({ data: { user: { id: "u1", email: ADMIN } }, error: null }),
          },
        };
      },
    );
  const withEnv = () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
    vi.stubEnv("ADMIN_EMAIL", ADMIN);
  };

  it("answers the action with x-action-redirect instead of a 307 fetch would follow", async () => {
    withEnv();
    adminSession(false);
    const request = new NextRequest(new URL("/?view=canvas", "https://app.example.com"), {
      method: "POST",
      headers: { "next-action": "abc123" },
    });
    const response = await proxy(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("x-action-redirect")).toBe(
      "/login?next=%2F%3Fview%3Dcanvas;replace",
    );
  });

  it("a page load still gets a plain redirect, and keeps freshly rotated auth cookies", async () => {
    withEnv();
    adminSession(true);
    const response = await proxy(req("/sala"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login?next=%2Fsala");
    expect(response.cookies.get("sb-test-auth-token")?.value).toBe("fresh");
  });

  it("lets /logout through so a gated or non-admin user can sign out", async () => {
    withEnv();
    adminSession(false);
    const response = await proxy(req("/logout"));
    expect(response.headers.get("location")).toBeNull();
  });
});
