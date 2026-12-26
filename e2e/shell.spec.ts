import { expect, test } from "./fixtures/auth";

/**
 * `src/proxy.ts` guards every non-public path behind a session, so an anonymous visitor to `/` no
 * longer sees the shell — it redirects to `/login` (see e2e/smoke.spec.ts). This spec asserts the
 * shell in the state it actually renders today: signed in as the admin. Skipped without a Supabase
 * project, same as the rest of e2e/admin-flow.spec.ts (see e2e/fixtures/auth.ts).
 */
test("the shell renders the app wordmark and the canvas for a signed-in admin", async ({
  adminPage: page,
}) => {
  // The bar's name is an sr-only span (the mark alone is drawn), and
  // Playwright counts its 1 px box as visible, so asserting the text proved nothing. The link
  // carries the name; what a sighted admin sees is its mark (or the install's logo), with a real size.
  const home = page.getByRole("banner").getByRole("link", { name: "Torrelume" });
  await expect(home).toHaveAttribute("href", "/");
  const logo = home.locator("svg, img");
  await expect(logo).toBeVisible();
  const box = await logo.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(16);
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(24);
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.getByTestId("torrelume-canvas")).toBeVisible();
});

/**
 * One top bar on every signed-in page. The home bar used to reach Aprovações,
 * Analítica, Sentinela and Manual only through ⌘K, and the secondary pages reached Lista and
 * Canvas only through the logo; neither marked the current page.
 */
test("the same nav on the home page and a secondary page, with the current page marked", async ({
  adminPage: page,
}) => {
  const nav = page.getByRole("banner").getByRole("navigation", { name: "Navegação principal" });
  await expect(nav.getByRole("link", { name: "Canvas" })).toHaveAttribute("aria-current", "page");

  await nav.getByRole("link", { name: /^Aprovações/ }).click();
  await expect(page).toHaveURL(/\/approvals$/);
  await expect(nav.getByTestId("nav-approvals")).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Lista" })).toHaveAttribute("href", "/?view=list");

  // A "Mais" entry is either an icon in the bar (when it fits) or a row of the
  // menu, never both: Sentinela and Manual are reachable from one of the two at any width.
  await nav.getByRole("button", { name: "Mais" }).click();
  const more = page.getByRole("group", { name: "Mais" });
  await expect(more.getByRole("button", { name: "Ajuda" })).toBeVisible();
  for (const name of ["Sentinela", "Manual"]) {
    const inBar = nav.getByRole("link", { name, exact: true });
    const inMenu = more.getByRole("link", { name, exact: true });
    await expect(inBar.or(inMenu)).toHaveCount(1);
    await expect(inBar.or(inMenu)).toBeVisible();
  }
});

/**
 * ADR-0020 decision 8 — the Sala de controlo is the start page: the fixture's sign-in
 * already lands there (e2e/fixtures/auth.ts). From the home page it is one click away, marked as
 * the current page, with its four blocks; Conversa and Equipas are not drawn until their tables
 * exist.
 */
test("the Sala de controlo is one click from the home page, with its five blocks", async ({
  adminPage: page,
}) => {
  const nav = page.getByRole("banner").getByRole("navigation", { name: "Navegação principal" });
  await nav.getByTestId("nav-sala").click();
  await expect(page).toHaveURL(/\/sala$/);
  await expect(nav.getByTestId("nav-sala")).toHaveAttribute("aria-current", "page");

  await expect(page.getByRole("heading", { level: 1, name: "Sala de controlo" })).toBeVisible();
  // "Hoje" first: today's agenda (or its empty/error state) and the mail row.
  for (const block of ["Hoje", "Esperam por mim", "Para mim", "Projetos", "Atividade"]) {
    await expect(page.getByRole("heading", { level: 2, name: block })).toBeVisible();
  }
  await expect(page.getByTestId("sala-today-mail")).toHaveAttribute("href", "/correio");
  await expect(page.getByRole("heading", { name: /Conversa|Equipas/ })).toHaveCount(0);
});
