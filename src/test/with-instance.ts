/**
 * Runs the tests of one `describe` as another installation. The suite is pinned to the Portuguese
 * one in Lisbon (`setup.ts`); the settings are read from `<html>` when there is a document and from
 * the environment when there is none, so both are set, and put back after each test.
 */
import { afterEach, beforeEach, vi } from "vitest";

import { locale, timeZone, type Locale } from "@/i18n/config";

export function asInstance(settings: { locale?: Locale; timeZone?: string }): void {
  const root = typeof document === "undefined" ? null : document.documentElement;
  let before: [string, string | null][] = [];

  beforeEach(() => {
    const attributes: [string, string | undefined][] = [
      ["lang", settings.locale],
      ["data-tz", settings.timeZone],
    ];
    before = attributes.map(([name]) => [name, root?.getAttribute(name) ?? null]);
    for (const [name, value] of attributes) if (value) root?.setAttribute(name, value);
    if (settings.locale) vi.stubEnv("APP_LOCALE", settings.locale);
    if (settings.timeZone) vi.stubEnv("APP_TIMEZONE", settings.timeZone);
    if (settings.timeZone && timeZone() !== settings.timeZone) throw new Error("zone not applied");
    if (settings.locale && locale() !== settings.locale) throw new Error("language not applied");
  });

  afterEach(() => {
    for (const [name, value] of before) if (value !== null) root?.setAttribute(name, value);
    vi.unstubAllEnvs();
  });
}
