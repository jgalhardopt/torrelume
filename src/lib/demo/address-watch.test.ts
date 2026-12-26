// @vitest-environment node
import { addressNote, createAddressWatch, WATCHED_VISITORS } from "./address-watch";

function watch() {
  const said: string[] = [];
  return { said, watch: createAddressWatch((text) => said.push(text)) };
}
const visitors = Array.from({ length: 20 }, (_, n) => `visitor-${n}`);

describe("the demo's note on visitors' addresses", () => {
  it("says at the start how the address is read", () => {
    expect(addressNote({})).toContain("the last entry of X-Forwarded-For (the default: 1 proxy");
    const two = addressNote({ DEMO_PROXY_HOPS: "2", TRUSTED_PROXY_HOPS: "2" });
    expect(two).toContain("entry 2 from the end");
    expect(two).toContain("DEMO_PROXY_HOPS=2: 2 proxies");
    // What the app does with a value it cannot use, not what was typed.
    expect(addressNote({ DEMO_PROXY_HOPS: "x", TRUSTED_PROXY_HOPS: "x" })).toContain("1 proxy");
  });

  it.each(["172.18.0.1", "10.0.0.7", "127.0.0.1", "fd00::1", null])(
    "warns once when the first visitors all come from %s",
    (address) => {
      const { said, watch: w } = watch();
      for (const visitor of visitors.slice(0, WATCHED_VISITORS - 1)) w.see(address, visitor);
      expect(said).toEqual([]);
      for (const visitor of visitors) w.see(address, visitor);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("DEMO_PROXY_HOPS");
      if (address !== null) expect(said[0]).toContain(address);
    },
  );

  it("says nothing about one visitor with many requests, or one without a cookie", () => {
    const { said, watch: w } = watch();
    for (let n = 0; n < 100; n += 1) w.see("172.18.0.1", "visitor-1");
    for (let n = 0; n < 100; n += 1) w.see("172.18.0.1", null);
    expect(said).toEqual([]);
  });

  it("says nothing once visitors can be told apart", () => {
    for (const other of ["203.0.113.9", "172.18.0.2"]) {
      const { said, watch: w } = watch();
      w.see("172.18.0.1", "visitor-a");
      w.see(other, "visitor-b");
      for (const visitor of visitors) w.see("172.18.0.1", visitor);
      expect(said).toEqual([]);
    }
  });
});
