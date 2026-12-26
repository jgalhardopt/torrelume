/**
 * The account form schema mirrors migration 090 (port allowlist included).
 */
import { describe, expect, it } from "vitest";

import { MAIL_PRESETS } from "./presets";
import { mailAccountSchema, mailPasswordSchema } from "./schema";

const valid = {
  label: "Studio",
  email: "alex@example.test",
  ...MAIL_PRESETS.hostinger,
  username: "alex@example.test",
};

describe("mailAccountSchema", () => {
  it("accepts both presets", () => {
    expect(mailAccountSchema.safeParse(valid).success).toBe(true);
    expect(mailAccountSchema.safeParse({ ...valid, ...MAIL_PRESETS.gmail }).success).toBe(true);
  });

  it("accepts STARTTLS ports as strings from a form", () => {
    const r = mailAccountSchema.parse({
      ...valid,
      imapPort: "143",
      smtpPort: "587",
      imapTls: false,
      smtpTls: false,
    });
    expect(r).toMatchObject({ imapPort: 143, smtpPort: 587 });
  });

  it.each([
    { imapPort: 22 },
    { imapPort: 465 },
    { smtpPort: 993 },
    { smtpPort: 6379 },
    { imapHost: "127.0.0.1" },
    { smtpHost: "localhost" },
    { imapHost: "imap.example.test:993" },
    { email: "not-an-address" },
    { label: "  " },
  ])("refuses %j", (patch) => {
    expect(mailAccountSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it("keeps spaces in a password (Gmail app passwords) and refuses an empty one", () => {
    expect(mailPasswordSchema.parse("abcd efgh ijkl mnop")).toBe("abcd efgh ijkl mnop");
    expect(mailPasswordSchema.safeParse("").success).toBe(false);
  });
});
