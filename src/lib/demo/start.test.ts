// @vitest-environment node
import { DemoNetworkBlocked } from "./network";
import { startDemo } from "./start";
import names from "./env-names.json";

describe("the start of a demo server", () => {
  beforeEach(() => {
    for (const name of [...names.refused, ...Object.keys(names.fixed)]) vi.stubEnv(name, "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("ends the process next to a real setting, before anything else", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_real");
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    expect(() => startDemo()).toThrow("exit 1");
    expect(said.mock.calls.flat().join(" ")).toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(said.mock.calls.flat().join(" ")).not.toContain("sb_secret_real");
    expect(process.env.ADMIN_EMAIL).toBe("");
  });

  it("closes the network and fills in the placeholders", async () => {
    vi.stubEnv("PORT", "4010");
    startDemo();
    expect(process.env.ADMIN_EMAIL).toBe("robin@example.com");
    const error = await fetch("https://example.com/").then(
      () => null,
      (reason: Error) => reason.cause,
    );
    expect(error).toBeInstanceOf(DemoNetworkBlocked);
  });
});
