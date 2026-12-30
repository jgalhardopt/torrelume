/** A project's money on the screen (ADR-0032 D5): its sums, and amounts read and written. */
import { langTag } from "@/i18n/config";

export const MONEY_KINDS = ["income", "cost"] as const;
export const MONEY_STATUSES = ["planned", "invoiced", "paid"] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number];
export type MoneyStatus = (typeof MONEY_STATUSES)[number];

/** numeric(14, 2) */
export const LARGEST_AMOUNT = 999_999_999_999.99;

export interface MoneyLineFacts {
  readonly kind: string;
  readonly status: string;
  readonly amount: number;
}

export type MoneySums = Readonly<Record<MoneyStatus | "total", number>>;

/** In cents, so that the sums add up. */
const cents = (amount: number): number => Math.round(amount * 100);

export function sumOf(lines: readonly MoneyLineFacts[], kind: MoneyKind): MoneySums {
  const sums = { planned: 0, invoiced: 0, paid: 0, total: 0 };
  for (const line of lines) {
    if (line.kind !== kind) continue;
    sums[line.status as MoneyStatus] += cents(line.amount);
    sums.total += cents(line.amount);
  }
  return {
    planned: sums.planned / 100,
    invoiced: sums.invoiced / 100,
    paid: sums.paid / 100,
    total: sums.total / 100,
  };
}

/**
 * An amount as somebody types it: "1234.5", "1 234,50", "1.234,50", "1,234.50 €". One separator with three
 * digits after it groups thousands when it is not the language's decimal mark ("1.234" in Portuguese,
 * "1,234" in English). Null when it is not an amount.
 */
export function parseAmount(text: string, decimal: "," | "."): number | null {
  const compact = text.replace(/[\s\u00a0\u2009\u202f'’€$£]/g, "").replace("−", "-");
  if (!/^-?\d[\d.,]*$/.test(compact)) return null;
  const last = Math.max(compact.lastIndexOf(","), compact.lastIndexOf("."));
  const mark = compact[last];
  const after = compact.length - last - 1;
  const single = last !== -1 && compact.indexOf(mark!) === last;
  const bothMarks = compact.includes(",") && compact.includes(".");
  const isDecimal = last !== -1 && single && (after !== 3 || (mark === decimal && !bothMarks));
  if (isDecimal && after > 2) return null;
  const whole = (isDecimal ? compact.slice(0, last) : compact).replace(/[.,]/g, "");
  const amount = Number(isDecimal ? `${whole}.${compact.slice(last + 1) || "0"}` : whole);
  return Number.isFinite(amount) && Math.abs(amount) <= LARGEST_AMOUNT ? amount : null;
}

/** "1 234,50 €": unlike `formatMoney`, in any currency, and a cost below zero keeps its sign. */
export function formatAmount(amount: number, currency: string): string {
  // Rounded first: a difference of -0.000001 would read "-0,00 €".
  const shown = cents(amount) / 100 || 0;
  try {
    return new Intl.NumberFormat(langTag(), { style: "currency", currency }).format(shown);
  } catch {
    return `${shown.toFixed(2)} ${currency}`;
  }
}
