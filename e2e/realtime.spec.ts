import { expect, serviceClient, test } from "./fixtures/auth";

/**
 * Ingest webhook → task appears on the canvas/list in ≤ 2 s via Realtime
 * (docs/00 §7 quality bar). No page reload: the master list must pick up the Supabase
 * Realtime change on its own.
 *
 * Requires a real Supabase project (e2e/fixtures/auth.ts) *and* a provisioned `api_keys` row
 * with the `ingest` scope, whose raw token is passed as `TORRELUME_INGEST_KEY`. Skipped otherwise.
 */

const INGEST_KEY = process.env.TORRELUME_INGEST_KEY;

test("ingest webhook: a task posted via the API appears in the master list within 2 s", async ({
  adminPage: page,
  request,
}) => {
  test.skip(
    !INGEST_KEY,
    "requires TORRELUME_INGEST_KEY — an ingest-scoped api_keys token for the target Supabase project",
  );

  const title = `E2E Realtime Task ${Date.now()}`;

  // The admin is already on `/` (the auth fixture lands there); switch to the list, which is
  // the cheapest surface to assert a Realtime insert on.
  // Connected first: before that the page is not listening, neither to the key nor to Realtime.
  await expect(page.getByTestId("live-status")).toHaveAttribute("data-status", "live");
  await page.keyboard.press("v");
  await expect(page.getByTestId("master-list")).toBeVisible();

  try {
    const response = await request.post("/api/webhooks/ingest", {
      headers: { authorization: `Bearer ${INGEST_KEY}` },
      data: {
        type: "task.create",
        task: {
          title,
          // No `project` — lands in the inbox, so the test does not depend on a fixture project
          // existing in whichever Supabase project this runs against.
        },
      },
    });
    expect(response.status(), await response.text()).toBe(201);

    // No reload, no manual refetch — this is the Realtime channel doing its job.
    await expect(page.getByTestId("master-list-row").filter({ hasText: title })).toBeVisible({
      timeout: 2_000,
    });
  } finally {
    // It runs against a real database: the task it made goes again (e2e/README).
    await serviceClient().from("tasks").delete().eq("title", title);
  }
});
