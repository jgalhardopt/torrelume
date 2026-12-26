/**
 * Instance settings that text depends on: language, time zone, and the names shown in the UI.
 *
 * They are server environment variables read at run time (one Docker image serves any language),
 * and the browser gets them from attributes the root layout puts on `<html>`:
 *
 *   APP_LOCALE     "en" (default) | "pt"        → <html lang>
 *   APP_TIMEZONE   IANA name, default "UTC"     → <html data-tz>
 *   APP_NAME       default "Torrelume"          → <html data-app>
 *   OWNER_NAME     default: "the owner" in the instance language → <html data-owner>
 *
 * One install has one language, so `tr()` also works in module-level constants: the values never
 * change after the process starts, and `<html>` exists before any client chunk runs. This is also
 * why the root layout renders dynamically: a page prerendered at build time would freeze the
 * build machine's settings.
 */
export const LOCALES = ["en", "pt"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_APP_NAME = "Torrelume";
const DEFAULT_OWNER: Readonly<Record<Locale, string>> = { en: "the owner", pt: "administrador" };

/** BCP 47 tag per locale, for `<html lang>` and `Intl`. */
const LANG_TAG: Readonly<Record<Locale, string>> = { en: "en", pt: "pt-PT" };

const html = (): HTMLElement | null =>
  typeof document === "undefined" ? null : document.documentElement;

const setting = (attribute: string, env: string | undefined): string => {
  const root = html();
  const value = root === null ? env : (root.getAttribute(attribute) ?? undefined);
  return value?.trim() ?? "";
};

export function parseLocale(value: string | null | undefined): Locale {
  const primary = (value ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return LOCALES.find((candidate) => candidate === primary) ?? "en";
}

export const locale = (): Locale => parseLocale(setting("lang", process.env.APP_LOCALE));

/** "en" or "pt-PT". */
export const langTag = (): string => LANG_TAG[locale()];

const validTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** The instance's time zone. An unknown name falls back to UTC instead of breaking every date. */
export const timeZone = (): string => {
  const value = setting("data-tz", process.env.APP_TIMEZONE);
  return value !== "" && validTimeZone(value) ? value : "UTC";
};

export const appName = (): string => setting("data-app", process.env.APP_NAME) || DEFAULT_APP_NAME;

export const ownerName = (): string =>
  setting("data-owner", process.env.OWNER_NAME) || DEFAULT_OWNER[locale()];

const OWNER_LABEL: Readonly<Record<Locale, string>> = { en: "Owner", pt: "Administrador" };

/** The owner as a label on their own (an author chip, a column), not inside a sentence. */
export const ownerLabel = (): string => {
  const name = ownerName();
  return name === DEFAULT_OWNER[locale()] ? OWNER_LABEL[locale()] : name;
};

/** The attributes the root layout puts on `<html>`; the other half of `setting()`. */
export const htmlSettings = (): Record<string, string> => ({
  lang: langTag(),
  "data-tz": timeZone(),
  "data-app": appName(),
  "data-owner": ownerName(),
});
