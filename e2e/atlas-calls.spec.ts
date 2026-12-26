import { expect, test } from "./fixtures/auth";

/**
 * "Chamadas" and the Sentinela "Voz" panel (ADR-0029 D5, D6) with the real admin
 * session (skipped without it, see fixtures/auth.ts). Read-only on purpose: these suites run
 * against a real database, the admin cannot insert a call (only the server writes them), and a
 * delete is never exercised here. So the list shows real calls or the empty state, never seeded
 * ones; the delete dialog and its refusal are covered by the component and action tests.
 */

test("Chamadas renders the list or its empty state", async ({ adminPage: page }) => {
  await page.goto("/atlas/chamadas");
  await expect(page.getByRole("heading", { level: 1, name: "Chamadas" })).toBeVisible();
  await expect(
    page.getByTestId("calls-list").or(page.getByText("Ainda não há chamadas.")),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Voltar ao Atlas" })).toHaveAttribute(
    "href",
    "/atlas",
  );
});

test("Sentinela shows the Voz panel with the limits", async ({ adminPage: page }) => {
  await page.goto("/sentinela");
  const panel = page.getByTestId("voice-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Voz" })).toBeVisible();
  await expect(panel.getByTestId("voice-call-limit")).toContainText("min");
  await expect(panel.getByRole("link", { name: "Ver as chamadas" })).toHaveAttribute(
    "href",
    "/atlas/chamadas",
  );
});
