import { afterEach, describe, expect, it, vi } from "vitest";

import { planImport, type ImportSnapshot } from "./import";
import { defaultPhoneCountry, phoneKey, phoneKeyIn } from "./phone";

afterEach(() => vi.unstubAllEnvs());

describe("DEFAULT_PHONE_COUNTRY", () => {
  it.each([
    ["351", "351"],
    ["+351", "351"],
    ["0044", "44"],
    [" +1 ", "1"],
    ["", ""],
    ["Portugal", ""],
    ["+351 912", ""],
    ["12345", ""],
  ])("%j → %j", (raw, code) => {
    vi.stubEnv("DEFAULT_PHONE_COUNTRY", raw);
    expect(defaultPhoneCountry()).toBe(code);
  });
});

describe("phoneKey", () => {
  it("unset: numbers are compared exactly as their digits say", () => {
    vi.stubEnv("DEFAULT_PHONE_COUNTRY", "");
    expect(phoneKey("+351 912 345 678")).toBe("351912345678");
    expect(phoneKey("00351 912345678")).toBe("351912345678");
    expect(phoneKey("912 345 678")).toBe("912345678");
    // The index `map` passes is not a country.
    expect(["912 345 678", "912-345-678"].map(phoneKey)).toEqual(["912345678", "912345678"]);
  });

  it.each([
    ["351", ["+351 912 345 678", "00351912345678", "351 912 345 678", "912-345-678"]],
    ["44", ["+44 7911 123456", "+44 (0)7911 123456", "07911 123456", "0044 7911 123456"]],
    ["1", ["+1 (212) 555-0100", "1 212 555 0100", "212-555-0100"]],
    ["39", ["+39 06 1234 5678", "06 1234 5678"]],
    ["91", ["+91 98765 43210", "098765 43210", "98765 43210"]],
  ])("+%s: every way of writing one number is one number", (country, numbers) => {
    expect(new Set(numbers.map(phoneKeyIn(country))).size).toBe(1);
  });

  it("keeps other countries apart, and a national number that starts like the code", () => {
    const portugal = phoneKeyIn("351");
    expect(portugal("+44 20 7946 0000")).toBe("442079460000");
    expect(portugal("+34 912 345 678")).not.toBe(portugal("912 345 678"));
    // An Italian mobile starting 39 is not +39 and eight digits.
    expect(phoneKeyIn("39")("392 123 4567")).toBe("3921234567");
  });
});

describe("the import's plan", () => {
  const snapshot: ImportSnapshot = {
    contacts: [
      {
        id: "c1",
        name: "Ann",
        job_title: null,
        organization_id: null,
        has_notes: false,
        phones: ["07911 123456"],
        emails: [],
        tags: [],
        created_at: "2026-12-01T10:00:00+00:00",
      },
    ],
    organizations: [],
  };
  const row = {
    key: "r1",
    name: "Ann Other",
    job_title: null,
    organization: null,
    emails: [],
    phones: ["+44 7911 123456"],
    notes: null,
    tags: [],
    issues: [],
  };
  const action = (phoneCountry?: string) =>
    planImport([row], snapshot, { keepTags: false, phoneCountry }).items[0]!.action;

  it("finds the person in the country the page names, else in the instance's", () => {
    vi.stubEnv("DEFAULT_PHONE_COUNTRY", "");
    expect(action("44")).toBe("unchanged");
    expect(action()).toBe("create");
    vi.stubEnv("DEFAULT_PHONE_COUNTRY", "+44");
    expect(action()).toBe("unchanged");
  });
});
