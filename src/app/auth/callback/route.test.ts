/** @vitest-environment node */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimit } from "@/lib/ratelimit";
import { OTP_COOKIE_NAME } from "@/lib/supabase/routing";

const cookieSet = vi.fn();
vi.mock("next/headers", () => ({ cookies: async () => ({ set: cookieSet }) }));
const verifyOtp = vi.fn();
const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { verifyOtp, getUser } }),
}));

const { GET } = await import("./route");

const KEY = "service-role-key-of-the-test";
const HASH = "a1".repeat(28);
/** The same line as in scripts/admin-code.mjs and e2e/fixtures/auth.ts. */
const sign = (hash: string, key = KEY): string =>
  createHmac("sha256", key).update(`sign-in-link:v1:${hash}`).digest("base64url");

function open(params: Record<string, string>, ip = "203.0.113.7") {
  const query = new URLSearchParams({ type: "magiclink", ...params });
  return GET(
    new NextRequest(`https://app.example.com/auth/callback?${query}`, {
      headers: { "x-forwarded-for": ip },
    }),
  );
}
const target = (response: Response): string =>
  new URL(response.headers.get("location") ?? "").pathname;

beforeEach(() => {
  resetRateLimit();
  cookieSet.mockReset();
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  getUser.mockReset().mockResolvedValue({ data: { user: null } });
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", KEY);
});

describe("GET /auth/callback with a token_hash", () => {
  it("signs in with the link made on the server and marks the code step as done", async () => {
    const response = await open({ token_hash: HASH, sig: sign(HASH) });
    expect(target(response)).toBe("/sala");
    expect(verifyOtp).toHaveBeenCalledWith({ type: "magiclink", token_hash: HASH });
    expect(cookieSet).toHaveBeenCalledWith(OTP_COOKIE_NAME, expect.any(String), expect.anything());
  });

  it("leaves the code step to do after any other link", async () => {
    expect(target(await open({ token_hash: HASH }))).toBe("/sala");
    await open({ token_hash: HASH, sig: sign(HASH, "another key") });
    await open({ token_hash: HASH, sig: sign("b2".repeat(28)) });
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    await open({ token_hash: HASH, sig: sign(HASH, "") });
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it("does not let such a link replace somebody who is signed in", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "somebody" } } });
    expect(target(await open({ token_hash: HASH }))).toBe("/");
    expect(verifyOtp).not.toHaveBeenCalled();
    // The server's own link does: whoever runs it means to.
    await open({ token_hash: HASH, sig: sign(HASH) });
    expect(verifyOtp).toHaveBeenCalledTimes(1);
  });

  // token_hash is sha224(address + code): without a limit here every code could be tried this way.
  it("limits unsigned hashes like typed codes, per caller and overall", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "expired" } });
    for (let n = 0; n < 30; n += 1) await open({ token_hash: `${n}`.padStart(56, "0") });
    expect(verifyOtp).toHaveBeenCalledTimes(8);
    for (let n = 0; n < 200; n += 1) {
      await open({ token_hash: `${n}`.padStart(56, "0") }, `198.51.100.${n}`);
    }
    expect(verifyOtp).toHaveBeenCalledTimes(20);
  });

  it("still opens the server's own link after that", async () => {
    for (let n = 0; n < 200; n += 1) await open({ token_hash: "0".repeat(56) }, `198.51.100.${n}`);
    const response = await open({ token_hash: HASH, sig: sign(HASH) });
    expect(target(response)).toBe("/sala");
  });

  it("goes back to the login page when the token is used or expired", async () => {
    verifyOtp.mockResolvedValue({ error: { message: "expired" } });
    const response = await open({ token_hash: HASH, sig: sign(HASH) });
    expect(target(response)).toBe("/login");
    expect(cookieSet).not.toHaveBeenCalled();
  });
});
