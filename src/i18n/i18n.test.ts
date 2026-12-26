import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appName, htmlSettings, locale, ownerName, parseLocale, timeZone } from "./config";
import { createTranslator, interpolate } from "./core";

const root = document.documentElement;
const ATTRS = ["lang", "data-tz", "data-app", "data-owner"] as const;
let before: Record<string, string | null> = {};

beforeEach(() => {
  before = Object.fromEntries(ATTRS.map((name) => [name, root.getAttribute(name)]));
  for (const name of ATTRS) root.removeAttribute(name);
});
afterEach(() => {
  for (const name of ATTRS) {
    const value = before[name] ?? null;
    if (value === null) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("instance settings", () => {
  it("falls back to English, UTC and neutral names", () => {
    expect([locale(), timeZone(), appName(), ownerName()]).toEqual([
      "en",
      "UTC",
      "Torrelume",
      "the owner",
    ]);
  });

  it("reads <html> in the browser", () => {
    root.setAttribute("lang", "pt-PT");
    root.setAttribute("data-tz", "Europe/Lisbon");
    root.setAttribute("data-owner", "Rita");
    expect([locale(), timeZone(), ownerName()]).toEqual(["pt", "Europe/Lisbon", "Rita"]);
  });

  it("reads the environment on the server, and the layout hands the same values over", () => {
    vi.stubGlobal("document", undefined);
    vi.stubEnv("APP_LOCALE", "pt");
    vi.stubEnv("APP_TIMEZONE", "Asia/Tokyo");
    vi.stubEnv("APP_NAME", " Bridge ");
    vi.stubEnv("OWNER_NAME", "");
    expect(htmlSettings()).toEqual({
      lang: "pt-PT",
      "data-tz": "Asia/Tokyo",
      "data-app": "Bridge",
      "data-owner": "administrador",
    });
  });

  it("does not break on an unknown language or time zone", () => {
    expect(parseLocale("xx")).toBe("en");
    expect(parseLocale("PT_br")).toBe("pt");
    root.setAttribute("data-tz", "Mars/Olympus");
    expect(timeZone()).toBe("UTC");
  });
});

describe("tr", () => {
  const tr = createTranslator({
    pt: { Save: "Guardar", Open: "Aberto", "Open|verb": "Abrir", "{n} tasks": "{n} tarefas" },
  });

  it("returns the source in English and the translation in Portuguese", () => {
    expect(tr("Save")).toBe("Save");
    root.setAttribute("lang", "pt-PT");
    expect(tr("Save")).toBe("Guardar");
    expect(tr("{n} tasks", { n: 3 })).toBe("3 tarefas");
    expect(tr("Open", undefined, "verb")).toBe("Abrir");
    expect(tr("Open")).toBe("Aberto");
  });

  it("shows English when a translation is missing", () => {
    root.setAttribute("lang", "pt-PT");
    expect(tr("Brand new")).toBe("Brand new");
  });

  it("fills the built-in names unless a parameter has the same name", () => {
    root.setAttribute("data-app", "Bridge");
    expect(interpolate("{Owner} opens {app}")).toBe("The owner opens Bridge");
    expect(interpolate("By {owner}", { owner: "Ana" })).toBe("By Ana");
    expect(interpolate("{unknown}")).toBe("{unknown}");
  });
});
