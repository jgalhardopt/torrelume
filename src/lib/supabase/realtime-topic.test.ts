import { describe, expect, it } from "vitest";
import { realtimeTopic } from "./realtime-topic";

describe("realtimeTopic", () => {
  it("gives every subscription a topic of its own under the same base", () => {
    const first = realtimeTopic("torrelume:nav-counts");
    const second = realtimeTopic("torrelume:nav-counts");
    expect(first).toMatch(/^torrelume:nav-counts:\d+$/);
    expect(second).toMatch(/^torrelume:nav-counts:\d+$/);
    expect(second).not.toBe(first);
  });
});
