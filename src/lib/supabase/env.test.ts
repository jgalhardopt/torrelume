import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adminEmail,
  adminEmailOrUndefined,
  hasPublicSupabaseEnv,
  siteUrl,
  supabaseServiceRoleKey,
  supabaseUrl,
} from "./env";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("supabase env readers", () => {
  it("throws a named, actionable error when a variable is missing", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(() => supabaseUrl()).toThrowError(/NEXT_PUBLIC_SUPABASE_URL/);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(() => supabaseServiceRoleKey()).toThrowError(/\.env\.example/);
  });

  it("returns the value when present", () => {
    vi.stubEnv("ADMIN_EMAIL", "owner@example.com");
    expect(adminEmail()).toBe("owner@example.com");
    expect(adminEmailOrUndefined()).toBe("owner@example.com");
  });

  it("never throws from the optional reader", () => {
    vi.stubEnv("ADMIN_EMAIL", "");
    expect(adminEmailOrUndefined()).toBeUndefined();
  });

  it("strips trailing slashes from the site url", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com//");
    expect(siteUrl()).toBe("https://app.example.com");
  });

  it("reports whether the public pair is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    expect(hasPublicSupabaseEnv()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    expect(hasPublicSupabaseEnv()).toBe(true);
  });
});
