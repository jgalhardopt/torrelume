/**
 * The URL rules behind `project_repos` (ADR-0017, docs/01 §9.13).
 */
import { describe, expect, it } from "vitest";

import { parseProjectRepoUrl } from "./github";

const CANONICAL = {
  url: "https://github.com/example-owner/studio-app",
  name: "example-owner/studio-app",
};

describe("parseProjectRepoUrl", () => {
  it("accepts a canonical repo URL", () => {
    expect(parseProjectRepoUrl(CANONICAL.url)).toEqual(CANONICAL);
  });

  it("normalises a trailing slash and a .git suffix", () => {
    expect(parseProjectRepoUrl(`${CANONICAL.url}/`)).toEqual(CANONICAL);
    expect(parseProjectRepoUrl(`${CANONICAL.url}.git`)).toEqual(CANONICAL);
    expect(parseProjectRepoUrl(`  ${CANONICAL.url}.git  `)).toEqual(CANONICAL);
  });

  it("refuses anything that is not a repository root", () => {
    expect(parseProjectRepoUrl("https://github.com/example-owner")).toBeNull();
    expect(parseProjectRepoUrl(`${CANONICAL.url}/tree/main`)).toBeNull();
    expect(parseProjectRepoUrl(`${CANONICAL.url}?tab=readme`)).toBeNull();
    expect(parseProjectRepoUrl(`${CANONICAL.url}#readme`)).toBeNull();
  });

  it("refuses another host or scheme", () => {
    expect(parseProjectRepoUrl("https://gitlab.com/a/b")).toBeNull();
    expect(parseProjectRepoUrl("http://github.com/a/b")).toBeNull();
    expect(parseProjectRepoUrl("git@github.com:a/b.git")).toBeNull();
    expect(parseProjectRepoUrl("")).toBeNull();
    expect(parseProjectRepoUrl("not a url")).toBeNull();
  });

  it("refuses segments that could escape the GitHub path", () => {
    expect(parseProjectRepoUrl("https://github.com/../x")).toBeNull();
    expect(parseProjectRepoUrl("https://github.com/a/b/c")).toBeNull();
  });
});
