// @vitest-environment node
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { CLOSED_API, closedApiRewrite, isOpenApi } from "./routes";

const API = join(__dirname, "../../app/api");
const routes = readdirSync(API, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith("route.ts"))
  .map((file) => file.replace(/\/route\.ts$/, ""));

/** What Next compiles the rewrite's `source` to: the whole path, letter case ignored. */
const rewritten = (path: string): boolean => {
  const rest = /^\/api\/:path\((.*)\)$/.exec(closedApiRewrite.source)?.[1] ?? "";
  return new RegExp(`^/api/(${rest})$`, "i").test(path);
};

describe("the demo's API", () => {
  it.each(routes)("%s is open or closed, never both or neither", (route) => {
    const path = `/api/${route.replace("[...path]", "rest/v1/tasks").replace(/\[\w+\]/g, "x1")}`;
    const closed = CLOSED_API.some((folder) => route === folder || route.startsWith(`${folder}/`));
    expect(isOpenApi(path)).toBe(!closed);
    expect(rewritten(path)).toBe(closed);
  });

  it.each([
    "/api/agent/tasks",
    "/api/%61gent/tasks",
    "/api/health/../agent/tasks",
    "/api/health%2F..%2Fagent",
    "/api/health/x",
    "/api/healthy",
    "/api/xhealth",
    "/api/atlas/call/token",
    "/api/atlas/sessions/a/b/c",
    "/api/mail/anything",
    "/api/demo/supabase",
    "/api/something-new",
  ])("sends %s to the closed door", (path) => {
    expect(rewritten(path)).toBe(true);
  });
});
