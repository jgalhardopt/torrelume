// @vitest-environment node
import { loadNextConfig } from "../../test/next-config";

it("keeps the proxy's copy of an anonymous request's body small", async () => {
  // Next's default is 10 MB for every request, signed in or not.
  expect((await loadNextConfig()).experimental?.proxyClientMaxBodySize).toBe("2mb");
});
