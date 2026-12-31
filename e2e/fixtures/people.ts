import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { settling } from "./settled";

/**
 * What the specs with a second person need: a code that really arrives by mail, the person's own token
 * to ask Supabase without the app, and a record of everything their browser was sent.
 */
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";

/** The Mailpit that catches the stack's mail, for example http://127.0.0.1:54324. */
export const MAIL_URL = process.env.E2E_MAIL_URL;

interface MailList {
  readonly messages: readonly { readonly ID: string; readonly Created: string }[];
}

/** Every mail to an address, newest first. */
export async function mailTo(email: string): Promise<MailList["messages"]> {
  const query = encodeURIComponent(`to:"${email}"`);
  const response = await fetch(`${MAIL_URL}/api/v1/search?query=${query}`);
  expect(response.status, "Mailpit answers").toBe(200);
  return ((await response.json()) as MailList).messages;
}

/** The code in the newest mail to an address, once there are `count` of them. */
async function codeSentTo(email: string, count: number): Promise<string> {
  await expect.poll(async () => (await mailTo(email)).length, { timeout: 20_000 }).toBe(count);
  const [newest] = await mailTo(email);
  const response = await fetch(`${MAIL_URL}/api/v1/message/${newest!.ID}`);
  const { Text, HTML } = (await response.json()) as { Text: string; HTML: string };
  const code = /\b\d{8}\b/.exec(`${Text}\n${HTML}`)?.[0];
  expect(code, "the mail has a code of 8 digits").toBeDefined();
  return code!;
}

/** Asks for a code on the sign-in page. The page says the same whoever asks. */
export async function askForCode(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.getByRole("button", { name: "Enviar código" }).click();
  await expect(page.locator("#code")).toBeVisible({ timeout: 20_000 });
}

/** The way a person signs in: address, mail, code. Nothing is forged. */
export async function signInByMail(page: Page, email: string): Promise<void> {
  const before = (await mailTo(email)).length;
  await askForCode(page, email);
  await page.locator("#code").fill(await codeSentTo(email, before + 1));
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL((url) => url.pathname !== "/login", { timeout: 30_000 });
}

/** The access and refresh token in a context's cookies, as `@supabase/ssr` stores them. */
export async function sessionOf(
  context: BrowserContext,
): Promise<{ access_token: string; refresh_token: string }> {
  const parts = (await context.cookies())
    .filter(({ name }) => /^sb-.*-auth-token(\.\d+)?$/.test(name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const value = decodeURIComponent(parts.map((cookie) => cookie.value).join(""));
  expect(value, "the context has a session").not.toBe("");
  const json = value.startsWith("base64-")
    ? Buffer.from(value.slice(7), "base64url").toString("utf8")
    : value;
  return JSON.parse(json) as { access_token: string; refresh_token: string };
}

/** Supabase as somebody holding this token reaches it with a program of their own, without the app. */
export const supabaseAs = (token: string): SupabaseClient =>
  createClient(SUPABASE_URL, PUBLISHABLE_KEY, { accessToken: () => Promise.resolve(token) });

/** A refresh token, tried the way a browser does. */
export async function refreshWith(refreshToken: string): Promise<number> {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: PUBLISHABLE_KEY, "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  return response.status;
}

/** Everything a context's pages were sent: the text of each answer, and each frame of the live channel. */
export class Received {
  readonly frames: string[] = [];
  private readonly bodies: { readonly from: string; readonly text: string }[] = [];
  private readonly reading = new Set<Promise<void>>();

  constructor(context: BrowserContext) {
    // Finished ones only: the text of an answer that a navigation cut off never arrives.
    context.on("requestfinished", (request) => {
      const read = request
        .response()
        .then(async (response) => {
          const type = response?.headers()["content-type"] ?? "";
          if (response === null || !/html|json|text\/plain|x-component/.test(type)) return;
          this.bodies.push({ from: response.url(), text: await response.text() });
        })
        // A redirect has no body, and a closed page takes its answers with it.
        .catch(() => undefined)
        .finally(() => this.reading.delete(read));
      this.reading.add(read);
    });
    context.on("page", (page) => {
      page.on("websocket", (socket) => {
        socket.on("framereceived", ({ payload }) => {
          this.frames.push(typeof payload === "string" ? payload : payload.toString("utf8"));
        });
      });
    });
  }

  /** Starts again, for a part in which the person has been given more. */
  forget(): void {
    this.bodies.length = 0;
    this.frames.length = 0;
  }

  /** Where a text arrived; an empty list when it never did. */
  async places(text: string | RegExp): Promise<string[]> {
    await Promise.all(this.reading);
    const has = (value: string) =>
      typeof text === "string" ? value.includes(text) : text.test(value);
    return [
      ...this.bodies.filter((body) => has(body.text)).map((body) => body.from),
      ...this.frames.filter(has).map((frame) => `live channel: ${frame.slice(0, 200)}`),
    ];
  }
}

/** A browser of one person: its own cookies, and what it was sent. */
export async function browserOf(
  browser: Browser,
): Promise<{ context: BrowserContext; page: Page; received: Received }> {
  const context = await browser.newContext();
  const received = new Received(context);
  return { context, page: settling(await context.newPage()), received };
}
