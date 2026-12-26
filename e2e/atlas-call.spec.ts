import { test as base, type Page } from "@playwright/test";

import { expect, test } from "./fixtures/auth";

/**
 * "Ligar ao Atlas" (ADR-0029) in a real Chromium with its fake microphone.
 *
 * 1. **Worklets under the real CSP** (no sign-in): on `/login`, which carries the app's own
 *    `Content-Security-Policy` and `Permissions-Policy` headers, a real click starts an
 *    AudioContext, loads both AudioWorklet modules from `/audio/` (`script-src 'self'`), opens the
 *    fake mic (`microphone=(self)`) and receives 16 kHz chunks; `connect-src` names the Gemini host,
 *    and a Playwright-answered socket to it completes the setup. No `securitypolicyviolation` may
 *    fire, and the context must run despite `autoplay=()` (the click is the user gesture).
 * 2. **The whole call view** (admin session, skipped without it, see fixtures/auth.ts): `/atlas`
 *    → "Ligar" with every `/api/atlas/call/*` route answered in the browser and the Gemini socket
 *    replaced in the page by an init script, so nothing leaves the test machine.
 */

const MEDIA_ARGS = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"];

base.use({ launchOptions: { args: MEDIA_ARGS }, permissions: ["microphone"] });
test.use({ launchOptions: { args: MEDIA_ARGS }, permissions: ["microphone"] });

async function recordCspViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      w.__csp.push(`${event.effectiveDirective} ${event.blockedURI}`);
    });
  });
}

const cspViolations = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

base("the call worklets load under the app's CSP and capture the fake mic", async ({ page }) => {
  await recordCspViolations(page);
  // Installed before the page loads (Playwright injects its socket routing into the page).
  await page.routeWebSocket(/generativelanguage\.googleapis\.com/, (ws) => {
    ws.onMessage((message) => {
      if (String(message).includes('"setup"')) ws.send(JSON.stringify({ setupComplete: {} }));
    });
  });
  const response = await page.goto("/login");
  const headers = response?.headers() ?? {};
  expect(headers["content-security-policy"]).toContain("script-src 'self'");
  expect(headers["permissions-policy"]).toContain("microphone=(self)");

  // A real button and a real click: the AudioContext must start inside a user gesture.
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.id = "e2e-audio";
    button.textContent = "e2e audio";
    button.style.cssText = "position:fixed;top:0;left:0;z-index:99999";
    const w = window as unknown as { __audio: Promise<Record<string, unknown>> };
    button.addEventListener("click", () => {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      void ctx.resume();
      w.__audio = (async () => {
        await ctx.audioWorklet.addModule("/audio/call-capture-worklet.js");
        await ctx.audioWorklet.addModule("/audio/call-playback-worklet.js");
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        const capture = new AudioWorkletNode(ctx, "torrelume-call-capture", {
          processorOptions: { targetRate: 16000, chunkMs: 100 },
        });
        const sink = ctx.createGain();
        sink.gain.value = 0;
        ctx.createMediaStreamSource(mic).connect(capture);
        capture.connect(sink);
        sink.connect(ctx.destination);
        const playback = new AudioWorkletNode(ctx, "torrelume-call-playback", {
          outputChannelCount: [2],
          processorOptions: { srcRate: 24000 },
        });
        playback.connect(ctx.destination);
        const started = new Promise<boolean>((resolve) => {
          playback.port.onmessage = (event: MessageEvent<{ started?: boolean }>) => {
            if (event.data.started) resolve(true);
          };
          setTimeout(() => resolve(false), 3000);
        });
        playback.port.postMessage({ pcm: new Int16Array(2400).fill(1000).buffer });
        const chunks: number[] = [];
        await new Promise<void>((resolve) => {
          capture.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
            chunks.push(event.data.pcm.byteLength);
            if (chunks.length >= 3) resolve();
          };
          setTimeout(resolve, 5000);
        });
        const result = { state: ctx.state, chunks, playbackStarted: await started };
        mic.getTracks().forEach((track) => track.stop());
        await ctx.close();
        return result;
      })();
    });
    document.body.append(button);
  });
  await page.click("#e2e-audio");
  const result = await page.evaluate(
    () => (window as unknown as { __audio: Promise<Record<string, unknown>> }).__audio,
  );

  expect(result.state).toBe("running");

  // The policy's connect-src carries the Gemini socket host (the header is the CSP proof: Playwright
  // answers the socket inside the page, so nothing reaches Google and connect-src is not exercised).
  // The socket round trip checks the URL and the setup → setupComplete handshake the view uses.
  expect(headers["content-security-policy"]).toContain("wss://generativelanguage.googleapis.com");
  const socket = await page.evaluate(
    (url) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`${url}?access_token=e2e`);
        ws.onopen = () => ws.send(JSON.stringify({ setup: { model: "models/gemini-4-live" } }));
        ws.onmessage = (event) => {
          resolve(String(event.data));
          ws.close();
        };
        ws.onerror = () => resolve("error");
        setTimeout(() => resolve("timeout"), 5000);
      }),
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained",
  );
  expect(socket).toContain("setupComplete");
  // 100 ms at 16 kHz s16le = 1600 samples = 3200 bytes per chunk.
  expect(result.chunks).toEqual([3200, 3200, 3200]);
  expect(result.playbackStarted).toBe(true);
  expect(await cspViolations(page)).toEqual([]);
});

/* -------------------------------------------------------------------------------------------- */

const CALL_ID = "22222222-2222-4222-8222-222222222222";

/** Replaces only the Gemini socket in the page; every other WebSocket stays real. */
async function fakeLiveSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Real = window.WebSocket;
    const w = window as unknown as {
      __liveSent: string[];
      __livePush: (message: unknown) => void;
      __liveUrl: string;
    };
    w.__liveSent = [];
    class FakeLive extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 0;
      binaryType = "blob";
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
        w.__liveUrl = url;
        w.__livePush = (message) => {
          const data = new TextEncoder().encode(JSON.stringify(message)).buffer;
          this.onmessage?.(new MessageEvent("message", { data }));
        };
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.(new Event("open"));
        }, 10);
      }
      send(data: string): void {
        w.__liveSent.push(data);
        if (data.includes('"setup"')) setTimeout(() => w.__livePush({ setupComplete: {} }), 10);
      }
      close(code = 1000): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        setTimeout(() => this.onclose?.(new CloseEvent("close", { code, reason: "" })), 0);
      }
    }
    window.WebSocket = new Proxy(Real, {
      construct(target, args: [string, (string | string[])?]) {
        const url = String(args[0]);
        if (url.startsWith("wss://generativelanguage.googleapis.com/")) {
          return new FakeLive(url) as unknown as WebSocket;
        }
        return new target(...args);
      },
    });
  });
}

async function mockCallRoutes(
  page: Page,
): Promise<{ ends: unknown[]; tools: unknown[]; tokens: number }> {
  const seen = { ends: [] as unknown[], tools: [] as unknown[], tokens: 0 };
  await page.route(
    (url) => url.pathname === "/api/atlas/sessions",
    (route) => route.fulfill({ json: { sessions: [], has_more: false, next_offset: null } }),
  );
  await page.route(
    (url) => url.pathname === "/api/atlas/call/token",
    (route) => {
      seen.tokens += 1;
      const now = Date.now();
      return route.fulfill({
        json: {
          call_id: CALL_ID,
          created: true,
          token: "auth_tokens/e2e-token",
          new_session_expires_at: new Date(now + 60_000).toISOString(),
          expires_at: new Date(now + 35 * 60_000).toISOString(),
          model: "gemini-4-live",
          limits: {
            call_minutes: 30,
            day_minutes: 120,
            month_eur: 30,
            call_ends_at: new Date(now + 30 * 60_000).toISOString(),
            day_seconds_left: 5400,
            month_eur_left: 29,
          },
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/atlas/call/tool",
    (route) => {
      seen.tools.push(route.request().postDataJSON());
      return route.fulfill({
        json: { tool: "agenda", outcome: "result", result: { events: [], total: 0 } },
      });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/atlas/call/transcript",
    (route) => route.fulfill({ json: { stored: 0, ignored: 0, truncated: false } }),
  );
  await page.route(
    (url) => url.pathname === "/api/atlas/call/end",
    (route) => {
      seen.ends.push(route.request().postDataJSON());
      const now = new Date().toISOString();
      return route.fulfill({
        json: {
          call: {
            id: CALL_ID,
            started_at: now,
            ended_at: now,
            seconds: 12,
            cost_eur: 0.01,
            cost_estimated: false,
            end_reason: "hangup",
          },
          already_ended: false,
        },
      });
    },
  );
  return seen;
}

test("Ligar → live call view with the fake mic, captions, a tool chip, Desligar", async ({
  adminPage: page,
}) => {
  await recordCspViolations(page);
  await fakeLiveSocket(page);
  const seen = await mockCallRoutes(page);

  await page.goto("/atlas");
  await page.getByTestId("atlas-call-open").click();
  const view = page.getByRole("dialog", { name: "Chamada com o Atlas" });
  await expect(view).toHaveAttribute("data-phase", "live");
  await expect(view.getByTestId("atlas-call-ring")).toHaveAttribute("data-state", "listening");

  // The fake mic streams 16 kHz PCM through the real capture worklet.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __liveSent: string[] }).__liveSent.filter((m) =>
            m.includes("realtimeInput"),
          ).length,
      ),
    )
    .toBeGreaterThan(2);
  const setup = await page.evaluate(() =>
    JSON.parse((window as unknown as { __liveSent: string[] }).__liveSent[0] ?? "{}"),
  );
  expect(setup).toEqual({ setup: { model: "models/gemini-4-live", sessionResumption: {} } });

  await page.evaluate(() => {
    const push = (window as unknown as { __livePush: (m: unknown) => void }).__livePush;
    push({ serverContent: { inputTranscription: { text: "O que tenho hoje?" } } });
    push({ serverContent: { outputTranscription: { text: "Vou ver a agenda." } } });
    push({ toolCall: { functionCalls: [{ id: "fc1", name: "agenda", args: {} }] } });
  });
  await expect(view.getByTestId("atlas-call-caption").first()).toHaveText(/O que tenho hoje\?/);
  await expect(view.getByTestId("atlas-call-tool")).toHaveAttribute("data-state", "done");
  expect(seen.tools).toEqual([{ call_id: CALL_ID, tool: "agenda", args: {}, fc_id: "fc1" }]);

  await view.getByTestId("atlas-call-hangup").click();
  await expect(view.getByTestId("atlas-call-summary")).toBeVisible();
  expect(seen.ends).toEqual([expect.objectContaining({ call_id: CALL_ID, end_reason: "hangup" })]);
  expect(await cspViolations(page)).toEqual([]);
});

test("⌘K “Ligar ao Atlas” opens the call view waiting for the tap", async ({ adminPage: page }) => {
  await fakeLiveSocket(page);
  await mockCallRoutes(page);
  await page.goto("/atlas");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("Ligar ao");
  await page.keyboard.press("Enter");
  const view = page.getByRole("dialog", { name: "Chamada com o Atlas" });
  await expect(view).toHaveAttribute("data-phase", "idle");
  await expect(view.getByTestId("atlas-call-start")).toBeVisible();
});

test("the bar's Ligar, from another page, opens the call view waiting for the tap", async ({
  adminPage: page,
}) => {
  await fakeLiveSocket(page);
  const seen = await mockCallRoutes(page);
  await page.goto("/sala");
  await page.getByTestId("quick-call").click();
  await expect(page).toHaveURL(/\/atlas\?ligar=1$/);
  const view = page.getByRole("dialog", { name: "Chamada com o Atlas" });
  await expect(view).toHaveAttribute("data-phase", "idle");
  await expect(view.getByTestId("atlas-call-start")).toBeVisible();
  // One tap opens the view; nothing is minted until the second.
  expect(seen.tokens).toBe(0);
});
