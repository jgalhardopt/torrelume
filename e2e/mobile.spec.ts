import { devices, type Page } from "@playwright/test";
import { expect, serviceClient, test } from "./fixtures/auth";

/**
 * Phone layout (iPhone, 430 × 932). The canvas fitted to the whole graph is
 * a few unreadable specks at this size, and the desktop's list and project panel do not fit beside
 * it. So on a phone the app opens on the list, the canvas is one tap
 * away (and readable), the project panel splits into Resumo / Trabalho, and nothing makes the page
 * scroll sideways.
 *
 * Needs a real Supabase project like the rest of the authenticated e2e (see e2e/fixtures/auth.ts);
 * skipped without one.
 */
test.use({
  viewport: { width: 430, height: 932 },
  hasTouch: true,
  isMobile: true,
  userAgent: devices["iPhone 14 Pro Max"].userAgent,
});

const noSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

/**
 * The phone's navigation is a tab bar at the foot of the screen. Four tabs: Sala, Aprovações,
 * Triagem, Mais; Lista and the canvas (view-only on a phone) are rows of "Mais", and the top bar
 * carries the comms icons (Atlas, Correio, Agenda) and "Ligar ao Atlas".
 */
test("phone: opens on the list, Mais reaches the canvas and back, no sideways scroll", async ({
  adminPage: page,
}) => {
  const tabs = page.getByTestId("tab-bar");

  await expect(page.getByRole("main", { name: "Lista mestra" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Lista" })).toHaveCount(0);
  await expect(tabs.getByTestId("tab-more")).toHaveAttribute("data-current", "true");
  await noSidewaysScroll(page);

  // Touch-sized: every tab is at least 44 px tall, and the bar sits under the page, not over it.
  const box = await tabs.getByRole("link", { name: "Sala" }).boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  const main = await page.getByRole("main", { name: "Lista mestra" }).boundingBox();
  const bar = await tabs.boundingBox();
  expect((main?.y ?? 0) + (main?.height ?? 0)).toBeLessThanOrEqual((bar?.y ?? 0) + 1);

  await tabs.getByRole("button", { name: "Mais" }).click();
  await page.getByRole("group", { name: "Mais" }).getByRole("link", { name: "Canvas" }).click();
  await expect(page).toHaveURL(/view=canvas/);
  await expect(page.getByRole("main", { name: "Canvas" })).toBeVisible();
  await noSidewaysScroll(page);

  await tabs.getByRole("button", { name: "Mais" }).click();
  await page.getByRole("group", { name: "Mais" }).getByRole("link", { name: "Lista" }).click();
  await expect(page.getByRole("main", { name: "Lista mestra" })).toBeVisible();
});

test("phone: the top bar carries the comms icons and Ligar, all on screen", async ({
  adminPage: page,
}) => {
  await page.goto("/sala");
  const bar = page.locator("header.torrelume-topbar");
  for (const id of ["quick-atlas", "quick-correio", "quick-calendario", "quick-call"]) {
    await expect(bar.getByTestId(id)).toBeVisible();
  }
  // Nothing clipped: Novo, the last control, ends inside the screen.
  const novo = await bar.getByTestId("new-menu").boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  expect((novo?.x ?? 0) + (novo?.width ?? 0)).toBeLessThanOrEqual(width);
  await noSidewaysScroll(page);

  await bar.getByTestId("quick-correio").click();
  await expect(page).toHaveURL(/\/correio$/);
  await expect(bar.getByTestId("quick-correio")).toHaveAttribute("aria-current", "page");
});

test("phone: the secondary pages have the same tab bar, with Mais marked", async ({
  adminPage: page,
}) => {
  await page.goto("/activity");
  const tabs = page.getByTestId("tab-bar");
  await expect(tabs).toBeVisible();
  await expect(tabs.getByTestId("tab-more")).toHaveAttribute("data-current", "true");
  await noSidewaysScroll(page);

  await tabs.getByRole("link", { name: /^Aprovações/ }).click();
  await expect(page).toHaveURL(/\/approvals$/);
  await expect(tabs.getByTestId("tab-approvals")).toHaveAttribute("aria-current", "page");
});

test("phone: the project panel switches between Resumo and Trabalho", async ({
  adminPage: page,
}) => {
  let projectId: string | null = null;
  try {
    // Novo projeto is a row of the top bar's "Novo" menu.
    await page.getByTestId("new-menu").click();
    await page.getByTestId("new-project-button").click();
    const projectModal = page.getByTestId("project-modal");
    await projectModal.getByLabel("Nome").fill(`E2E mobile ${Date.now()}`);
    await projectModal.getByRole("button", { name: "Criar" }).click();
    await expect(projectModal).toBeHidden();

    const panel = page.getByTestId("slide-over");
    await expect(panel).toBeVisible();
    await page.waitForURL(/[?&]project=/);
    projectId = new URL(page.url()).searchParams.get("project");

    await panel.getByRole("button", { name: "Trabalho" }).click();
    await expect(panel.getByTestId("slide-over-right")).toBeVisible();
    await expect(panel.getByTestId("slide-over-left")).toBeHidden();
    await panel.getByRole("button", { name: "Resumo" }).click();
    await expect(panel.getByTestId("slide-over-left")).toBeVisible();
    await noSidewaysScroll(page);
  } finally {
    if (projectId !== null) await serviceClient().from("projects").delete().eq("id", projectId);
  }
});
