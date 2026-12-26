import { afterEach, describe, expect, it, vi } from "vitest";
import { isAdminEmail } from "./session";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isAdminEmail (session re-export)", () => {
  it("falls back to ADMIN_EMAIL when no expected address is given", () => {
    vi.stubEnv("ADMIN_EMAIL", "owner@example.com");
    expect(isAdminEmail("OWNER@EXAMPLE.COM")).toBe(true);
    expect(isAdminEmail("intruder@example.com")).toBe(false);
  });

  it("fails closed when ADMIN_EMAIL is not configured", () => {
    vi.stubEnv("ADMIN_EMAIL", "");
    expect(isAdminEmail("owner@example.com")).toBe(false);
  });

  it("honours an explicit expected address over the environment", () => {
    vi.stubEnv("ADMIN_EMAIL", "owner@example.com");
    expect(isAdminEmail("other@example.com", "other@example.com")).toBe(true);
  });
});
