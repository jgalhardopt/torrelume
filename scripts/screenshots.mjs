/**
 * The pictures of the README, taken from a running demo (`npm run demo`), and the social preview,
 * drawn around the picture of the canvas:
 *
 *   node scripts/screenshots.mjs [folder] [--url http://localhost:4010] [--only canvas,social-preview]
 *
 * PNG at twice the size: 1440 × 900 for a desktop, 390 × 844 for a phone, with a palette so the
 * README stays light. The demo's own banner is left out. Nothing but the given address is loaded;
 * the script fails when a page shows an error. The names are the ones README.md uses.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "@playwright/test";
import sharp from "sharp";

/** A picture above this is a mistake (a photo, a gradient the palette cannot hold). */
const MAX_BYTES = 600_000;

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
};
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Next to the README that shows them.
const overlay = existsSync(join(root, "oss")) ? "oss/" : "";
const images = join(root, `${overlay}docs/images`);
const out = args[0]?.startsWith("--") === false ? resolve(args[0]) : images;
const base = option("url") ?? process.env.DEMO_URL ?? "http://localhost:4010";
const only = option("only")?.split(",");

const project = async (page, name) => {
  await page.locator(".react-flow__node").filter({ hasText: name }).first().waitFor();
};
/** Open a project from the canvas, the way a person does. */
const openProject = (name) => async (page) => {
  await project(page, name);
  await page.locator(".react-flow__node").filter({ hasText: name }).first().click();
  await page.getByRole("dialog").or(page.locator("[data-testid=slide-over]")).first().waitFor();
};

/** name, path, what to do before the picture */
const SHOTS = [
  { name: "canvas", path: "/", ready: (page) => project(page, "Fennimoor") },
  { name: "canvas-detail", path: "/", ready: openProject("Fennimoor") },
  { name: "control-room", path: "/sala" },
  { name: "approvals", path: "/approvals" },
  { name: "sentinel", path: "/sentinela" },
  {
    name: "mail",
    path: "/correio",
    ready: async (page) => {
      await page
        .getByRole("button", { name: /Winter timetable/ })
        .first()
        .click();
      await page
        .frameLocator("iframe")
        .getByText(/Corin at the wheel/)
        .waitFor();
    },
  },
  { name: "calendar", path: "/calendario" },
  {
    name: "contacts",
    path: "/contactos",
    ready: async (page) => {
      await page
        .getByRole("link", { name: /Maud Ellery/ })
        .first()
        .click();
      await page.waitForURL(/\/contactos\/[0-9a-f-]{36}/);
    },
  },
  { name: "list", path: "/?view=list" },
  {
    name: "atlas",
    path: "/atlas",
    ready: async (page) => {
      await page
        .getByRole("button", { name: /What happened overnight/ })
        .first()
        .click();
      await page.getByText(/A quiet night/).waitFor();
    },
  },
  {
    name: "phone-canvas",
    path: "/?view=canvas",
    phone: true,
    ready: (page) => project(page, "Fennimoor"),
  },
  { name: "phone-control-room", path: "/sala", phone: true },
];

/** 1280 × 640: what GitHub and the demo's page show when somebody shares the link. */
async function socialPreview() {
  const data = (type, file) => `data:${type};base64,${readFileSync(file).toString("base64")}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.setContent(`<!doctype html><style>
    @font-face { font-family: Grotesk; font-weight: 400 600;
      src: url(${data("font/woff2", join(root, "src/app/fonts/SpaceGrotesk-latin-var.woff2"))}) }
    * { margin: 0; box-sizing: border-box }
    body { width: 1280px; height: 640px; overflow: hidden; background: #000; color: #e6f7f5; font-family: Grotesk }
    .canvas { position: absolute; left: 500px; top: 0; width: 780px; height: 640px;
      background: url(${data("image/png", join(out, "canvas.png"))}) -165px -60px / 1200px }
    .canvas::after { content: ""; position: absolute; inset: 0;
      background: linear-gradient(90deg, #000 4%, #0008 34%, #0000 60%), linear-gradient(0deg, #000, #0000 14%) }
    main { position: absolute; left: 72px; top: 0; height: 640px; display: flex; flex-direction: column; justify-content: center }
    img { width: 118px; height: 120px }
    h1 { font-size: 88px; font-weight: 600; letter-spacing: -.02em; line-height: 1; margin: 30px 0 28px }
    p { font-size: 34px; line-height: 1.32 }
    small { color: #07e7cc; font-size: 23px; margin-top: 38px }
  </style><div class="canvas"></div><main>
    <img alt="" src="${data("image/svg+xml", join(root, `${overlay}public/brand/mark.svg`))}">
    <h1>Torrelume</h1>
    <p>Every project in sight.<br>Agents wait for your signal.</p>
    <small>Self-hosted · Open source · Apache-2.0</small></main>`);
  await page.evaluate(() => document.fonts.ready);
  const file = join(out, "social-preview.png");
  await sharp(await page.screenshot())
    .png({ palette: true, quality: 95, dither: 0.6, effort: 10, compressionLevel: 9 })
    .toFile(file);
  await page.close();
  // The demo serves its own copy (`src/lib/demo/metadata.ts`).
  if (out === images) copyFileSync(file, join(root, "public/demo/social-preview.png"));
  console.log(`social-preview.png ${Math.round(statSync(file).size / 1000)} kB`);
}

const NO_BANNER = ":root{--demo-banner-h:0px!important}.demo-banner{display:none!important}";

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
let failed = 0;
try {
  const { defaultBrowserType: _, ...iphone } = devices["iPhone 13"];
  const contexts = {
    desktop: await browser.newContext({
      baseURL: base,
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
      locale: "en-US",
    }),
    phone: await browser.newContext({
      ...iphone,
      baseURL: base,
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
      locale: "en-US",
    }),
  };
  for (const context of Object.values(contexts)) {
    await context.route("**/*", (route) =>
      route.request().url().startsWith(base) ? route.continue() : route.abort(),
    );
  }
  for (const { name, path, phone = false, ready } of SHOTS) {
    if (only !== undefined && !only.includes(name)) continue;
    const page = await contexts[phone ? "phone" : "desktop"].newPage();
    const errors = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.goto(path, { waitUntil: "networkidle" });
      await page.addStyleTag({ content: NO_BANNER });
      if (ready !== undefined) await ready(page);
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      // Panels slide in and the canvas settles on its zoom.
      await page.waitForTimeout(900);
      // Every run gives the same picture: the turning rings stand straight, the clouds glow at their
      // brightest, and the dots of a list only a little, or their light runs together.
      await page.evaluate(() => {
        for (const animation of document.getAnimations()) {
          const { duration, iterations } = animation.effect?.getComputedTiming() ?? {};
          if (iterations !== Infinity || typeof duration !== "number") continue;
          animation.pause();
          const cloud = animation.effect?.target?.closest(".react-flow") != null;
          const glow = cloud ? duration / 2 : duration / 8;
          animation.currentTime = animation.animationName === "ai-ring-spin" ? 0 : glow;
        }
      });
      const picture = await page.screenshot();
      if (errors.length > 0) throw new Error(errors.join(" | "));
      const file = join(out, `${name}.png`);
      await sharp(picture)
        .png({ palette: true, quality: 92, dither: 0.6, effort: 10, compressionLevel: 9 })
        .toFile(file);
      const { size } = statSync(file);
      if (size > MAX_BYTES) throw new Error(`${Math.round(size / 1000)} kB is too heavy`);
      console.log(`${name}.png ${Math.round(size / 1000)} kB`);
    } catch (error) {
      failed += 1;
      console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await page.close();
    }
  }
  if (failed === 0 && (only === undefined || only.includes("social-preview")))
    await socialPreview();
} finally {
  await browser.close();
}
if (failed > 0) process.exit(1);
