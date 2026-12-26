import { afterEach, describe, expect, it, vi } from "vitest";
import { homeUrl, replaceUrl } from "./replace-url";

describe("homeUrl", () => {
  it("is the bare root for an empty query", () => {
    expect(homeUrl("")).toBe("/");
  });
  it("prefixes a non-empty query", () => {
    expect(homeUrl("view=list&q=a")).toBe("/?view=list&q=a");
  });
});

describe("replaceUrl", () => {
  afterEach(() => vi.restoreAllMocks());

  it("rewrites the address with history.replaceState and passes no state of its own", () => {
    const spy = vi.spyOn(window.history, "replaceState");
    replaceUrl("/?view=list");
    expect(spy).toHaveBeenCalledWith(null, "", "/?view=list");
    expect(window.location.search).toBe("?view=list");
    replaceUrl("/");
    expect(window.location.search).toBe("");
  });

  it("never pushes a history entry", () => {
    const push = vi.spyOn(window.history, "pushState");
    replaceUrl("/?x=1");
    expect(push).not.toHaveBeenCalled();
  });
});
