/**
 * The manual in the instance's language, for the `/manual` page and the help dialog.
 *
 * Server only, and one language at a time: the text is about as large as the rest of the page's
 * code, so it reaches the browser as rendered HTML or as the answer of `loadHelp`, never in a
 * script. The addresses in its examples are this install's (`NEXT_PUBLIC_SITE_URL`).
 */
import "server-only";

import { locale, type Locale } from "@/i18n/config";
import { interpolate } from "@/i18n/core";

import type { HelpSection, Manual } from "./types";

/** The day the text was last revised, shown in the page header. */
export const MANUAL_UPDATED_AT = "2026-12-26";

/** Both languages as written, `{app}`, `{owner}` and `{site}` still in place. */
export async function loadRawManual(language: Locale): Promise<Manual> {
  return language === "pt"
    ? (await import("./content.pt")).MANUAL
    : (await import("./content.en")).MANUAL;
}

const LOCAL_SITE = "http://localhost:3000";

/** This install's address, for the examples; the development server when none is configured. */
export function manualSite(value: string | undefined = process.env.NEXT_PUBLIC_SITE_URL): string {
  const site = value?.trim().replace(/\/+$/, "") ?? "";
  return /^https?:\/\/[^\s"'<>`\\]+$/i.test(site) ? site : LOCAL_SITE;
}

/** Fills the names into every string of the data, code samples included. */
function fill<T>(value: T, params: Readonly<Record<string, string>>): T {
  if (typeof value === "string") return interpolate(value, params) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => fill(item, params)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fill(item, params)]),
    ) as T;
  }
  return value;
}

export async function loadManual(): Promise<Manual> {
  return fill(await loadRawManual(locale()), { site: manualSite() });
}

export async function loadHelpSections(): Promise<readonly HelpSection[]> {
  const { sections } = await loadManual();
  return sections.map(({ id, label, title, help }) => ({ id, label, title, blocks: help }));
}
