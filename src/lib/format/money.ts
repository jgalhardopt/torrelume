/**
 * Money and plain numbers, in the instance's language.
 *
 * Money always has two decimals: "€0.00", "€12,345.50", "$1.50" (pt-PT: "0,00 €", "12 345,50 €").
 * A positive amount under half a
 * cent, which two decimals would show as zero, reads "< €0.01" so a real (tiny) spend never looks
 * like none.
 */
import { langTag } from "@/i18n/config";

export type Currency = "EUR" | "USD";

const formatters = new Map<string, Intl.NumberFormat>();

/** One formatter per language, currency and precision (building one is slow). */
function numberFormat(decimals: number, currency?: Currency): Intl.NumberFormat {
  const tag = langTag();
  const key = `${tag}:${currency ?? ""}:${decimals}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(tag, {
      ...(currency === undefined ? {} : { style: "currency", currency }),
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

/** "€12.50"; `null`/`undefined`/non-finite → "—"; 0 < value < 0.005 → "< €0.01". */
export function formatMoney(value: number | null | undefined, currency: Currency = "EUR"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const format = numberFormat(2, currency);
  if (value > 0 && value < 0.005) return `< ${format.format(0.01)}`;
  // `-0` would print a minus sign.
  return format.format(value === 0 ? 0 : value);
}

/** Counts and plain figures, grouped the language's way: "12,345" (pt-PT: "1234", "12 345"). */
export function formatNumber(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return numberFormat(decimals).format(value === 0 ? 0 : value);
}
