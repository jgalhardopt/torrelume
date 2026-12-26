import "server-only";

/**
 * One plain address, as the owner reads it and as nodemailer sends to it.
 *
 * The pattern alone is not enough: nodemailer reads more syntax than it shows. A comment is dropped
 * ("ana@example.com(x.org)" goes to ana@example.com), and an address it cannot read, or a domain it cannot
 * encode, is left out of the envelope. The app builds and sends in two steps, so nothing would report either.
 */
import addressparser from "nodemailer/lib/addressparser";
import MailComposer from "nodemailer/lib/mail-composer";

/** One @, no spaces, no brackets, commas or quotes (a second address in one field), a dot in the domain. */
export const PLAIN_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export function isPlainAddress(value: string): boolean {
  if (!PLAIN_ADDRESS.test(value)) return false;
  const entries = addressparser(value, { flatten: true });
  if (entries.length !== 1 || entries[0]?.address !== value) return false;
  return new MailComposer({ to: [value] }).compile().getEnvelope().to.length === 1;
}
