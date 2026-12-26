/**
 * ADR-0027 A4 — contacts import: a Google Contacts CSV export or a vCard file (3.0 / 4.0,
 * many cards; an iPhone "Exportar vCard" is one of these) becomes rows torrelume can store, and a plan
 * says what each row would do to the people already there.
 *
 * Pure: no database, no React. The browser parses the file and shows the plan (the file itself
 * never leaves the browser); the server action re-plans every batch against a fresh read before it
 * writes anything (`./import-apply.ts`), so the browser's plan is a preview, never an instruction.
 *
 * The rules (A4):
 * - A row matches an existing person by email (exact, normalised), then by phone (digits; the
 *   default country's code is ignored, `phone.ts`), and, only when it has neither, by name (accents and case
 *   ignored). That last rule is what makes a second run of the same file create nothing.
 * - An address belongs to one person (D2): a row whose emails belong to two different people is a
 *   conflict and is not imported; nothing is ever moved from one person to another.
 * - A match is merged "missing fields only": names and notes are never overwritten; emails and
 *   phones are added up to `EMAILS_MAX` / `PHONES_MAX`; job title, organisation and notes only
 *   when the person has none; labels become tags (optional, up to `TAGS_MAX`).
 * - The organisation is found by name (accents, case and punctuation ignored), else by the
 *   domain of one of the row's emails when an organisation owns it (never webmail), else it is
 *   created by name. No domain is ever added to an organisation by the import.
 */
import { tr } from "@/i18n/crm";
import { normaliseEmail, normalisePhone, WEBMAIL_DOMAINS } from "./normalise";
import { defaultPhoneCountry, phoneKeyIn } from "./phone";
import {
  CONTACT_NAME_MAX,
  EMAILS_MAX,
  JOB_TITLE_MAX,
  NOTES_MAX,
  ORG_NAME_MAX,
  PHONES_MAX,
  TAG_MAX,
  TAGS_MAX,
} from "./schema";

/** The largest file the import reads (the brief's limit; photos in a vCard count towards it). */
export const IMPORT_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** The most contacts one file may bring; the rest are counted and left out. */
export const IMPORT_ROWS_MAX = 2000;

export type ImportFormat = "google-csv" | "vcard";

/** One contact read from the file, tidied to what the tables accept. */
export interface ImportRow {
  /** Stable within one file: `r<n>` from the order in the file. */
  readonly key: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization: string | null;
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly notes: string | null;
  readonly tags: readonly string[];
  /** What was dropped or cut while reading it, in Portuguese, for the preview only. */
  readonly issues: readonly string[];
}

export type ParseResult =
  | {
      readonly ok: true;
      readonly format: ImportFormat;
      readonly rows: readonly ImportRow[];
      /** Contacts past `IMPORT_ROWS_MAX`, not read. */
      readonly overLimit: number;
      /** Entries with no name, email or phone at all. */
      readonly empty: number;
      /** Entries folded into an earlier one with the same email. */
      readonly duplicates: number;
    }
  | { readonly ok: false; readonly message: string };

/** What one entry of the file holds before it is tidied. */
interface RawCard {
  name: string;
  organization: string;
  title: string;
  emails: string[];
  phones: string[];
  notes: string;
  tags: string[];
}

const emptyCard = (): RawCard => ({
  name: "",
  organization: "",
  title: "",
  emails: [],
  phones: [],
  notes: "",
  tags: [],
});

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** `Tomas Vidal`, `TOMAS  conceicao` → `tomas conceicao`: accents, case and punctuation ignored. */
export function nameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export { phoneKey } from "./phone";

/* -------------------------------------------------------------------------- */
/* Google Contacts CSV                                                        */
/* -------------------------------------------------------------------------- */

/** RFC 4180: quoted fields, `""` inside quotes, commas and line breaks inside quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // A blank line is one empty field: not a row.
  return rows.filter((r) => !(r.length === 1 && r[0]!.trim() === ""));
}

/** Google writes several values in one cell joined by ` ::: `. */
const splitMulti = (cell: string | undefined): string[] =>
  (cell ?? "")
    .split(":::")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

/** Both header generations: the current export and the older "Given Name / Group Membership" one. */
function googleCards(table: string[][]): RawCard[] | null {
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => {
    for (const name of names) {
      const at = header.indexOf(name.toLowerCase());
      if (at >= 0) return at;
    }
    return -1;
  };
  const cols = (pattern: RegExp) => header.flatMap((h, index) => (pattern.test(h) ? [index] : []));

  const nameCol = col("Name");
  const first = col("First Name", "Given Name");
  const middle = col("Middle Name", "Additional Name");
  const last = col("Last Name", "Family Name");
  const nick = col("Nickname");
  const fileAs = col("File As");
  const org = col("Organization Name", "Organization 1 - Name");
  const title = col("Organization Title", "Organization 1 - Title");
  const notes = col("Notes");
  const labels = col("Labels", "Group Membership");
  const emailCols = cols(/^e-mail \d+ - value$/);
  const phoneCols = cols(/^phone \d+ - value$/);

  // Not a Google export (or not a contacts file at all).
  if (nameCol < 0 && first < 0 && last < 0 && emailCols.length === 0) return null;

  return table.slice(1).map((cells) => {
    const at = (index: number) => (index < 0 ? "" : (cells[index] ?? ""));
    const parts = [at(first), at(middle), at(last)].map(oneLine).filter(Boolean);
    return {
      name: oneLine(at(nameCol)) || parts.join(" ") || oneLine(at(nick)) || oneLine(at(fileAs)),
      organization: oneLine(at(org)),
      title: oneLine(at(title)),
      emails: emailCols.flatMap((index) => splitMulti(cells[index])),
      phones: phoneCols.flatMap((index) => splitMulti(cells[index])),
      notes: at(notes).trim(),
      // `* myContacts`, `* starred`: Google's own groups, not the owner's labels.
      tags: splitMulti(at(labels)).filter((label) => !label.startsWith("*")),
    };
  });
}

/* -------------------------------------------------------------------------- */
/* vCard 3.0 / 4.0 (and the quoted-printable of 2.1 exports)                  */
/* -------------------------------------------------------------------------- */

interface VProp {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
  readonly value: string;
}

/** Decode `=C3=A7` byte by byte, then as UTF-8 (or the card's charset), not char by char. */
function decodeQuotedPrintable(value: string, charset: string | undefined): string {
  const text = value.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const hex = text.slice(i + 1, i + 3);
    if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      // Plain characters of a QP line are ASCII; anything else is kept as its UTF-8 bytes.
      for (const byte of new TextEncoder().encode(ch)) bytes.push(byte);
    }
  }
  let label = (charset ?? "utf-8").toLowerCase();
  if (!["utf-8", "utf8", "iso-8859-1", "latin1", "windows-1252"].includes(label)) label = "utf-8";
  try {
    return new TextDecoder(label).decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
  }
}

/** `\n`, `\,`, `\;`, `\\` in a text value. */
const unescapeText = (value: string) =>
  value.replace(/\\([nN,;\\:])/g, (_, ch: string) => (ch === "n" || ch === "N" ? "\n" : ch));

/** Split on a separator that is not escaped (`N`, `ORG` on `;`; `CATEGORIES` on `,`). */
function splitUnescaped(value: string, separator: string): string[] {
  const out: string[] = [];
  let current = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === "\\" && i + 1 < value.length) {
      current += ch + value[i + 1]!;
      i += 1;
    } else if (ch === separator) {
      out.push(current);
      current = "";
    } else current += ch;
  }
  out.push(current);
  return out;
}

/** `item1.EMAIL;type=INTERNET;type=pref:tomas@fennimoor.example` → name, params, value. */
function parseLine(line: string): VProp | null {
  // The value starts at the first colon outside a quoted parameter value.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const [rawName = "", ...rawParams] = line.slice(0, colon).split(";");
  const name = rawName.replace(/^[^.]*\./, "").toUpperCase();
  const params: Record<string, string> = {};
  for (const param of rawParams) {
    const eq = param.indexOf("=");
    if (eq < 0) {
      // vCard 2.1 bare parameters: `;QUOTED-PRINTABLE`, `;WORK`.
      const bare = param.toUpperCase();
      if (bare === "QUOTED-PRINTABLE" || bare === "BASE64") params.ENCODING = bare;
      continue;
    }
    const key = param.slice(0, eq).toUpperCase();
    const value = param.slice(eq + 1).replace(/^"|"$/g, "");
    params[key] = params[key] ? `${params[key]},${value}` : value;
  }
  let value = line.slice(colon + 1);
  if ((params.ENCODING ?? "").toUpperCase() === "QUOTED-PRINTABLE") {
    value = decodeQuotedPrintable(value, params.CHARSET);
  }
  return { name, params, value };
}

/**
 * Logical lines: a line starting with a space or a tab continues the one before (folding); a
 * quoted-printable line ending in `=` continues on the next line whatever it starts with.
 */
function unfold(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const last = out.length - 1;
    const previous = last >= 0 ? out[last]! : "";
    // A quoted-printable soft break first: what follows it (a space included) is content. Only
    // the header (up to the first colon) is searched: a PHOTO block can be long.
    const header = previous.slice(0, Math.max(0, previous.indexOf(":")));
    if (last >= 0 && /QUOTED-PRINTABLE/i.test(header) && previous.endsWith("=")) {
      out[last] += `\n${line}`;
    } else if (last >= 0 && (line.startsWith(" ") || line.startsWith("\t"))) {
      out[last] += line.slice(1);
    } else out.push(line);
  }
  return out;
}

function vcardCards(text: string): RawCard[] {
  const cards: RawCard[] = [];
  let card: RawCard | null = null;
  let structuredName = "";
  for (const line of unfold(text)) {
    const trimmed = line.trim();
    if (/^BEGIN:VCARD$/i.test(trimmed)) {
      card = emptyCard();
      structuredName = "";
      continue;
    }
    if (/^END:VCARD$/i.test(trimmed)) {
      if (card !== null) {
        if (card.name.length === 0) card.name = structuredName;
        cards.push(card);
      }
      card = null;
      continue;
    }
    if (card === null || trimmed.length === 0) continue;
    const prop = parseLine(line);
    if (prop === null) continue;
    switch (prop.name) {
      case "FN":
        card.name = oneLine(unescapeText(prop.value));
        break;
      case "N": {
        // Family;Given;Additional;Prefix;Suffix → "Given Additional Family".
        const [family = "", given = "", additional = ""] = splitUnescaped(prop.value, ";").map(
          (part) => oneLine(unescapeText(part)),
        );
        structuredName = [given, additional, family].filter(Boolean).join(" ");
        break;
      }
      case "EMAIL":
        card.emails.push(unescapeText(prop.value).trim());
        break;
      case "TEL":
        // vCard 4.0 may write `tel:+351-912-345-678;ext=2`.
        card.phones.push(unescapeText(prop.value).replace(/^tel:/i, "").replace(/;.*$/, "").trim());
        break;
      case "ORG":
        card.organization = oneLine(unescapeText(splitUnescaped(prop.value, ";")[0] ?? ""));
        break;
      case "TITLE":
        card.title = oneLine(unescapeText(prop.value));
        break;
      case "NOTE":
        card.notes = unescapeText(prop.value).trim();
        break;
      case "CATEGORIES":
        card.tags.push(...splitUnescaped(prop.value, ",").map((tag) => oneLine(unescapeText(tag))));
        break;
      default:
        // PHOTO, ADR, BDAY, X-…: not kept.
        break;
    }
  }
  return cards;
}

/* -------------------------------------------------------------------------- */
/* Tidy, collapse, parse                                                      */
/* -------------------------------------------------------------------------- */

const cut = (text: string, max: number) =>
  text.length > max ? text.slice(0, max).trimEnd() : text;

/** A raw entry → a row the tables accept, or null when it has no name, email or phone at all. */
function tidy(raw: RawCard, key: string, keyOf: (phone: string) => string): ImportRow | null {
  const issues: string[] = [];

  const emails: string[] = [];
  for (const value of raw.emails) {
    const email = normaliseEmail(value);
    if (email === null)
      issues.push(tr("Email ignored (invalid): {value}", { value: cut(value, 60) }));
    else if (!emails.includes(email)) emails.push(email);
  }
  if (emails.length > EMAILS_MAX) {
    issues.push(
      tr("Emails over the limit of {EMAILS_MAX}: {value}", {
        value: emails.length - EMAILS_MAX,
        EMAILS_MAX,
      }),
    );
    emails.length = EMAILS_MAX;
  }

  const phones: string[] = [];
  const seenPhones = new Set<string>();
  for (const value of raw.phones) {
    const phone = normalisePhone(value);
    if (phone === null) {
      issues.push(tr("Phone ignored (invalid): {value}", { value: cut(value, 40) }));
      continue;
    }
    const pk = keyOf(phone);
    if (seenPhones.has(pk)) continue;
    seenPhones.add(pk);
    phones.push(phone);
  }
  if (phones.length > PHONES_MAX) {
    issues.push(
      tr("Phones over the limit of {PHONES_MAX}: {value}", {
        value: phones.length - PHONES_MAX,
        PHONES_MAX,
      }),
    );
    phones.length = PHONES_MAX;
  }

  const organization = raw.organization.length > 0 ? cut(raw.organization, ORG_NAME_MAX) : null;
  let name = raw.name || organization || emails[0] || phones[0] || "";
  if (name.length === 0) return null;
  if (name.length > CONTACT_NAME_MAX) {
    issues.push(tr("Name cut to {CONTACT_NAME_MAX} characters", { CONTACT_NAME_MAX }));
    name = cut(name, CONTACT_NAME_MAX);
  }

  let jobTitle = raw.title.length > 0 ? raw.title : null;
  if (jobTitle !== null && jobTitle.length > JOB_TITLE_MAX) {
    issues.push(tr("Job title cut to {JOB_TITLE_MAX} characters", { JOB_TITLE_MAX }));
    jobTitle = cut(jobTitle, JOB_TITLE_MAX);
  }

  let notes = raw.notes.length > 0 ? raw.notes : null;
  if (notes !== null && notes.length > NOTES_MAX) {
    issues.push(tr("Notes cut to {NOTES_MAX} characters", { NOTES_MAX }));
    notes = cut(notes, NOTES_MAX);
  }

  const tags = mergeTags([], raw.tags);
  if (tags.dropped > 0)
    issues.push(
      tr("{dropped} tag(s) over the limit of {TAGS_MAX}", { dropped: tags.dropped, TAGS_MAX }),
    );

  return {
    key,
    name,
    job_title: jobTitle,
    organization,
    emails,
    phones,
    notes,
    tags: tags.tags,
    issues,
  };
}

/**
 * `current` plus the new tags it lacks (case ignored), each cut to `TAG_MAX`, up to `TAGS_MAX`.
 * Returns how many did not fit.
 */
export function mergeTags(
  current: readonly string[],
  incoming: readonly string[],
): { tags: string[]; added: string[]; dropped: number } {
  const tags = [...current];
  const seen = new Set(current.map((tag) => tag.toLowerCase()));
  const added: string[] = [];
  let dropped = 0;
  for (const raw of incoming) {
    const tag = cut(oneLine(raw), TAG_MAX);
    if (tag.length === 0 || seen.has(tag.toLowerCase())) continue;
    if (tags.length >= TAGS_MAX) {
      dropped += 1;
      continue;
    }
    seen.add(tag.toLowerCase());
    tags.push(tag);
    added.push(tag);
  }
  return { tags, added, dropped };
}

/**
 * Entries of one file that share an email are one person (an export lists a merged contact twice,
 * or the same person under two labels): the later one is folded into the first, missing fields
 * only, as a match in the database would be.
 */
export function collapseDuplicates(
  rows: readonly ImportRow[],
  phoneCountry: string = defaultPhoneCountry(),
): {
  rows: ImportRow[];
  duplicates: number;
} {
  const keyOf = phoneKeyIn(phoneCountry);
  const out: ImportRow[] = [];
  const byEmail = new Map<string, number>();
  let duplicates = 0;
  for (const row of rows) {
    const at = row.emails.map((email) => byEmail.get(email)).find((i) => i !== undefined);
    if (at === undefined) {
      out.push(row);
      for (const email of row.emails) byEmail.set(email, out.length - 1);
      continue;
    }
    duplicates += 1;
    const kept = out[at]!;
    const emails = [...kept.emails];
    for (const email of row.emails) {
      if (!emails.includes(email) && emails.length < EMAILS_MAX) emails.push(email);
    }
    const phones = [...kept.phones];
    const keys = new Set(phones.map(keyOf));
    for (const phone of row.phones) {
      if (!keys.has(keyOf(phone)) && phones.length < PHONES_MAX) {
        keys.add(keyOf(phone));
        phones.push(phone);
      }
    }
    out[at] = {
      ...kept,
      job_title: kept.job_title ?? row.job_title,
      organization: kept.organization ?? row.organization,
      notes: kept.notes ?? row.notes,
      emails,
      phones,
      tags: mergeTags(kept.tags, row.tags).tags,
      issues: [...kept.issues, ...row.issues],
    };
    for (const email of emails) byEmail.set(email, at);
  }
  return { rows: out, duplicates };
}

/**
 * A Google CSV or a vCard file's text → tidy rows (at most `IMPORT_ROWS_MAX`). `phoneCountry` is the
 * calling code of numbers without one; the browser passes the page's, the server reads its own.
 */
export function parseContactsFile(
  text: string,
  phoneCountry: string = defaultPhoneCountry(),
): ParseResult {
  const body = text.replace(/^﻿/, "");
  if (body.trim().length === 0) return { ok: false, message: tr("The file is empty.") };

  let format: ImportFormat;
  let raw: RawCard[];
  if (/^\s*BEGIN:VCARD/i.test(body)) {
    format = "vcard";
    raw = vcardCards(body);
  } else {
    const cards = googleCards(parseCsv(body));
    if (cards === null) {
      return {
        ok: false,
        message: tr(
          "I do not recognize this file. Use the Google Contacts CSV export or a vCard (.vcf) file.",
        ),
      };
    }
    format = "google-csv";
    raw = cards;
  }

  const overLimit = Math.max(0, raw.length - IMPORT_ROWS_MAX);
  let empty = 0;
  const keyOf = phoneKeyIn(phoneCountry);
  const rows: ImportRow[] = [];
  raw.slice(0, IMPORT_ROWS_MAX).forEach((card, index) => {
    const row = tidy(card, `r${index + 1}`, keyOf);
    if (row === null) empty += 1;
    else rows.push(row);
  });
  const collapsed = collapseDuplicates(rows, phoneCountry);
  return {
    ok: true,
    format,
    rows: collapsed.rows,
    overLimit,
    empty,
    duplicates: collapsed.duplicates,
  };
}

/* -------------------------------------------------------------------------- */
/* The plan                                                                   */
/* -------------------------------------------------------------------------- */

/** What torrelume already has, as the plan needs it (no notes text: only whether there are notes). */
export interface SnapshotContact {
  readonly id: string;
  readonly name: string;
  readonly job_title: string | null;
  readonly organization_id: string | null;
  readonly has_notes: boolean;
  readonly phones: readonly string[];
  readonly emails: readonly string[];
  readonly tags: readonly string[];
  /** When the person was created (ISO): phone and name matches see only who the preview saw. */
  readonly created_at: string;
}

export interface SnapshotOrganization {
  readonly id: string;
  readonly name: string;
  readonly domains: readonly string[];
}

export interface ImportSnapshot {
  readonly contacts: readonly SnapshotContact[];
  readonly organizations: readonly SnapshotOrganization[];
}

export type OrgTarget =
  | {
      readonly kind: "existing";
      readonly id: string;
      readonly name: string;
      readonly by: "name" | "domain";
    }
  | { readonly kind: "new"; readonly name: string };

export type PlanAction = "create" | "merge" | "unchanged" | "conflict";

export interface PlanItem {
  readonly key: string;
  readonly row: ImportRow;
  readonly action: PlanAction;
  /** The person the row matched, and how. */
  readonly match: {
    readonly id: string;
    readonly name: string;
    readonly by: "email" | "phone" | "name";
  } | null;
  /** For `create`: everything; for `merge`: only what the person lacks. */
  readonly add: {
    readonly emails: readonly string[];
    readonly phones: readonly string[];
    readonly job_title: string | null;
    readonly organization: OrgTarget | null;
    readonly notes: string | null;
    readonly tags: readonly string[];
  };
  /** For `conflict`: the addresses and who has them. */
  readonly conflicts: readonly { readonly email: string; readonly owner: string }[];
}

export interface ImportPlan {
  readonly items: readonly PlanItem[];
  /** Organisation names the import would create (one per name, accents and case ignored). */
  readonly newOrganizations: readonly string[];
  readonly counts: Readonly<Record<PlanAction, number>>;
}

export interface PlanOptions {
  /** Keep Google labels / vCard CATEGORIES as tags. */
  readonly keepTags: boolean;
  /**
   * Phone and name matches see only people created up to this instant (`snapshotCutoff` of the
   * preview's read); `null`: nobody (there was nobody); absent: everyone. Without it, a row of a
   * later batch that shares a switchboard number with someone an earlier batch of the same run
   * created would be merged into them instead of created, depending on where the batch cut fell.
   * Email matches always see everyone (D2: an address has one owner).
   */
  readonly matchCutoff?: string | null;
  /** Calling code of the numbers without one; the instance's (server side) when absent. */
  readonly phoneCountry?: string;
}

/** The newest `created_at` in a read: the cutoff the preview's batches carry. */
export function snapshotCutoff(snapshot: ImportSnapshot): string | null {
  let newest: string | null = null;
  for (const contact of snapshot.contacts) {
    if (newest === null || Date.parse(contact.created_at) > Date.parse(newest)) {
      newest = contact.created_at;
    }
  }
  return newest;
}

const NO_ADD = {
  emails: [],
  phones: [],
  job_title: null,
  organization: null,
  notes: null,
  tags: [],
} as const;

/** Every decision the import makes, for the preview and (again, server side) for the write. */
export function planImport(
  rows: readonly ImportRow[],
  snapshot: ImportSnapshot,
  options: PlanOptions,
): ImportPlan {
  const emailOwner = new Map<string, SnapshotContact>();
  const phoneOwners = new Map<string, SnapshotContact[]>();
  const nameOwners = new Map<string, SnapshotContact[]>();
  const cutoff = options.matchCutoff;
  const keyOf = phoneKeyIn(options.phoneCountry ?? defaultPhoneCountry());
  const seenInPreview = (contact: SnapshotContact) =>
    cutoff === undefined ||
    (cutoff !== null && Date.parse(contact.created_at) <= Date.parse(cutoff));
  for (const contact of snapshot.contacts) {
    for (const email of contact.emails) emailOwner.set(email, contact);
    if (!seenInPreview(contact)) continue;
    for (const phone of contact.phones) {
      const list = phoneOwners.get(keyOf(phone)) ?? [];
      list.push(contact);
      phoneOwners.set(keyOf(phone), list);
    }
    const list = nameOwners.get(nameKey(contact.name)) ?? [];
    list.push(contact);
    nameOwners.set(nameKey(contact.name), list);
  }
  const orgByName = new Map<string, SnapshotOrganization>();
  const orgByDomain = new Map<string, SnapshotOrganization>();
  for (const org of snapshot.organizations) {
    orgByName.set(nameKey(org.name), org);
    for (const domain of org.domains) orgByDomain.set(domain, org);
  }
  const newOrgs = new Map<string, string>();

  const orgFor = (row: ImportRow): OrgTarget | null => {
    if (row.organization !== null) {
      const byName = orgByName.get(nameKey(row.organization));
      if (byName) return { kind: "existing", id: byName.id, name: byName.name, by: "name" };
    }
    for (const email of row.emails) {
      const domain = email.slice(email.lastIndexOf("@") + 1);
      if (WEBMAIL_DOMAINS.has(domain)) continue;
      const byDomain = orgByDomain.get(domain);
      if (byDomain) return { kind: "existing", id: byDomain.id, name: byDomain.name, by: "domain" };
    }
    if (row.organization === null || nameKey(row.organization).length === 0) return null;
    const known = newOrgs.get(nameKey(row.organization));
    return { kind: "new", name: known ?? row.organization };
  };

  const items: PlanItem[] = rows.map((row) => {
    const owners = new Map<string, SnapshotContact>();
    for (const email of row.emails) {
      const owner = emailOwner.get(email);
      if (owner) owners.set(owner.id, owner);
    }
    if (owners.size > 1) {
      return {
        key: row.key,
        row,
        action: "conflict",
        match: null,
        add: NO_ADD,
        conflicts: row.emails.flatMap((email) => {
          const owner = emailOwner.get(email);
          return owner ? [{ email, owner: owner.name }] : [];
        }),
      };
    }

    let match: PlanItem["match"] = null;
    let contact: SnapshotContact | undefined = [...owners.values()][0];
    if (contact) match = { id: contact.id, name: contact.name, by: "email" };
    if (!contact) {
      for (const phone of row.phones) {
        const list = phoneOwners.get(keyOf(phone));
        if (!list || list.length === 0) continue;
        // A shared number (a family landline): the one with the same name, else the first.
        contact = list.find((c) => nameKey(c.name) === nameKey(row.name)) ?? list[0]!;
        match = { id: contact.id, name: contact.name, by: "phone" };
        break;
      }
    }
    if (!contact && row.emails.length === 0 && row.phones.length === 0) {
      const list = nameOwners.get(nameKey(row.name));
      if (list && list.length > 0) {
        contact = list[0]!;
        match = { id: contact.id, name: contact.name, by: "name" };
      }
    }

    const org = orgFor(row);
    const tags = options.keepTags ? row.tags : [];

    if (!contact) {
      if (org?.kind === "new") newOrgs.set(nameKey(org.name), org.name);
      return {
        key: row.key,
        row,
        action: "create",
        match: null,
        add: {
          emails: row.emails,
          phones: row.phones,
          job_title: row.job_title,
          organization: org,
          notes: row.notes,
          tags: mergeTags([], tags).tags,
        },
        conflicts: [],
      };
    }

    // Missing fields only: nothing the owner wrote is replaced, nothing is moved from someone else.
    const emailRoom = Math.max(0, EMAILS_MAX - contact.emails.length);
    const emails = row.emails
      .filter((email) => !emailOwner.has(email) && !contact.emails.includes(email))
      .slice(0, emailRoom);
    const have = new Set(contact.phones.map(keyOf));
    const phoneRoom = Math.max(0, PHONES_MAX - contact.phones.length);
    const phones = row.phones.filter((phone) => !have.has(keyOf(phone))).slice(0, phoneRoom);
    const jobTitle = contact.job_title === null ? row.job_title : null;
    const organization = contact.organization_id === null ? org : null;
    const notes = contact.has_notes ? null : row.notes;
    const addedTags = mergeTags(contact.tags, tags).added;
    if (organization?.kind === "new") newOrgs.set(nameKey(organization.name), organization.name);

    const changes =
      emails.length + phones.length + addedTags.length > 0 ||
      jobTitle !== null ||
      organization !== null ||
      notes !== null;
    return {
      key: row.key,
      row,
      action: changes ? "merge" : "unchanged",
      match,
      add: changes
        ? { emails, phones, job_title: jobTitle, organization, notes, tags: addedTags }
        : NO_ADD,
      conflicts: [],
    };
  });

  const counts: Record<PlanAction, number> = { create: 0, merge: 0, unchanged: 0, conflict: 0 };
  for (const item of items) counts[item.action] += 1;
  return { items, newOrganizations: [...newOrgs.values()], counts };
}

/** One batch of the write: at most this many rows (and about 600 KB, under the 1 MB action limit). */
export const IMPORT_BATCH_MAX = 100;

/** The rows a batch carries: at most `max` rows and about `maxBytes` of JSON. */
export function batchRows<T>(
  rows: readonly T[],
  max = IMPORT_BATCH_MAX,
  maxBytes = 600_000,
): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const row of rows) {
    const bytes = JSON.stringify(row).length;
    if (current.length > 0 && (current.length >= max || size + bytes > maxBytes)) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(row);
    size += bytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
