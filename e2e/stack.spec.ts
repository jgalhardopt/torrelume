import fs from "node:fs";
import { expect, test, type APIRequestContext } from "@playwright/test";

/**
 * A fresh Docker install, end to end: sign in with the link the setup script prints, open every page,
 * and check the parts that only exist in the real stack (live updates, files, the database's own call
 * to the app). `STACK_LINK` is that link; the service key is read from `.env`, as setup wrote it.
 */
function stackHeaders(): Record<string, string> {
  const env = Object.fromEntries(
    fs
      .readFileSync(".env", "utf8")
      .split("\n")
      .map((line) => /^([A-Z_0-9]+)=(.*)$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2]?.replace(/^(['"])(.*)\1$/, "$2")]),
  );
  const key = env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
  return { apikey: key, Authorization: `Bearer ${key}`, Prefer: "return=representation" };
}

const PAGES = [
  "/sala",
  "/",
  "/?view=list",
  "/approvals",
  "/activity",
  "/analytics",
  "/atlas",
  "/correio",
  "/calendario",
  "/contactos",
  "/sentinela",
  "/search",
  "/settings",
  "/manual",
];

const rows = async (request: APIRequestContext, path: string): Promise<unknown[]> => {
  const response = await request.get(`/rest/v1/${path}`, { headers: stackHeaders() });
  expect(response.status(), path).toBe(200);
  return (await response.json()) as unknown[];
};

test("a fresh stack works from the sign-in link on", async ({ page, request }) => {
  const headers = stackHeaders();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`${page.url()}: ${error.message}`));

  await test.step("the sign-in link opens the control room", async () => {
    await page.goto(process.env["STACK_LINK"] ?? "");
    await expect(page).toHaveURL(/\/sala/);
  });

  await test.step("every page opens on an empty install", async () => {
    for (const path of PAGES) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      await expect(page, path).not.toHaveURL(/\/(login|403)/);
      await expect(page.locator("main, [role=main]").first(), path).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  let project = "";
  await test.step("a new project reaches the open canvas without a reload", async () => {
    await page.goto("/");
    await page.waitForTimeout(3000); // the live channel joins after the page is ready
    const response = await request.post("/rest/v1/projects", {
      headers,
      data: { slug: "smoke-test", name: "Smoke test project" },
    });
    expect(response.status(), await response.text()).toBe(201);
    project = ((await response.json()) as { id: string }[])[0]?.id ?? "";
    await expect(page.getByText("Smoke test project").first()).toBeVisible({ timeout: 20_000 });
  });

  await test.step("file storage has its three buckets and takes a file", async () => {
    const buckets = await request.get("/storage/v1/bucket", { headers });
    expect(buckets.status()).toBe(200);
    const names = ((await buckets.json()) as { id: string }[]).map((bucket) => bucket.id).sort();
    expect(names).toEqual(["mail-outbox", "project-covers", "task-media"]);
    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    );
    const upload = await request.post(`/storage/v1/object/task-media/smoke/${project}.png`, {
      headers: { ...headers, "content-type": "image/png" },
      data: pixel,
    });
    expect(upload.status(), await upload.text()).toBe(200);
  });

  await test.step("an urgent task makes the database call the app", async () => {
    const response = await request.post("/rest/v1/tasks", {
      headers,
      data: { project_id: project, title: "Smoke test task", priority: "urgent" },
    });
    expect(response.status(), await response.text()).toBe(201);
    await expect
      .poll(async () => (await rows(request, "atlas_decisions?select=id")).length, {
        timeout: 45_000,
      })
      .toBeGreaterThan(0);
  });

  await test.step("the scheduler has called the timed routes", async () => {
    await expect
      .poll(async () => (await rows(request, "cron_heartbeats?select=*")).length, {
        timeout: 90_000,
      })
      .toBeGreaterThan(0);
  });
});

test("a stranger gets the sign-in page, not the app", async ({ request, browser }) => {
  const anonymous = await browser.newContext();
  const page = await anonymous.newPage();
  await page.goto("/sala");
  await expect(page).toHaveURL(/\/login/);
  await anonymous.close();
  for (const path of ["/auth/v1/admin/users", "/auth/v1/signup", "/auth/v1/verify"]) {
    const response = await request.post(path, { data: {} });
    expect(response.status(), path).toBeGreaterThanOrEqual(400);
  }
});
