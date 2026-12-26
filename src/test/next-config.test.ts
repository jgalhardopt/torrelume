// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadNextConfig } from "./next-config";

const SRC = join(import.meta.dirname, "..");

it("loads the config", async () => {
  expect((await loadNextConfig()).poweredByHeader).toBe(false);
});

it("is the only place that imports next.config, whose shape a host may change", () => {
  const importers = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .filter((file) =>
      /(?:from|import\()\s*["'][./]+\/next\.config["']/.test(readFileSync(join(SRC, file), "utf8")),
    );
  expect(importers).toEqual([join("test", "next-config.ts")]);
});
