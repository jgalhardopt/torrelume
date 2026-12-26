/** @vitest-environment node */
import { afterEach, describe, expect, it, vi } from "vitest";

import { configuredSiteUrl, siteHostname, siteUrl } from "./site-url";

afterEach(() => vi.unstubAllEnvs());

describe("the instance's own address", () => {
  it("comes from NEXT_PUBLIC_SITE_URL, without a trailing slash", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", " https://torrelume.example.com:8443/ ");
    expect(siteUrl()).toBe("https://torrelume.example.com:8443");
    expect(siteHostname()).toBe("torrelume.example.com");
  });

  it.each(["", "torrelume.example.com", "javascript:alert(1)", "https://"])(
    "falls back to localhost, never to another host (%j)",
    (value) => {
      vi.stubEnv("NEXT_PUBLIC_SITE_URL", value);
      expect(configuredSiteUrl()).toBeNull();
      expect(siteUrl()).toBe("http://localhost:3000");
      expect(siteHostname()).toBe("localhost");
    },
  );
});
