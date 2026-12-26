// @vitest-environment node
import nextConfig from "../../../next.config";

it("keeps the proxy's copy of an anonymous request's body small", () => {
  // Next's default is 10 MB for every request, signed in or not.
  expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe("2mb");
});
