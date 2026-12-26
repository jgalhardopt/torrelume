/** @vitest-environment node */
import { afterEach, describe, expect, it, vi } from "vitest";

import { calendarMailConfig } from "./env";
import { icsProdid, uidDomain } from "./identity";

afterEach(() => vi.unstubAllEnvs());

/** `calendar_events.uid`, migration 100. */
const UID_CHECK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}@[A-Za-z0-9.-]{1,253}$/;

describe("uidDomain", () => {
  it.each([
    ["https://mind.example.com", "", "mind.example.com"],
    ["http://localhost:3000", "", "localhost"],
    ["http://192.168.1.20:3000/", "", "192.168.1.20"],
    ["http://[::1]:3000", "", "localhost"],
    ["", "", "localhost"],
    ["https://mind.example.com", "calendar.example.org", "calendar.example.org"],
    ["https://mind.example.com", "not a domain", "mind.example.com"],
  ])("site %j, CALENDAR_UID_DOMAIN %j → %s", (site, chosen, expected) => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", site);
    vi.stubEnv("CALENDAR_UID_DOMAIN", chosen);
    expect(uidDomain()).toBe(expected);
    expect(`0b9f3c1e-1111-4222-8333-444455556666@${uidDomain()}`).toMatch(UID_CHECK);
  });
});

describe("icsProdid", () => {
  it("carries the app's name and language, in one line and four fields", () => {
    vi.stubEnv("APP_NAME", "Ops // Room\n2");
    vi.stubEnv("APP_LOCALE", "en");
    expect(icsProdid()).toBe("-//Ops   Room 2//Calendar//EN");
    expect(icsProdid().split("//")).toHaveLength(4);
  });
});

describe("the sender's name", () => {
  const env = {
    CALENDAR_SMTP_HOST: "smtp.example.com",
    CALENDAR_SMTP_PORT: "465",
    CALENDAR_SMTP_USER: "noreply@example.com",
    CALENDAR_SMTP_PASS: "not-a-real-password",
    CALENDAR_INVITE_TO: "alex@example.com",
  };
  it("is CALENDAR_FROM's, else the app's calendar", () => {
    vi.stubEnv("APP_NAME", "Ops");
    const name = (from: string) => {
      const cfg = calendarMailConfig({ ...env, CALENDAR_FROM: from });
      return cfg.ok ? cfg.config.from.name : null;
    };
    expect(name("Team <noreply@example.com>")).toBe("Team");
    expect(name("noreply@example.com")).toBe("Agenda Ops");
    vi.stubEnv("APP_LOCALE", "en");
    expect(name("noreply@example.com")).toBe("Ops calendar");
  });
});
