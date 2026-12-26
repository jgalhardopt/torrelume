import { describe, expect, it } from "vitest";
import { sessionCookieOptions } from "./cookies";

/**
 * The auth cookie must be `Secure` in production, and must NOT be in development or the
 * http://localhost browser drops it. `httpOnly` is intentionally absent (the browser client needs
 * to read it for Realtime auth).
 */
describe("sessionCookieOptions", () => {
  it("is Secure, SameSite=Lax and rooted at / in production", () => {
    expect(sessionCookieOptions(true)).toEqual({ path: "/", sameSite: "lax", secure: true });
  });

  it("drops Secure over plain http in development", () => {
    expect(sessionCookieOptions(false)).toEqual({ path: "/", sameSite: "lax", secure: false });
  });

  it("follows an explicit http:// site URL in production, and only that", () => {
    expect(sessionCookieOptions(true, "http://192.168.1.10:3000").secure).toBe(false);
    expect(sessionCookieOptions(true, "https://app.example.com").secure).toBe(true);
    expect(sessionCookieOptions(true, undefined).secure).toBe(true);
  });

  it("does not set httpOnly (the browser client must read the session cookie)", () => {
    expect(sessionCookieOptions(true)).not.toHaveProperty("httpOnly");
  });
});
