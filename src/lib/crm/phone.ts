/**
 * Phones as one person's number, however they were written. Numbers are stored as typed; they are
 * only compared through `phoneKey`.
 *
 * `912 345 678` and `+351 912 345 678` are one number only in Portugal, so which country a number
 * without a code belongs to is a setting: `DEFAULT_PHONE_COUNTRY`, the calling code ("351", "+44").
 * Unset, a number with a code and one without are two numbers. The import also runs in the browser,
 * where the variable does not exist: the page passes the value down.
 */

/** The calling code in digits, or "" when unset or not one. */
export function defaultPhoneCountry(): string {
  const raw = (process.env.DEFAULT_PHONE_COUNTRY ?? "").trim();
  return /^(?:\+|00)?([1-9]\d{0,2})$/.exec(raw)?.[1] ?? "";
}

/** The shortest national number read as such when a code is written without its `+` or `00`. */
const NATIONAL_MIN_DIGITS = 9;

const withoutTrunk = (national: string): string => national.replace(/^0/, "");

/**
 * The digits of a phone, for comparison only, in the country with this calling code. There, the code
 * and the leading 0 of a national number (`+44 7911…`, `+44 (0)7911…`, `07911…`) are left out.
 */
export function phoneKeyIn(country: string): (phone: string) => string {
  return (phone) => {
    const international = /^\s*\(?\s*(?:\+|00)/.test(phone);
    let digits = phone.replace(/\D/g, "");
    if (digits.startsWith("00")) digits = digits.slice(2);
    if (country === "") return digits;
    if (digits.startsWith(country)) {
      const national = digits.slice(country.length);
      if (international || national.length >= NATIONAL_MIN_DIGITS) return withoutTrunk(national);
    }
    return international ? digits : withoutTrunk(digits);
  };
}

/** `phoneKeyIn` the instance's default country. Server only: the browser has no such variable. */
export function phoneKey(phone: string): string {
  return phoneKeyIn(defaultPhoneCountry())(phone);
}
