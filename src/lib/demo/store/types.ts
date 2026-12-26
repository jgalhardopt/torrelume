export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Row = Readonly<Record<string, Json>>;
export type Tables = Readonly<Record<string, readonly Row[]>>;

/** An error in PostgREST's shape. `fault` marks one the app should never cause: it is logged. */
export class StoreError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly options: { readonly fault?: boolean; readonly details?: string } = {},
  ) {
    super(message);
    this.name = "StoreError";
  }
}

/** A question larger than any the app asks: refused before, or while, it is answered. */
export const tooMuch = (what: string): StoreError =>
  new StoreError(400, "54000", `demo store: ${what}`, { fault: true });

/** Something the store does not implement. Loud on purpose: a silent wrong answer looks like a bug. */
export const unsupported = (what: string): StoreError =>
  new StoreError(501, "DEMO_UNSUPPORTED", `demo store: ${what} is not supported`, { fault: true });
