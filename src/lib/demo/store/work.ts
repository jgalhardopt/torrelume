/**
 * What answering one request may cost. Everybody shares this process and its one thread, so a
 * question is stopped while it is answered, whatever made it expensive: many conditions, long texts,
 * embedded rows, a change to every row. One `Work` per request, handed to everything that loops.
 */
import { tooMuch, type Json } from "./types";

/** A search over all the text a visitor may keep (1 MB) takes about half of it. */
export const MAX_STEPS = 6_000_000;
/** Rows of one answer, embedded ones included. */
export const MAX_ANSWER_ROWS = 10_000;
/** About the size of one answer as JSON: every row of the sample data's largest table fits well. */
export const MAX_ANSWER_BYTES = 3 * 1024 * 1024;

/** Lengths of nested JSON values, which rows and answers share, so each is measured once. */
const lengths = new WeakMap<object, number>();

export class Work {
  private steps = 0;
  private rows = 0;
  private bytes = 0;

  get spent(): number {
    return this.steps;
  }

  spend(steps: number): void {
    this.steps += steps;
    if (this.steps > MAX_STEPS) throw tooMuch("this question takes too long");
  }

  /** The length of a value as text. Reading it costs that much, whatever is then done with it. */
  measure(value: Json | undefined): number {
    if (typeof value === "string") return value.length;
    if (typeof value !== "object" || value === null) return 8;
    let length = lengths.get(value);
    if (length === undefined) {
      length = JSON.stringify(value).length;
      lengths.set(value, length);
      this.spend(length);
    }
    return length;
  }

  /** One more row of the answer. */
  row(): void {
    this.spend(10);
    this.rows += 1;
    if (this.rows > MAX_ANSWER_ROWS) throw tooMuch("too many rows in one answer");
  }

  /** One more value of the answer. */
  cell(name: string, value: Json): void {
    this.spend(5);
    this.bytes += name.length + 6 + this.measure(value);
    if (this.bytes > MAX_ANSWER_BYTES) throw tooMuch("the answer is too large");
  }
}
