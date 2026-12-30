import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decideRoute,
  isAdminEmail,
  isOtpSessionFresh,
  isPublicPath,
  OTP_SESSION_MS,
  bounceNextPath,
  safeNextPath,
  START_PATH,
  type RouteUser,
  isMemberPath,
} from "./routing";

const admin: RouteUser = { id: "u-1", email: "owner@example.com", isAdmin: true };
const stranger: RouteUser = { id: "u-2", email: "someone@else.example", isAdmin: false };

describe("isAdminEmail", () => {
  it("matches the admin address ignoring case", () => {
    expect(isAdminEmail("Owner@Example.com", "owner@example.com")).toBe(true);
  });

  it("matches ignoring surrounding whitespace", () => {
    expect(isAdminEmail("  owner@example.com \n", "owner@example.com")).toBe(true);
  });

  it("rejects a different address", () => {
    expect(isAdminEmail("someone@else.example", "owner@example.com")).toBe(false);
  });

  it("rejects null, undefined and empty input", () => {
    expect(isAdminEmail(null, "owner@example.com")).toBe(false);
    expect(isAdminEmail(undefined, "owner@example.com")).toBe(false);
    expect(isAdminEmail("", "owner@example.com")).toBe(false);
  });

  it("rejects everything when the expected address is missing or empty", () => {
    expect(isAdminEmail("owner@example.com", undefined)).toBe(false);
    expect(isAdminEmail("owner@example.com", "")).toBe(false);
    expect(isAdminEmail("", "")).toBe(false);
  });
});

describe("isPublicPath", () => {
  it.each(["/login", "/login/", "/403", "/auth/callback", "/share/abc123", "/api/ingest", "/_next/static/chunk.js", "/favicon.ico", "/logo.svg"])(
    "treats %s as public",
    (path) => {
      expect(isPublicPath(path)).toBe(true);
    },
  );

  it.each(["/", "/projects", "/projects/123", "/settings", "/sharing", "/logins"])(
    "treats %s as protected",
    (path) => {
      expect(isPublicPath(path)).toBe(false);
    },
  );
});

describe("decideRoute", () => {
  it("allows public paths without a session", () => {
    expect(decideRoute("/login", null)).toEqual({ kind: "allow" });
    expect(decideRoute("/auth/callback", null)).toEqual({ kind: "allow" });
    expect(decideRoute("/share/token", null)).toEqual({ kind: "allow" });
    expect(decideRoute("/api/ingest", null)).toEqual({ kind: "allow" });
  });

  it("sends anonymous visitors of protected paths to /login", () => {
    expect(decideRoute("/", null)).toEqual({ kind: "redirect", to: "/login" });
    expect(decideRoute("/projects/abc", null)).toEqual({ kind: "redirect", to: "/login" });
  });

  it("sends a signed-in non-admin to /403", () => {
    expect(decideRoute("/settings", stranger)).toEqual({ kind: "redirect", to: "/403" });
  });

  it("lets a signed-in non-admin reach /403 and /login without a loop", () => {
    expect(decideRoute("/403", stranger)).toEqual({ kind: "allow" });
    expect(decideRoute("/login", stranger)).toEqual({ kind: "allow" });
  });

  it("allows the admin everywhere", () => {
    expect(decideRoute("/", admin)).toEqual({ kind: "allow" });
    expect(decideRoute("/projects/abc", admin)).toEqual({ kind: "allow" });
  });
});

describe("safeNextPath", () => {
  it("keeps a same-origin relative path", () => {
    expect(safeNextPath("/settings")).toBe("/settings");
    expect(safeNextPath("/projects/abc?tab=tasks#top")).toBe("/projects/abc?tab=tasks#top");
  });

  // ADR-0020 decision 8 — the fallback is the start page, the Sala de controlo.
  it("falls back to the start page for a missing or empty value", () => {
    expect(START_PATH).toBe("/sala");
    expect(safeNextPath(null)).toBe(START_PATH);
    expect(safeNextPath(undefined)).toBe(START_PATH);
    expect(safeNextPath("")).toBe(START_PATH);
  });

  it("reads the proxy's bare / bounce as the start page, while any other target wins", () => {
    expect(safeNextPath("/")).toBe(START_PATH);
    expect(safeNextPath("/?view=list")).toBe("/?view=list");
    expect(safeNextPath("/?view=canvas&project=abc")).toBe("/?view=canvas&project=abc");
    expect(safeNextPath("/sala")).toBe("/sala");
  });

  it("rejects absolute and protocol-relative targets", () => {
    expect(safeNextPath("https://evil.com")).toBe(START_PATH);
    expect(safeNextPath("//evil.com")).toBe(START_PATH);
    expect(safeNextPath("javascript:alert(1)")).toBe(START_PATH);
  });

  it("rejects the backslash form the URL parser folds into //", () => {
    // `new URL("/\\evil.com", origin)` resolves to https://evil.com/.
    expect(safeNextPath("/\\evil.com")).toBe(START_PATH);
    expect(safeNextPath("/\\\\evil.com")).toBe(START_PATH);
    expect(new URL(safeNextPath("/\\evil.com"), "https://torrelume.example").origin).toBe(
      "https://torrelume.example",
    );
  });

  it("rejects whitespace, control characters and absurd lengths", () => {
    expect(safeNextPath("/ok\nSet-Cookie: x=1")).toBe(START_PATH);
    expect(safeNextPath("/a b")).toBe(START_PATH);
    // The raw control bytes are now proper `\u` escapes in the source; keep them covered.
    expect(safeNextPath("/a\u0000b")).toBe(START_PATH);
    expect(safeNextPath("/a\u001fb")).toBe(START_PATH);
    expect(safeNextPath("/a\u007fb")).toBe(START_PATH);
    expect(safeNextPath(`/${"a".repeat(600)}`)).toBe(START_PATH);
  });
});

describe("isOtpSessionFresh (ADR-0015)", () => {
  const NOW = 1_800_000_000_000;

  it("accepts a mark inside the 24 h window", () => {
    expect(isOtpSessionFresh(String(NOW - 1_000), NOW)).toBe(true);
    expect(isOtpSessionFresh(String(NOW - OTP_SESSION_MS + 1), NOW)).toBe(true);
  });

  it("the window is 7 days: 6 days old is fresh, 8 days old is not", () => {
    const DAY = 24 * 60 * 60 * 1000;
    expect(OTP_SESSION_MS).toBe(7 * DAY);
    expect(isOtpSessionFresh(String(NOW - 6 * DAY), NOW)).toBe(true);
    expect(isOtpSessionFresh(String(NOW - 8 * DAY), NOW)).toBe(false);
  });

  it("rejects a missing, malformed, stale or absurdly future mark", () => {
    expect(isOtpSessionFresh(null, NOW)).toBe(false);
    expect(isOtpSessionFresh(undefined, NOW)).toBe(false);
    expect(isOtpSessionFresh("", NOW)).toBe(false);
    expect(isOtpSessionFresh("not-a-number", NOW)).toBe(false);
    expect(isOtpSessionFresh("0", NOW)).toBe(false);
    expect(isOtpSessionFresh("-5", NOW)).toBe(false);
    expect(isOtpSessionFresh(String(NOW - OTP_SESSION_MS), NOW)).toBe(false);
    expect(isOtpSessionFresh(String(NOW + 25 * 60 * 60 * 1000), NOW)).toBe(false);
    expect(isOtpSessionFresh(String(NOW + 2 * 60 * 60 * 1000), NOW)).toBe(false);
  });

  it("tolerates a slightly future mark (device clock skew)", () => {
    expect(isOtpSessionFresh(String(NOW + 1_000), NOW)).toBe(true);
  });
});

describe("bounceNextPath", () => {
  it("keeps the query, so a bounced list comes back as the list", () => {
    expect(bounceNextPath("/", "?view=list")).toBe("/?view=list");
    expect(bounceNextPath("/", "?view=list&project=abc&task=t1")).toBe(
      "/?view=list&project=abc&task=t1",
    );
    expect(bounceNextPath("/activity", "?before=2026-11-14_7")).toBe("/activity?before=2026-11-14_7");
    expect(safeNextPath(bounceNextPath("/", "?view=list"))).toBe("/?view=list");
  });

  it("is the bare path without a query, and the bare root still means the start page", () => {
    expect(bounceNextPath("/sala", "")).toBe("/sala");
    expect(bounceNextPath("/", "")).toBe("/");
    expect(safeNextPath(bounceNextPath("/", ""))).toBe(START_PATH);
  });

  it("drops a query safeNextPath would refuse, and one past the length cap", () => {
    expect(bounceNextPath("/", "?q=a b")).toBe("/");
    expect(bounceNextPath("/", "?q=a\\b")).toBe("/");
    expect(bounceNextPath("/search", `?q=${"x".repeat(600)}`)).toBe("/search");
  });
});

describe("pages for other people (ADR-0032)", () => {
  const ana = { id: "a", email: "ana@example.com", isAdmin: false };

  it("are the four that ask who is reading; the owner's stay closed, and the start page sends them home", () => {
    for (const path of ["/", "/calendario", "/contactos", "/contactos/x", "/search"]) {
      expect(decideRoute(path, ana)).toEqual({ kind: "allow" });
    }
    for (const path of ["/settings", "/correio", "/atlas", "/approvals", "/sentinela", "/manual"]) {
      expect(isMemberPath(path)).toBe(false);
      expect(decideRoute(path, ana)).toEqual({ kind: "redirect", to: "/403" });
    }
    expect(decideRoute("/sala", ana)).toEqual({ kind: "redirect", to: "/" });
    expect(decideRoute("/sala", { ...ana, isAdmin: true })).toEqual({ kind: "allow" });
  });

  it("and every page outside the owner's group is one of them", () => {
    const pages = readdirSync("src/app/(app)", { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "(admin)")
      .map((entry) => entry.name);
    expect(pages.sort()).toEqual(["calendario", "contactos", "search"]);
    for (const page of pages) expect(isMemberPath(`/${page}`)).toBe(true);
  });

  it("open by first segment, and nothing beside them", () => {
    const paths = new Set(["sala"]);
    expect(decideRoute("/sala", ana, paths)).toEqual({ kind: "allow" });
    expect(decideRoute("/sala/x", ana, paths)).toEqual({ kind: "allow" });
    expect(decideRoute("/salas", ana, paths)).toEqual({ kind: "redirect", to: "/403" });
    expect(decideRoute("/settings/sala", ana, paths)).toEqual({ kind: "redirect", to: "/403" });
  });
});
