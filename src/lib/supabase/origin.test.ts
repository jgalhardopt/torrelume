import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import { publicOrigin } from "./origin";

const req = (headers: Record<string, string> = {}) =>
  new NextRequest("https://0.0.0.0:3000/auth/callback?code=1", { headers });

describe("publicOrigin", () => {
  const prev = process.env.NEXT_PUBLIC_SITE_URL;
  afterEach(() => {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = prev;
  });

  it("prefers NEXT_PUBLIC_SITE_URL and strips a trailing slash", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://app.example.com/";
    expect(publicOrigin(req())).toBe("https://app.example.com");
  });

  it("never trusts x-forwarded-host", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(publicOrigin(req({ "x-forwarded-host": "evil.example" }))).toBe("https://0.0.0.0:3000");
  });

  it("falls back to the request origin last", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(publicOrigin(req())).toBe("https://0.0.0.0:3000");
  });
});
