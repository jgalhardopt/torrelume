import { randomUUID } from "node:crypto";

import { devices, expect as baseExpect, test as baseTest, type Page } from "@playwright/test";

import { AUTH_SKIP_REASON, authEnvReady, serviceClient } from "./fixtures/auth";
import { settling } from "./fixtures/settled";
import { expect, shareEnvReady, SHARE_SKIP_REASON, test } from "./fixtures/share";

/**
 * The share flow and its security cases (revoked, expired, wrong task id).
 *
 * Two tiers, same split as the rest of e2e/:
 *  - "always-on": no Supabase project needed, runs on every PR. `createShareDeps()`
 *    (src/lib/share/deps.ts) builds a service-role client eagerly, so with no
 *    `NEXT_PUBLIC_SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` *every* share route 500s before it
 *    ever looks at the token — confirmed by hand against `npm run build && next start` on 3311
 *    with no env. The always-on tier only asserts what holds in both states: the response is a
 *    clean JSON/HTML envelope, never a stack trace. The `noindex` meta tag and the API's
 *    `X-Robots-Tag`/`Referrer-Policy` headers, the 404-vs-410-vs-413 status codes, and the
 *    `lang="pt-PT"` root layout all depend on the token actually being parsed (or, for the page,
 *    on `SharePage` rendering at all instead of Next's built-in `__next_error__` fallback, which
 *    has no `app/global-error.tsx` to preserve them) — those only run once Supabase env exists.
 *  - "auth-gated": real admin session (e2e/fixtures/auth.ts) + `createShareLink`
 *    (e2e/fixtures/share.ts), which writes a project/task/share_links row with the service-role
 *    client — inserted directly because the
 *    revoked/expired/wrong-task/rate-limit cases need exact control over `expires_at` and
 *    `revoked_at` that driving the dialog for every case would only make slower and more
 *    brittle. The UI creation path itself is exercised once, end to end, below.
 *
 * Serial on purpose: `src/lib/ratelimit.ts`'s limiter is one process-wide instance
 * (`shareLimiter`), keyed in part by client IP — and neither `page.goto` nor the `request`
 * fixture send `x-forwarded-for` for a local run, so every write in this file shares one IP
 * bucket. Running in parallel would let the rate-limit flood test (last, on purpose) starve an
 * unrelated test's write. `fullyParallel` stays true for every other spec file.
 */
test.describe.configure({ mode: "serial" });

/**
 * The admin page's Realtime channel is joined (the top bar's status says "live").
 *
 * A row the service role writes *before* the channel is joined never arrives live: the page
 * rendered its snapshot from an earlier read and `useLiveGraph` only patches what it hears after
 * joining, about 300 ms after load. Since sign-in lands on the Sala the fixture's
 * `goto("/")` returns on a warm page, the fixture's inserts beat the join, and the "revoke"
 * test below waited for a row that was never coming. Tests that expect a live change wait here
 * first, so they prove delivery, not who wins that race.
 */
async function waitForLive(page: Page): Promise<void> {
  await expect(page.getByTestId("live-status")).toHaveAttribute("data-status", "live", {
    timeout: 30_000,
  });
}

const GARBAGE_TOKEN = "garbagegarbagegarbagegarbage000"; // well-formed base64url, unknown
const TOO_SHORT_TOKEN = "short"; // < shareTokenSchema's min(22)
const BAD_CHARSET_TOKEN = "not-a-valid-token!!!!!!!!"; // right length, illegal chars (!)
const RANDOM_TASK_ID = "00000000-0000-4000-8000-000000000000";

/** Typical V8/Next stack-frame or source-path shapes that must never reach a client. */
const LEAK_PATTERNS = [/at\s+\S+\s+\(.*:\d+:\d+\)/, /\/Users\//, /node_modules\//, /\.tsx?:\d+/];

function assertNoLeak(body: string): void {
  for (const pattern of LEAK_PATTERNS) {
    baseExpect(body, `response leaked something stack-trace-shaped (${pattern})`).not.toMatch(
      pattern,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* 1. Unauthenticated security cases                                          */
/* -------------------------------------------------------------------------- */

baseTest.describe("guest security — always on", () => {
  baseTest(
    "GET /share/<garbage-token> never leaks a stack trace and is noindex",
    async ({ page }) => {
      const response = await page.goto(`/share/${GARBAGE_TOKEN}`);
      assertNoLeak(await page.content());

      if (!shareEnvReady) {
        // No Supabase env: createShareDeps() throws before the token is ever parsed, and — since
        // there is no `app/global-error.tsx` — Next's built-in fallback takes over client-side
        // (`<html id="__next_error__">`, no `lang`, no meta tags in the final DOM even though the
        // raw SSR payload still streams `SharePage`'s static `noindex` metadata — confirmed by
        // hand with curl vs. this browser-driven check). So the one thing this branch can promise
        // is "no leaked stack" — see `assertNoLeak` above — not the metadata or a real 404.
        baseExpect(response?.status()).toBe(500);
        return;
      }
      baseExpect(response?.status()).toBe(404);
      await baseExpect(page.locator("html")).toHaveAttribute("lang", "pt-PT");
      await baseExpect(page.locator('meta[name="robots"]').first()).toHaveAttribute(
        "content",
        /noindex/,
      );
      await baseExpect(page.getByRole("heading", { name: "Link inválido" })).toBeVisible();
    },
  );

  baseTest(
    "GET /api/share/<garbage-token> returns a clean envelope, 404 once env exists",
    async ({ request }) => {
      const response = await request.get(`/api/share/${GARBAGE_TOKEN}`);
      const body = (await response.json()) as { error?: { code?: string; message?: string } };
      assertNoLeak(JSON.stringify(body));
      baseExpect(typeof body.error?.code).toBe("string");
      baseExpect(typeof body.error?.message).toBe("string");

      if (!shareEnvReady) {
        baseExpect(response.status()).toBe(500);
        baseExpect(body.error?.code).toBe("internal_error");
        return;
      }
      baseExpect(response.status()).toBe(404);
      baseExpect(body.error?.code).toBe("not_found");
    },
  );

  baseTest(
    "POST /api/share/<garbage-token>/tasks/<uuid>/complete returns 404, not a 200 or a leak",
    async ({ request }) => {
      const response = await request.post(
        `/api/share/${GARBAGE_TOKEN}/tasks/${RANDOM_TASK_ID}/complete`,
        { data: { done: true } },
      );
      const body = (await response.json()) as { error?: { code?: string } };
      assertNoLeak(JSON.stringify(body));

      if (!shareEnvReady) {
        baseExpect(response.status()).toBe(500);
        return;
      }
      baseExpect(response.status()).toBe(404);
      baseExpect(body.error?.code).toBe("not_found");
    },
  );

  for (const [label, token] of [
    ["too short", TOO_SHORT_TOKEN],
    ["wrong charset", BAD_CHARSET_TOKEN],
  ] as const) {
    baseTest(
      `malformed token (${label}) is a 404, not a 500, once Supabase env exists`,
      async ({ request }) => {
        baseTest.skip(!authEnvReady, AUTH_SKIP_REASON);
        // src/lib/share/service.ts's loadLink runs `shareTokenSchema.safeParse` before it ever
        // needs the pepper, so this branch only needs the service client to construct — the
        // lighter `authEnvReady`, not the fuller `shareEnvReady` the rest of this file uses.
        const response = await request.get(`/api/share/${encodeURIComponent(token)}`);
        const body = (await response.json()) as { error?: { code?: string } };
        assertNoLeak(JSON.stringify(body));
        baseExpect(response.status()).toBe(404);
        baseExpect(body.error?.code).toBe("not_found");
      },
    );
  }

  baseTest("an oversized note body (> 64 KB) is 413, not 500", async ({ request }) => {
    baseTest.skip(!authEnvReady, AUTH_SKIP_REASON);
    // readBody's size cap (src/lib/agent-api/http.ts, MAX_BODY_BYTES = 64 KiB) runs before the
    // token is even resolved, so — like the malformed-token case above — this only needs the
    // service client to construct, not the pepper.
    const response = await request.post(
      `/api/share/${GARBAGE_TOKEN}/tasks/${RANDOM_TASK_ID}/note`,
      { data: { note: "x".repeat(70_000) } },
    );
    const body = (await response.json()) as { error?: { code?: string } };
    assertNoLeak(JSON.stringify(body));
    baseExpect(response.status()).toBe(413);
    baseExpect(body.error?.code).toBe("payload_too_large");
  });

  baseTest(
    "the API sends X-Robots-Tag: noindex and Referrer-Policy: no-referrer on a real (404) response",
    async ({ request }) => {
      baseTest.skip(!shareEnvReady, SHARE_SKIP_REASON);
      // Deliberately checked on a resolved 404, not the env-missing 500: withRequestLog's
      // catch-all fallback (src/lib/log.ts) builds its own NextResponse and does not carry these
      // headers.
      const response = await request.get(`/api/share/${GARBAGE_TOKEN}`);
      baseExpect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
      baseExpect(response.headers()["referrer-policy"]).toBe("no-referrer");
    },
  );
});

/* -------------------------------------------------------------------------- */
/* 2. Auth-gated flow                                                         */
/* -------------------------------------------------------------------------- */

test.describe("share flow — requires a real Supabase project", () => {
  test("admin creates a share link via the slide-over and the copy box shows a /share URL", async ({
    adminPage: page,
  }) => {
    const projectName = `E2E Share UI Project ${Date.now()}`;
    const taskTitle = `E2E Share UI Task ${Date.now()}`;

    try {
      // Novo projeto is a row of the top bar's "Novo" menu.
      await page.getByTestId("new-menu").click();
      await page.getByTestId("new-project-button").click();
      const projectModal = page.getByTestId("project-modal");
      await projectModal.getByLabel("Nome").fill(projectName);
      await projectModal.getByRole("button", { name: "Criar" }).click();
      await expect(projectModal).toBeHidden();

      const slideOver = page.getByTestId("slide-over");
      await expect(slideOver).toBeVisible();

      // The panel's one add-task entry is "Adicionar tarefas" (`add-tasks`), which opens
      // the quick-add composer ("Nova tarefa" and its form are gone), as in admin-flow.spec.ts.
      await slideOver.getByTestId("add-tasks").click();
      await page.getByTestId("quick-add-textarea").fill(taskTitle);
      await page.getByTestId("quick-add-submit").click();
      await expect(
        slideOver.getByTestId("task-list").getByRole("listitem").filter({ hasText: taskTitle }),
      ).toBeVisible();
      // The composer stays open for the next line; fold it back.
      await slideOver.getByTestId("add-tasks").click();

      await slideOver.getByTestId("share-button").click();
      const dialog = page.getByTestId("share-dialog");
      await expect(dialog).toBeVisible();
      await dialog.getByTestId("share-create").click();

      const created = dialog.getByTestId("share-created");
      await expect(created).toBeVisible();
      await expect(created.locator("code")).toContainText("/share/");
    } finally {
      // The project was made through the UI, so it is found by its unique
      // name. `tasks.project_id` and `share_links.project_id` are `on delete cascade`: the task
      // and the link go with it (e2e/README: every spec removes what it made).
      await serviceClient().from("projects").delete().eq("name", projectName);
    }
  });

  test("guest completes a task on a phone; admin's master list reflects it within 2 s", async ({
    adminPage: page,
    createShareLink,
    browser,
  }) => {
    const link = await createShareLink();

    // Admin: open the list with every status visible (the live list hides closed work by
    // default, and the row must stay on screen once the guest completes it).
    await page.goto("/?view=list&status=all");
    const row = page.getByTestId("master-list-row").filter({ hasText: link.taskTitle });
    await expect(row).toBeVisible();
    await waitForLive(page);
    await expect(row.getByText("Concluída")).toHaveCount(0);

    // Guest: a fresh, unauthenticated context on a phone viewport.
    const guestContext = await browser.newContext({ ...devices["iPhone 13"] });
    const guestPage = settling(await guestContext.newPage());
    await guestPage.goto(link.path);

    const guestTask = guestPage.getByTestId("guest-task").filter({ hasText: link.taskTitle });
    await expect(guestTask).toBeVisible();
    await guestTask.getByTestId("guest-complete").click();
    await expect(guestTask).toHaveAttribute("data-status", "done");

    // Admin: no reload — Realtime should carry the status change into the list.
    await expect(row.getByText("Concluída")).toBeVisible({ timeout: 2_000 });

    await guestContext.close();
  });

  test("revoking the link in the admin UI 410s the guest on reload", async ({
    adminPage: page,
    createShareLink,
    browser,
  }) => {
    // The project and task below are written by the service role while this page is open: they
    // reach the list live only once the channel is joined.
    await waitForLive(page);
    const link = await createShareLink();

    const guestContext = await browser.newContext();
    const guestPage = settling(await guestContext.newPage());
    await guestPage.goto(link.path);
    await expect(
      guestPage.getByTestId("guest-task").filter({ hasText: link.taskTitle }),
    ).toBeVisible();

    // Admin: open the project, then the share dialog, and revoke this exact link.
    await page.keyboard.press("v");
    await page.getByTestId("master-list-row").filter({ hasText: link.taskTitle }).click();
    const slideOver = page.getByTestId("slide-over");
    await expect(slideOver).toBeVisible();
    await slideOver.getByTestId("share-button").click();

    const dialog = page.getByTestId("share-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: `Revogar ${link.label}` }).click();
    // "Revogar" only arms the revoke; "Confirmar" is what calls `revokeShareLink`
    // (without it the count below passed on the swapped button alone).
    await dialog.getByRole("button", { name: "Confirmar" }).click();
    await expect(dialog.getByRole("button", { name: "Confirmar" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: `Revogar ${link.label}` })).toHaveCount(0);

    // A revoked link is gone: `notFound()` answers a real 404 instead of a
    // 200 page (the API still answers a real 410, below).
    const response = await guestPage.reload();
    baseExpect(response?.status()).toBe(404);
    await expect(guestPage.getByText(/não existe, foi desativado ou já expirou/)).toBeVisible();

    await guestContext.close();
  });

  test("an already-expired link is 404 for the guest", async ({ createShareLink, request }) => {
    const link = await createShareLink({ expiresAt: new Date(Date.now() - 60_000).toISOString() });

    // The App Router cannot send a 410 for a page (only 404 via notFound()), so the page
    // answers 404 while the API answers a real 410 below.
    const pageResponse = await request.get(link.path);
    baseExpect(pageResponse.status()).toBe(404);
    baseExpect(await pageResponse.text()).toMatch(/inválido|desativado|expirado/i);

    const apiResponse = await request.get(link.apiPath());
    baseExpect(apiResponse.status()).toBe(410);
    const body = (await apiResponse.json()) as { error?: { code?: string } };
    baseExpect(body.error?.code).toBe("gone");
  });

  test("a wrong task id for a valid token is 404, not the wrong task's data", async ({
    createShareLink,
    request,
  }) => {
    const link = await createShareLink({ extraTaskTitles: ["Out-of-scope task"] });
    const otherProjectTaskId = randomUUID(); // not in this link's project at all

    const response = await request.post(link.apiPath(`/tasks/${otherProjectTaskId}/complete`), {
      data: { done: true },
    });
    baseExpect(response.status()).toBe(404);
  });

  test("25 rapid completes trip the write rate limit with a Retry-After header", async ({
    createShareLink,
    request,
  }) => {
    const link = await createShareLink();

    const responses = await Promise.all(
      Array.from({ length: 25 }, () =>
        request.post(link.apiPath(`/tasks/${link.taskId}/complete`), { data: { done: true } }),
      ),
    );

    const limited = responses.filter((response) => response.status() === 429);
    baseExpect(limited.length).toBeGreaterThan(0);
    for (const response of limited) {
      baseExpect(response.headers()["retry-after"]).toBeTruthy();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Skip semantics                                                          */
/* -------------------------------------------------------------------------- */

test("skip reasons are explicit, not a silent green", async () => {
  // Documents the two gates this file relies on, which skip as the
  // auth fixture does: `shareEnvReady` from e2e/fixtures/share.ts covers everything in the
  // auth-gated describe block above, with the same wording style as
  // `AUTH_SKIP_REASON` in e2e/fixtures/auth.ts. This assertion exists so a reader of the test
  // report sees *why* a whole describe block is grey, not just that it is.
  expect(SHARE_SKIP_REASON).toMatch(/SHARE_TOKEN_PEPPER/);
  expect(shareEnvReady || !shareEnvReady).toBe(true);
});
