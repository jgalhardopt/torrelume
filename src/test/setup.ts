import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

/**
 * The suite pins the Portuguese instance in Europe/Lisbon: it asserts whole sentences, so one
 * language has to be fixed, and a zone with summer time catches more date bugs than UTC.
 * `src/i18n/i18n.test.ts` and `src/i18n/english.test.ts` cover the English default.
 */
const INSTANCE = {
  APP_LOCALE: "pt",
  APP_TIMEZONE: "Europe/Lisbon",
  APP_NAME: "Torrelume",
  OWNER_NAME: "Alex",
  DEFAULT_PHONE_COUNTRY: "351",
} as const;

Object.assign(process.env, INSTANCE);
if (typeof document !== "undefined") {
  const root = document.documentElement;
  root.setAttribute("lang", "pt-PT");
  root.setAttribute("data-tz", INSTANCE.APP_TIMEZONE);
  root.setAttribute("data-app", INSTANCE.APP_NAME);
  root.setAttribute("data-owner", INSTANCE.OWNER_NAME);
}

afterEach(() => {
  cleanup();
});
