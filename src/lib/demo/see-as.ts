/**
 * The four invented people who work in the demo's studio, and the switch that shows the app as one
 * of them sees it ("See as"). Nobody signs in: the choice is a cookie, and the store answers with
 * that person's rights (`store/rules.ts`), as the database does for a real one.
 */
export const SEE_AS_COOKIE = "torrelume-demo-as";
/** Where the banner sends the choice. */
export const SEE_AS_PATH = "/api/demo/as";

export const DEMO_PEOPLE = ["tamsin", "noor", "idris", "maeve"] as const;
export type DemoPersonKey = (typeof DEMO_PEOPLE)[number];

export const DEMO_PERSON_NAMES: Readonly<Record<DemoPersonKey, string>> = {
  tamsin: "Tamsin",
  noor: "Noor",
  idris: "Idris",
  maeve: "Maeve",
};

export const isDemoPerson = (value: unknown): value is DemoPersonKey =>
  (DEMO_PEOPLE as readonly unknown[]).includes(value);

/** Every address in the demo is under example.com, which is reserved. */
export const demoPersonEmail = (key: DemoPersonKey): string => `${key}@example.com`;
