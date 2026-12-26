import { devices, type Page } from "@playwright/test";

import { expect, test } from "./fixtures/auth";

/**
 * `/atlas` end to end, with every `/api/atlas/*` call answered in the browser: no
 * Hermes; nothing leaves the test machine but the admin sign-in (the same real
 * Supabase session as the rest of the authenticated e2e; skipped without it, see
 * e2e/fixtures/auth.ts).
 *
 * Two kinds of mock:
 *  - `page.route` for the JSON routes (sessions, stop, approval) and for a chat turn that runs
 *    from start to finish. `route.fulfill` hands the browser the whole body at once and then
 *    closes it, which is a complete, valid stream (session → run → deltas → done).
 *  - A turn that has to stay open (Stop mid-turn, an approval card waiting for a click) cannot be
 *    fulfilled: the body would end, and the UI rightly calls a stream without `done` broken. For
 *    those, an init script wraps `window.fetch` for `POST /api/atlas/chat` only and returns a
 *    `ReadableStream` the test feeds frame by frame (`window.__atlasPush`); it honours the abort
 *    signal the way a real fetch does.
 */

type Frame = Record<string, unknown> & { type: string };

const sse = (frames: readonly Frame[]): string =>
  frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join("");

const SESSION = {
  id: "api_1796686385_e2e",
  title: "Plano da semana",
  created_at: "2026-12-07T22:00:00.000Z",
  updated_at: "2026-12-07T22:05:00.000Z",
  message_count: 2,
};

interface Mocks {
  readonly stops: string[];
  readonly approvals: unknown[];
  readonly chats: unknown[];
}

async function mockAtlasApi(page: Page, chatFrames: readonly Frame[] | null): Promise<Mocks> {
  const mocks: Mocks = { stops: [], approvals: [], chats: [] };

  await page.route(
    (url) => url.pathname === "/api/atlas/sessions",
    (route) => route.fulfill({ json: { sessions: [SESSION], has_more: false, next_offset: null } }),
  );
  await page.route(
    (url) => /^\/api\/atlas\/sessions\/[^/]+\/messages$/.test(url.pathname),
    (route) =>
      route.fulfill({
        json: {
          messages: [
            { id: "1", role: "user", content: "O que tenho esta semana?", created_at: null },
            { id: "2", role: "assistant", content: "Três entregas.", created_at: null },
          ],
          has_more: false,
          next_offset: null,
        },
      }),
  );
  await page.route(
    (url) => /^\/api\/atlas\/runs\/[^/]+\/stop$/.test(url.pathname),
    (route) => {
      mocks.stops.push(new URL(route.request().url()).pathname);
      return route.fulfill({ json: { ok: true } });
    },
  );
  await page.route(
    (url) => /^\/api\/atlas\/runs\/[^/]+\/approval$/.test(url.pathname),
    (route) => {
      mocks.approvals.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    },
  );
  if (chatFrames !== null) {
    await page.route(
      (url) => url.pathname === "/api/atlas/chat",
      (route) => {
        mocks.chats.push(route.request().postDataJSON());
        return route.fulfill({
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
          },
          body: sse(chatFrames),
        });
      },
    );
  }
  return mocks;
}

/** Holds `POST /api/atlas/chat` open in the page; the test pushes frames with `push`. */
async function holdChatOpen(page: Page) {
  await page.addInitScript(() => {
    const realFetch = window.fetch.bind(window);
    const w = window as unknown as {
      __atlasPush?: (text: string) => void;
      __atlasChatBodies?: unknown[];
      __atlasAborted?: boolean;
    };
    w.__atlasChatBodies = [];
    w.__atlasAborted = false;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), location.href);
      if (url.pathname !== "/api/atlas/chat" || (init?.method ?? "GET") !== "POST") {
        return realFetch(input, init);
      }
      w.__atlasChatBodies?.push(JSON.parse(String(init?.body ?? "{}")));
      const encoder = new TextEncoder();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(ctrl) {
          controller = ctrl;
        },
      });
      w.__atlasPush = (text) => controller.enqueue(encoder.encode(text));
      init?.signal?.addEventListener("abort", () => {
        w.__atlasAborted = true;
        try {
          controller.error(new DOMException("The user aborted a request.", "AbortError"));
        } catch {
          // already closed
        }
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    };
  });

  return {
    push: (...frames: Frame[]) =>
      page.evaluate((text) => {
        (window as unknown as { __atlasPush: (t: string) => void }).__atlasPush(text);
      }, sse(frames)),
    aborted: () =>
      page.evaluate(() => (window as unknown as { __atlasAborted: boolean }).__atlasAborted),
    bodies: () =>
      page.evaluate(
        () => (window as unknown as { __atlasChatBodies: unknown[] }).__atlasChatBodies,
      ),
  };
}

async function send(page: Page, text: string): Promise<void> {
  const field = page.getByTestId("atlas-composer");
  await expect(field).toBeEnabled();
  await field.fill(text);
  await field.press("Enter");
}

const reply = (page: Page) =>
  page.locator('[data-testid="atlas-message"][data-role="assistant"]').last();

const noSidewaysScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

/* ---------------------------------------------------------------------------------------------- */

function suite(viewport: "desktop" | "phone") {
  test(`${viewport}: send, the reply streams in, the conversation is listed`, async ({
    adminPage: page,
  }) => {
    const mocks = await mockAtlasApi(page, [
      { type: "session", id: "api_1796686385_new", title: "7 dez 2026, 23:50", created: true },
      { type: "run", run_id: "run_e2e_1" },
      { type: "tool", name: "web_search", status: "started", id: "t1" },
      { type: "tool", name: "web_search", status: "completed", id: "t1" },
      { type: "delta", text: "Bom dia, ", message_id: "m1" },
      { type: "delta", text: "**Alex**.", message_id: "m1" },
      { type: "done", status: "completed" },
    ]);
    await page.goto("/atlas");
    await expect(page.getByTestId("atlas-status")).toHaveAttribute("data-state", "ok");
    await expect(page.getByTestId("atlas-empty")).toBeVisible();

    await send(page, "Olá Atlas");

    await expect(reply(page)).toContainText("Bom dia, Alex.");
    await expect(reply(page).locator("strong")).toHaveText("Alex");
    await expect(reply(page).getByTestId("atlas-tool")).toHaveAttribute("data-status", "completed");
    await expect(page.getByTestId("atlas-send")).toBeVisible();
    await expect(page.getByTestId("atlas-status")).toHaveAttribute("data-state", "ok");
    expect(mocks.chats).toEqual([{ message: "Olá Atlas" }]);
    await expect(page.getByTestId("atlas-chat").getByRole("heading", { level: 1 })).toHaveText(
      "7 dez 2026, 23:50",
    );

    if (viewport === "phone") {
      // The list is a drawer on a phone.
      await page.getByRole("button", { name: "Conversas", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Conversas com o Atlas" });
      await expect(drawer.getByText("7 dez 2026, 23:50")).toBeVisible();
      await expect(drawer.getByText("Plano da semana")).toBeVisible();
      await drawer.getByRole("button", { name: "Fechar", exact: true }).click();
      await expect(drawer).toBeHidden();
    } else {
      const list = page.getByRole("complementary", { name: "Conversas com o Atlas" });
      await expect(list.getByText("7 dez 2026, 23:50")).toBeVisible();
    }
    await noSidewaysScroll(page);
  });

  test(`${viewport}: Stop ends a running turn and stops the run`, async ({ adminPage: page }) => {
    const mocks = await mockAtlasApi(page, null);
    const chat = await holdChatOpen(page);
    await page.goto("/atlas");
    await send(page, "Faz uma coisa longa");

    await expect(page.getByTestId("atlas-stop")).toBeVisible();
    await chat.push(
      { type: "session", id: "api_1796686385_new", title: "x", created: true },
      { type: "run", run_id: "run_e2e_2" },
      { type: "delta", text: "A começar" },
    );
    await expect(reply(page)).toContainText("A começar");
    await expect(page.getByTestId("atlas-status")).toHaveAttribute("data-state", "working");

    await page.getByTestId("atlas-stop").click();

    await expect(reply(page)).toContainText("Parado.");
    await expect(page.getByTestId("atlas-send")).toBeVisible();
    expect(await chat.aborted()).toBe(true);
    await expect.poll(() => mocks.stops).toEqual(["/api/atlas/runs/run_e2e_2/stop"]);
  });

  test(`${viewport}: the approval card posts the choice and the turn goes on`, async ({
    adminPage: page,
  }) => {
    const mocks = await mockAtlasApi(page, null);
    const chat = await holdChatOpen(page);
    await page.goto("/atlas");
    await send(page, "Limpa a cache");

    await chat.push(
      { type: "session", id: "api_1796686385_new", title: "x", created: true },
      { type: "run", run_id: "run_e2e_3" },
      {
        type: "approval",
        run_id: "run_e2e_3",
        request_id: "req_e2e",
        command: "rm -rf /tmp/cache",
        description: "Apagar a cache antiga",
        choices: ["once", "deny"],
      },
    );
    const card = page.getByTestId("atlas-approval");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("atlas-approval-command")).toHaveText("rm -rf /tmp/cache");
    await expect(page.getByTestId("atlas-status")).toHaveAttribute("data-state", "waiting");

    await card.getByRole("button", { name: "Permitir uma vez" }).click();
    await expect(card).toBeHidden();
    expect(mocks.approvals).toEqual([{ choice: "once", request_id: "req_e2e" }]);

    await chat.push({ type: "delta", text: "Cache limpa." }, { type: "done", status: "completed" });
    await expect(reply(page)).toContainText("Cache limpa.");
    await expect(page.getByTestId("atlas-send")).toBeVisible();
    await noSidewaysScroll(page);
  });
}

test.describe("atlas on a desktop", () => {
  suite("desktop");

  test("desktop: a past conversation opens with its history", async ({ adminPage: page }) => {
    await mockAtlasApi(page, null);
    await page.goto("/atlas");
    await page.getByRole("button", { name: /^Plano da semana/ }).click();
    await expect(page.getByTestId("atlas-chat").getByRole("heading", { level: 1 })).toHaveText(
      "Plano da semana",
    );
    await expect(page.getByText("Três entregas.")).toBeVisible();
  });
});

test.describe("atlas on a phone", () => {
  test.use({
    viewport: { width: 430, height: 932 },
    hasTouch: true,
    isMobile: true,
    userAgent: devices["iPhone 14 Pro Max"].userAgent,
  });

  suite("phone");

  test("phone: Atlas is reachable from Mais", async ({ adminPage: page }) => {
    await mockAtlasApi(page, null);
    const tabs = page.getByTestId("tab-bar");
    await tabs.getByRole("button", { name: "Mais" }).click();
    await page.getByRole("group", { name: "Mais" }).getByRole("link", { name: "Atlas" }).click();
    await expect(page).toHaveURL(/\/atlas$/);
    await expect(page.getByTestId("atlas-composer")).toBeVisible();
    // The composer sits above the tab bar, not under it.
    const composer = await page.getByTestId("atlas-composer").boundingBox();
    const bar = await tabs.boundingBox();
    expect((composer?.y ?? 0) + (composer?.height ?? 0)).toBeLessThanOrEqual((bar?.y ?? 0) + 1);
  });
});
