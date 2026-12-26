// @vitest-environment node
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font" }) }));

async function rootMetadata(demo: boolean): Promise<Metadata> {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", demo ? "1" : "0");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://demo.example.com");
  return (await import("../../app/layout")).generateMetadata();
}
afterEach(() => vi.unstubAllEnvs());

describe("what a page says to search engines and link previews", () => {
  it("keeps a real install out of them", async () => {
    const metadata = await rootMetadata(false);
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.openGraph).toBeUndefined();
    expect(metadata.twitter).toBeUndefined();
  });

  it("shows the demo's front page with its picture", async () => {
    const metadata = await rootMetadata(true);
    expect(metadata.robots).toEqual({ index: true, follow: true });
    expect(String(metadata.metadataBase)).toBe("https://demo.example.com/");
    expect(metadata.title).toMatchObject({ default: "Torrelume: todos os projetos à vista" });
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image" });
    const images = metadata.openGraph?.images as { url: string }[];
    expect(existsSync(join(__dirname, "../../../public", images[0]!.url))).toBe(true);
    // What every install keeps.
    expect(metadata.manifest).toBe("/manifest.webmanifest");
    expect(metadata.icons).toBeDefined();
  });
});
