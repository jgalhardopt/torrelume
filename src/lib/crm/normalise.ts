/**
 * ADR-0027 — tidy what the owner types before it meets the table checks of migration 103.
 *
 * The database refuses `Tomas@Fennimoor.example`, `912-345-678` and `PT 509 999 990` (it stores one
 * compact form so a lookup has one answer, D2). The browser never sees those refusals: these
 * functions turn the usual ways of writing an address, a phone or a NIF into the stored form, and
 * return `null` for something that cannot become one, so the schema can say what is wrong in
 * Portuguese.
 */

/** `check (email = lower(email) and email ~ '^[^@\s<>",;]+@[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$')`. */
const EMAIL_SHAPE = /^[^@\s<>",;]+@[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/;

/** `Tomas@Fennimoor.example ` → `tomas@fennimoor.example`; a `mailto:` prefix or `<…>` around it is dropped. */
export function normaliseEmail(raw: string): string | null {
  let value = raw.trim().replace(/^mailto:/i, "");
  const angled = /<([^<>]+)>/.exec(value);
  if (angled?.[1] !== undefined) value = angled[1];
  value = value.trim().toLowerCase();
  if (value.length === 0 || value.length > 320) return null;
  return EMAIL_SHAPE.test(value) ? value : null;
}

/** `check (… ~ '^\+?[0-9][0-9 ]{5,24}$')`: digits and single spaces, an optional leading `+`. */
const PHONE_SHAPE = /^\+?[0-9][0-9 ]{5,24}$/;

/**
 * `912-345-678`, `(+351) 912.345.678`, `00351 912345678` → digits with single spaces and a
 * leading `+` when there was one (`00` becomes `+`). Grouping the owner typed is kept.
 */
export function normalisePhone(raw: string): string | null {
  let value = raw.trim();
  if (value.length === 0) return null;
  const plus = value.startsWith("+") || value.startsWith("(+");
  value = value.replace(/[^0-9 ().\-/]/g, (ch) => (ch === "+" ? "" : "\u0000"));
  if (value.includes("\u0000")) return null;
  value = value
    .replace(/[().\-/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plus && value.startsWith("00")) value = `+${value.slice(2).trimStart()}`;
  else if (plus) value = `+${value}`;
  return PHONE_SHAPE.test(value) ? value : null;
}

/** `check (tax_id ~ '^[A-Z0-9]{5,20}$')`: `PT 509 999 990` → `PT509999990`. */
export function normaliseTaxId(raw: string): string | null {
  const value = raw.replace(/[\s.\-/]/g, "").toUpperCase();
  return /^[A-Z0-9]{5,20}$/.test(value) ? value : null;
}

const DOMAIN_SHAPE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** `https://www.Fennimoor.example/contactos`, `@fennimoor.example`, `tomas@fennimoor.example` → `fennimoor.example`. */
export function normaliseDomain(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  value = value.replace(/^[a-z]+:\/\//, "");
  const at = value.lastIndexOf("@");
  if (at >= 0) value = value.slice(at + 1);
  value = value.split(/[/?#:]/)[0] ?? "";
  value = value.replace(/^www\./, "").replace(/\.$/, "");
  if (value.length === 0 || value.length > 253) return null;
  return DOMAIN_SHAPE.test(value) ? value : null;
}

/** Webmail domains the database refuses as organisation domains (migration 103 §2). */
export const WEBMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "hotmail.pt",
  "outlook.com",
  "outlook.pt",
  "live.com",
  "live.com.pt",
  "msn.com",
  "yahoo.com",
  "yahoo.com.br",
  "icloud.com",
  "me.com",
  "mac.com",
  "sapo.pt",
  "aol.com",
  "gmx.com",
  "gmx.net",
  "proton.me",
  "protonmail.com",
]);

/** A `tel:` href from a stored phone: spaces dropped, the `+` kept. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/\s+/g, "")}`;
}
