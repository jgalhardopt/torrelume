import { appName, locale, ownerName, type Locale } from "./config";

/** English source text → translation. A key is the source, or `source|context` (see `tr`). */
export type Messages = Readonly<Record<string, string>>;
export type Params = Readonly<Record<string, unknown>>;

const PLACEHOLDER = /\{(\w+)\}/g;
const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** `{owner}`, `{Owner}` and `{app}` are always available; a parameter of the same name wins. */
const builtIn = (name: string): string | undefined => {
  if (name === "app") return appName();
  if (name === "owner") return ownerName();
  if (name === "Owner") return capitalised(ownerName());
  return undefined;
};

export function interpolate(text: string, params?: Params): string {
  if (!text.includes("{")) return text;
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    if (params !== undefined && Object.hasOwn(params, name)) return String(params[name]);
    return builtIn(name) ?? whole;
  });
}

export type Translate = (source: string, params?: Params, context?: string) => string;

/**
 * The translate function of one area of the app. The English text is the key, so the code reads
 * as the app does and a missing translation shows English:
 *
 *   tr("Save")
 *   tr("{count} tasks created.", { count })
 *   tr("Open", undefined, "verb")   // same English, another meaning → key "Open|verb"
 *
 * Plurals are two whole sentences chosen in code, never a glued "s".
 */
export function createTranslator(
  messages: Readonly<Partial<Record<Exclude<Locale, "en">, Messages>>>,
): Translate {
  return (source, params, context) => {
    const active = locale();
    const table = active === "en" ? undefined : messages[active];
    const found =
      context === undefined
        ? table?.[source]
        : (table?.[`${source}|${context}`] ?? table?.[source]);
    return interpolate(found ?? source, params);
  };
}
