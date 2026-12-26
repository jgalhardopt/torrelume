// @vitest-environment node
import { loadNextConfig } from "../../test/next-config";
import names from "./env-names.json";
import { closedApiRewrite } from "./routes";

/**
 * Demo mode belongs to the build. `next build` replaces `process.env.NEXT_PUBLIC_DEMO_MODE` in the
 * code only when it is given a value; left out, the server would read it at run time, and one
 * variable would open a production install to everybody. So the config always gives one.
 */
async function config(flag: string | undefined, extra: Record<string, string> = {}) {
  vi.resetModules();
  // Whatever this machine has set must not decide the test.
  for (const name of [...names.refused, ...Object.keys(names.fixed)]) vi.stubEnv(name, "");
  vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", flag);
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
  return loadNextConfig();
}
afterEach(() => vi.unstubAllEnvs());

describe("the demo flag", () => {
  it.each([undefined, "", "0", "true"])(
    "is written into the build as off when it is %s",
    async (flag) => {
      const built = await config(flag);
      expect(built.env?.NEXT_PUBLIC_DEMO_MODE).toBe("0");
      expect(built.env).not.toHaveProperty("NEXT_PUBLIC_SUPABASE_URL");
      expect(await built.rewrites?.()).toMatchObject({ beforeFiles: [] });
    },
  );

  it("closes the API and points nowhere when it is on", async () => {
    const built = await config("1");
    expect(built.env).toMatchObject({
      NEXT_PUBLIC_DEMO_MODE: "1",
      NEXT_PUBLIC_SUPABASE_URL: "https://demo.invalid",
    });
    expect(await built.rewrites?.()).toMatchObject({ beforeFiles: [closedApiRewrite] });
    const [first] = (await built.headers?.()) ?? [];
    const csp = first?.headers.find((header) => header.key === "Content-Security-Policy")?.value;
    expect(csp).not.toContain("demo.invalid");
  });

  it("does not build next to a real setting", async () => {
    await expect(config("1", { TELEGRAM_BOT_TOKEN: "123:abc" })).rejects.toThrow(
      "TELEGRAM_BOT_TOKEN",
    );
  });
});
