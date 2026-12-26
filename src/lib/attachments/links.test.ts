import { describe, expect, it } from "vitest";
import {
  GITHUB_META_TTL_MS,
  detectLinkKind,
  githubApiUrl,
  hostnameOf,
  isHttpsUrl,
  isMetaFresh,
  metaOf,
  parseGithubRepo,
  readGithubMeta,
  relativeTime,
} from "./links";

describe("isHttpsUrl", () => {
  it("accepts https and nothing else", () => {
    expect(isHttpsUrl("https://github.com/a/b")).toBe(true);
    expect(isHttpsUrl("http://example.com/x")).toBe(false);
    expect(isHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpsUrl("data:text/html,<b>")).toBe(false);
    expect(isHttpsUrl("not a url")).toBe(false);
  });

  it("enforces the column's length bounds", () => {
    expect(isHttpsUrl("https://a.b")).toBe(false); // 11 chars, below the check constraint
    expect(isHttpsUrl(`https://example.com/${"x".repeat(2100)}`)).toBe(false);
  });
});

describe("hostnameOf / detectLinkKind", () => {
  it("strips www and derives the kind from the host", () => {
    expect(hostnameOf("https://www.example.com/x")).toBe("example.com");
    expect(detectLinkKind("https://github.com/example-owner/torrelume")).toBe("github");
    expect(detectLinkKind("https://example.com")).toBe("website");
    expect(detectLinkKind("nonsense")).toBe("other");
  });
});

describe("parseGithubRepo", () => {
  it("reads owner and repo, including from a deep link", () => {
    expect(parseGithubRepo("https://github.com/example-owner/torrelume")).toEqual({
      owner: "example-owner",
      repo: "torrelume",
    });
    expect(parseGithubRepo("https://github.com/example-owner/torrelume/tree/main/docs")).toEqual({
      owner: "example-owner",
      repo: "torrelume",
    });
    expect(parseGithubRepo("https://github.com/example-owner/torrelume.git")).toEqual({
      owner: "example-owner",
      repo: "torrelume",
    });
  });

  it("refuses a profile, a non-GitHub host and a segment that could escape the API path", () => {
    expect(parseGithubRepo("https://github.com/example-owner")).toBeNull();
    expect(parseGithubRepo("https://gitlab.com/a/b")).toBeNull();
    expect(parseGithubRepo("https://github.com/a/..%2F..%2Fusers")).toBeNull();
  });

  it("builds the API URL for a parsed repo", () => {
    expect(githubApiUrl({ owner: "a", repo: "b" })).toBe("https://api.github.com/repos/a/b");
  });
});

describe("readGithubMeta / metaOf", () => {
  const payload = {
    full_name: "example-owner/torrelume",
    description: "central intelligence",
    stargazers_count: 42,
    default_branch: "main",
    pushed_at: "2026-09-15T10:00:00Z",
    extra: "ignored",
  };

  it("keeps only the cached subset", () => {
    expect(readGithubMeta(payload, "2026-09-16T10:00:00Z")).toEqual({
      full_name: "example-owner/torrelume",
      description: "central intelligence",
      stars: 42,
      default_branch: "main",
      pushed_at: "2026-09-15T10:00:00Z",
      fetched_at: "2026-09-16T10:00:00Z",
    });
  });

  it("nulls every field the API did not send rather than trusting its shape", () => {
    expect(readGithubMeta({}, "2026-09-16T10:00:00Z")).toEqual({
      full_name: null,
      description: null,
      stars: null,
      default_branch: null,
      pushed_at: null,
      fetched_at: "2026-09-16T10:00:00Z",
    });
  });

  it("round-trips what it stored, so `stars` survives a read back", () => {
    const stored = readGithubMeta(payload, "2026-09-16T10:00:00Z");
    expect(metaOf(stored as unknown as Parameters<typeof metaOf>[0])).toEqual(stored);
  });

  it("reads back nothing from the `{}` column default", () => {
    expect(metaOf({})).toBeNull();
    expect(metaOf(null)).toBeNull();
    expect(metaOf([1, 2])).toBeNull();
  });
});

describe("isMetaFresh", () => {
  const now = Date.parse("2026-09-16T12:00:00Z");

  it("is fresh inside the hour and stale outside it", () => {
    expect(isMetaFresh({ fetched_at: "2026-09-16T11:30:00Z" }, now)).toBe(true);
    expect(isMetaFresh({ fetched_at: "2026-09-16T10:00:00Z" }, now)).toBe(false);
    expect(isMetaFresh({}, now)).toBe(false);
    expect(GITHUB_META_TTL_MS).toBe(3_600_000);
  });
});

describe("relativeTime", () => {
  const now = Date.parse("2026-09-16T12:00:00Z");

  it("formats in pt-PT and degrades to an empty string", () => {
    expect(relativeTime("2026-09-13T12:00:00Z", now)).toContain("3 dias");
    expect(relativeTime(null, now)).toBe("");
    expect(relativeTime("not a date", now)).toBe("");
  });
});
