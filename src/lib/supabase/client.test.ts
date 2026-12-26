import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const listeners: Array<(event: string, session: { access_token?: string } | null) => void> = [];
  const setAuth = vi.fn<(token: string) => Promise<void>>(async () => undefined);
  return { listeners, setAuth, created: 0 };
});

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: () => {
    fake.created += 1;
    return {
      auth: {
        onAuthStateChange: (cb: (typeof fake.listeners)[number]) => {
          fake.listeners.push(cb);
          return { data: { subscription: { unsubscribe: () => undefined } } };
        },
      },
      realtime: { setAuth: fake.setAuth },
    };
  },
}));

describe("browser createClient", () => {
  beforeEach(() => {
    vi.resetModules();
    fake.listeners.length = 0;
    fake.setAuth.mockClear();
    fake.created = 0;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
  });

  it("is a singleton and forwards every session token to the Realtime socket", async () => {
    const { createClient } = await import("./client");
    const a = createClient();
    const b = createClient();
    expect(a).toBe(b);
    expect(fake.created).toBe(1);
    expect(fake.listeners).toHaveLength(1);

    fake.listeners[0]?.("INITIAL_SESSION", { access_token: "jwt-1" });
    fake.listeners[0]?.("TOKEN_REFRESHED", { access_token: "jwt-2" });
    fake.listeners[0]?.("SIGNED_OUT", null);
    expect(fake.setAuth.mock.calls.map((c) => c[0])).toEqual(["jwt-1", "jwt-2"]);
  });
});
