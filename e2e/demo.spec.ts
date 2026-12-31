import { expect, test as base, type Browser, type Page } from "@playwright/test";

import { settling } from "./fixtures/settled";

/**
 * The public demo in a browser (`playwright.demo.config.ts`): every page works, a visitor can really
 * use it, nobody sees what somebody else did, and what it does not offer says so.
 */
const REFUSED = "Not available in the demo.";

const test = base.extend({
  page: async ({ page }, provide) => provide(settling(page)),
});

/** Fails the test on anything the browser reports as an error. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`${page.url()} ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`${page.url()} ${error.message}`));
  return errors;
}

async function expectHealthy(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[data-state="error"]')).toHaveCount(0);
  await expect(page.locator("main")).toBeVisible();
  // Nothing was refused by only looking.
  await expect(page.getByText(REFUSED)).toHaveCount(0);
}

const secondVisitor = async (browser: Browser, baseURL: string | undefined): Promise<Page> =>
  settling(
    await (await browser.newContext({ ...(baseURL === undefined ? {} : { baseURL }) })).newPage(),
  );

const cloud = (page: Page, name: string) =>
  page.locator(".react-flow__node").filter({ hasText: name }).first();

const PAGES = [
  "/",
  "/?view=canvas",
  "/?view=list",
  "/?view=list&inbox=1",
  "/sala",
  "/approvals",
  "/atlas",
  "/atlas/chamadas",
  "/correio",
  "/calendario",
  "/contactos",
  "/contactos/organizacoes",
  "/activity",
  "/analytics",
  "/analytics?days=30",
  "/sentinela",
  "/search?q=ferry",
  "/settings",
  "/settings/people",
  "/manual",
];

test.describe("every page", () => {
  for (const path of PAGES) {
    test(`${path} renders @phone`, async ({ page }) => {
      const errors = watch(page);
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      await expectHealthy(page);
      expect(errors).toEqual([]);
    });
  }

  test("an approval is decided from its card with the agent's own option", async ({ page }) => {
    await page.goto("/approvals");
    const card = page
      .getByRole("main")
      .getByTestId("approval-card")
      .filter({ hasText: "Which voice should read" });
    await expect(card.getByText("Eleven visitors listened.", { exact: false })).toBeVisible();
    await expect(card.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await card.getByRole("button", { name: "Calm", exact: true }).click();
    await expect(card).toHaveCount(0);
  });

  test("the control room has the visitor's day", async ({ page }) => {
    await page.goto("/sala");
    // Inside `main`: while the page streams in, React holds a second, hidden copy outside it.
    await expect(
      page.getByRole("main").getByText(/5 approval requests waiting for you/),
    ).toBeVisible();
    await expect(
      page.getByRole("main").getByText("Send the proposal for the booking site").first(),
    ).toBeVisible();
    await expect(page.getByText("4 unread messages")).toBeVisible();
  });

  test("nothing looks unfinished: no first steps, no mark of something not set up", async ({
    page,
  }) => {
    // On a phone the menu lists every page; on a desktop only the ones the bar has no room for.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/sala");
    await expectHealthy(page);
    await expect(page.getByText(/first steps|get started/i)).toHaveCount(0);
    await page.getByRole("button", { name: /^More/ }).first().click();
    await expect(page.getByTestId("more-correio")).toBeAttached();
    await expect(page.getByText("Not set up")).toHaveCount(0);
  });

  test("the bar leads nowhere else", async ({ page }) => {
    await page.goto("/sala");
    const links = await page
      .locator("header nav a[href^='/']")
      .evaluateAll((all) => all.map((link) => link.getAttribute("href") ?? ""));
    expect(links.length).toBeGreaterThan(8);
    expect(links.filter((href) => !PAGES.includes(href))).toEqual([]);
  });

  test("a call, a person and an organization open", async ({ page }) => {
    const errors = watch(page);
    await page.goto("/atlas/chamadas");
    await page.locator("main a[href^='/atlas/chamadas/']").first().click();
    await expect(page.getByText("Good morning. What does today look like?")).toBeVisible();
    await expectHealthy(page);
    await page.goto("/contactos");
    await page
      .getByRole("link", { name: /Maud Ellery/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { name: "Maud Ellery" })).toBeVisible();
    await page.getByRole("main").getByRole("link", { name: "Fennimoor Ferries" }).first().click();
    await expectHealthy(page);
    expect(errors).toEqual([]);
  });
});

test.describe("a visitor", () => {
  test("moves a cloud, and only they see it moved", async ({ page, browser, baseURL }) => {
    const errors = watch(page);
    const place = async (where: Page) => {
      await cloud(where, "Sprig Diary").waitFor();
      return cloud(where, "Sprig Diary").evaluate((node) => (node as HTMLElement).style.transform);
    };
    await page.goto("/?view=canvas");
    const before = await place(page);
    await page.waitForTimeout(600); // the opening zoom
    const box = (await cloud(page, "Sprig Diary").boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.8];
    const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.ok());
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 50, { steps: 8 });
    await page.mouse.up();
    await saved;
    const after = await place(page);
    expect(after).not.toBe(before);
    await page.reload();
    expect(await place(page)).toBe(after);

    const other = await secondVisitor(browser, baseURL);
    await other.goto("/?view=canvas");
    expect(await place(other)).toBe(before);
    expect(errors).toEqual([]);
  });

  test("finishes a task", async ({ page, browser, baseURL }) => {
    const errors = watch(page);
    const title = "Walk the pier and scan every QR sign";
    const row = (where: Page) => where.getByTestId("master-list-row").filter({ hasText: title });
    await page.goto("/?view=list");
    await row(page)
      .getByRole("checkbox", { name: `Complete ${title}` })
      .click();
    await expect(row(page)).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("master-list")).toBeVisible();
    await expect(row(page)).toHaveCount(0);

    const other = await secondVisitor(browser, baseURL);
    await other.goto("/?view=list");
    await expect(row(other)).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("adds an event to the calendar", async ({ page }) => {
    const errors = watch(page);
    await page.goto("/calendario");
    await page.getByRole("button", { name: "New event" }).click();
    await page.getByRole("textbox", { name: /title/i }).first().fill("Tea with Maud");
    await page
      .getByRole("button", { name: /^(create|save|add)/i })
      .last()
      .click();
    await expect(page.getByTestId("toast")).toHaveText(/Event created\./);
    await page.reload();
    await expect(page.getByText("Tea with Maud").first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("decides an approval @phone", async ({ page, browser, baseURL }) => {
    const errors = watch(page);
    await page.goto("/approvals");
    const cards = page.getByTestId("approval-card");
    await expect(cards).toHaveCount(5);
    const deploy = cards.filter({ hasText: "Put the winter timetable online now?" });
    await deploy.getByRole("button", { name: "Approve" }).click();
    await expect(deploy).toHaveCount(0);
    await page.reload();
    await expect(cards).toHaveCount(4);
    // The agent's task goes on, and the history says who decided.
    await page.goto("/activity");
    await expect(
      page.getByRole("main").getByText("Put the winter timetable online").first(),
    ).toBeVisible();

    const other = await secondVisitor(browser, baseURL);
    await other.goto("/approvals");
    await expect(other.getByTestId("approval-card")).toHaveCount(5);
    expect(errors).toEqual([]);
  });
});

test.describe("mail", () => {
  test("a visitor reads a message, and nobody else's is read", async ({
    page,
    browser,
    baseURL,
  }) => {
    const errors = watch(page);
    const message = (where: Page) => where.getByRole("button", { name: /A map of our campsite/ });
    await page.goto("/correio");
    await message(page).click();
    await expect(page.frameLocator("iframe").getByText(/140 pitches/)).toBeVisible();
    await expect(message(page)).not.toHaveAttribute("data-unread", "true");
    const other = await secondVisitor(browser, baseURL);
    await other.goto("/correio");
    await expect(message(other)).toHaveAttribute("data-unread", "true");
    await expect(page.getByText(REFUSED)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("Atlas and a fresh start", () => {
  test("talks to Atlas", async ({ page }) => {
    const errors = watch(page);
    await page.goto("/atlas");
    await page.getByRole("textbox", { name: /Atlas/ }).fill("What is waiting for me?");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/5 questions are waiting/)).toBeVisible();
    await expect(page.getByText(/You can answer them in/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("starts again by signing out", async ({ page }) => {
    await page.goto("/approvals");
    await page.getByTestId("approval-card").first().getByRole("button", { name: "Reject" }).click();
    await expect(page.getByTestId("approval-card")).toHaveCount(4);
    await page.goto("/logout");
    await page.goto("/approvals");
    await expect(page.getByTestId("approval-card")).toHaveCount(5);
  });
});

test.describe("See as", () => {
  /** The demo as one of its four invented colleagues; "owner" is the visitor's own view again. */
  const seeAs = async (page: Page, who: string): Promise<void> => {
    await page.getByTestId("demo-see-as").selectOption(who);
    await page.waitForURL((url) => url.pathname === "/");
    await expect(page.getByTestId("demo-see-as")).toHaveValue(who);
    await page.waitForLoadState("networkidle");
  };
  const openProject = async (page: Page, name: string): Promise<void> => {
    await page.goto("/?view=list");
    await page.getByTestId("master-list-row").filter({ hasText: name }).first().click();
    await expect(page.getByTestId("slide-over")).toBeVisible();
  };

  test("a colleague gets their projects and their parts, and nothing of the owner's pages @phone", async ({
    page,
  }) => {
    const errors = watch(page);
    await page.goto("/?view=list");
    const list = page.getByTestId("master-list");
    await expect(list).toContainText("Marrowby Museum");

    // Tamsin leads one project and has another through her department.
    await seeAs(page, "tamsin");
    await page.goto("/?view=list");
    await expect(list).toContainText("Fennimoor Ferries");
    await expect(list).not.toContainText("Marrowby Museum");
    await expect(list).not.toContainText("Tandem Timer");
    // The owner's pages send her back, and a project that is not hers is not there.
    for (const path of ["/sala", "/settings/people", "/approvals", "/correio"]) {
      await page.goto(path);
      await expect(page).toHaveURL((url) => url.pathname === "/");
    }
    await expectHealthy(page);
    expect(errors).toEqual([]);
  });

  test("Money is there for the one person who was given it", async ({ page }) => {
    const errors = watch(page);
    await page.goto("/");
    await seeAs(page, "tamsin");
    await openProject(page, "Read the winter timetable on a phone at the pier");
    const panel = page.getByTestId("slide-over");
    await expect(panel.getByTestId("closed-money")).toBeVisible();
    await expect(panel).not.toContainText("18,400");

    await seeAs(page, "idris");
    await openProject(page, "Send the second invoice to the ferries");
    await expect(panel.getByTestId("project-money")).toContainText("18,400");
    await expect(panel.getByTestId("closed-money")).toHaveCount(0);

    // Maeve reads one project: nothing to add, and two parts closed.
    await seeAs(page, "maeve");
    await page.goto("/?view=list");
    await expect(page.getByTestId("master-list")).toContainText("Marrowby Museum");
    await expect(page.getByTestId("master-list")).not.toContainText("Fennimoor Ferries");
    await page.getByTestId("master-list-row").first().click();
    await expect(panel.getByTestId("closed-money")).toBeVisible();
    await expect(panel.getByTestId("closed-clients")).toBeVisible();
    await expect(panel.getByTestId("add-tasks")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("what a colleague writes carries their name, and the owner decides who sees what", async ({
    page,
    browser,
    baseURL,
  }) => {
    const errors = watch(page);
    await page.goto("/");
    await seeAs(page, "tamsin");
    await openProject(page, "Read the winter timetable on a phone at the pier");
    const panel = page.getByTestId("slide-over");
    await panel.getByTestId("add-tasks").click();
    await page.getByTestId("quick-add-textarea").fill("Ask Maud for the pier photos");
    await page.getByTestId("quick-add-submit").click();
    await expect(panel).toContainText("Ask Maud for the pier photos");
    // The panel shows the task before the server has it; whoever is looking then is who made it.
    await page.waitForLoadState("networkidle");

    // Another visitor who looks as Tamsin has a Tamsin of their own: nothing of this one's.
    const other = await secondVisitor(browser, baseURL);
    await other.goto("/");
    await seeAs(other, "tamsin");
    await other.goto("/?view=list");
    await expect(other.getByTestId("master-list")).toContainText("Fennimoor Ferries");
    await expect(other.getByTestId("master-list")).not.toContainText(
      "Ask Maud for the pier photos",
    );
    await other.context().close();

    // Back as the owner: the task is there, by Tamsin, and People is the owner's page.
    await seeAs(page, "owner");
    await page.goto("/?view=list");
    const row = page
      .getByTestId("master-list-row")
      .filter({ hasText: "Ask Maud for the pier photos" });
    await expect(row).toContainText("Tamsin");
    await page.goto("/settings/people");
    const people = page.getByTestId("people-panel");
    await expect(people.getByTestId("person-row")).toHaveCount(4);
    // The owner takes Maeve's one project away, and she is left with nothing.
    await people.getByRole("button", { name: /Maeve/ }).click();
    const maeve = people.getByTestId("person-row").filter({ hasText: "Maeve" });
    await maeve.getByRole("button", { name: "Take access away: Marrowby Museum" }).click();
    await maeve.getByRole("button", { name: "Take away", exact: true }).click();
    await expect(maeve).toContainText("No access yet");
    await seeAs(page, "maeve");
    await page.goto("/?view=list");
    await expect(page.getByTestId("master-list-row")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("what the demo does not do", () => {
  test("says so for a voice call, from the page and from the bar", async ({ page }) => {
    await page.goto("/atlas");
    await page.getByRole("button", { name: "Call", exact: true }).click();
    await expect(page.getByText(REFUSED)).toBeVisible();
    await page.goto("/sala");
    await page.getByTestId("quick-call").click();
    await expect(page.getByText(REFUSED)).toBeVisible();
  });

  test("says so for the kill switch", async ({ page }) => {
    await page.goto("/sentinela");
    await page.getByRole("button", { name: "Stop everything" }).click();
    const dialog = page.getByRole("dialog");
    // "Type <WORD> to confirm": the word depends on the language.
    const label = (await dialog.getByText(/^Type .* to confirm$/).textContent()) ?? "";
    await dialog.getByRole("textbox", { name: /to confirm/ }).fill(label.split(" ")[1] ?? "");
    await dialog.getByRole("button", { name: "Stop everything now" }).click();
    await expect(page.getByText(REFUSED).first()).toBeVisible();
  });

  test("says so for a message", async ({ page }) => {
    await page.goto("/correio");
    await page.getByRole("button", { name: "New message" }).click();
    await page.getByRole("textbox", { name: "To", exact: true }).fill("ida@bakery.example.com");
    await page.getByRole("textbox", { name: "Subject" }).fill("Good morning");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText(REFUSED).first()).toBeVisible();
  });

  test("the banner says what this is and links out @phone", async ({ page }) => {
    await page.goto("/");
    const banner = page.getByRole("complementary", { name: "About this demo" });
    await expect(banner).toContainText("Demo: invented data");
    await expect(banner.getByRole("link")).toHaveCount(2);
    const height = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    expect(height).toBeLessThanOrEqual(0);
  });

  test("answers no machine, guest or stranger", async ({ request, baseURL }) => {
    for (const path of [
      "agent/tasks",
      "mcp",
      "webhooks/ingest",
      "cron/archive",
      "share/x",
      "atlas/call/token",
      "%61gent/tasks",
    ]) {
      expect((await request.get(`/api/${path}`)).status(), path).toBe(404);
      expect((await request.post(`/api/${path}`, { data: {} })).status(), path).toBe(404);
    }
    const foreign = await request.get("/api/demo/supabase/rest/v1/tasks?select=id", {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(foreign.status()).toBe(403);
    expect(
      (await request.get(`${baseURL}/api/demo/supabase/rest/v1/tasks?select=id`)).status(),
    ).toBe(401);
  });

  test("keeps the visitor's id away from scripts", async ({ page }) => {
    await page.goto("/sala");
    const cookie = (await page.context().cookies()).find(({ name }) => name === "torrelume-demo");
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });
    expect(await page.evaluate(() => document.cookie)).not.toContain("torrelume-demo=");
  });
});
