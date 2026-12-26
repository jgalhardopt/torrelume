/**
 * ADR-0027 D3 — the words for the fixed vocabularies of migration 103, in one place so the
 * form, the timeline and the tests never disagree. The database speaks English.
 */

import { tr } from "@/i18n/crm";
export const INTERACTION_KINDS = ["call", "meeting", "message", "visit", "email"] as const;
export type InteractionKind = (typeof INTERACTION_KINDS)[number];

/** What the owner logs by hand in 17.2; `email` arrives from Correio. */
export const LOGGABLE_KINDS = ["call", "meeting", "message", "visit"] as const;
export type LoggableKind = (typeof LOGGABLE_KINDS)[number];

export const KIND_LABEL: Readonly<Record<InteractionKind, string>> = {
  call: tr("Call", undefined, "noun"),
  meeting: tr("Meeting"),
  message: tr("Message"),
  visit: tr("Visit"),
  email: "Email",
};

export const DIRECTIONS = ["out", "in"] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** Per kind, because "feita / recebida" fits a call and "enviada / recebida" a message. */
export const DIRECTION_LABEL: Readonly<
  Record<"call" | "message" | "email", Record<Direction, string>>
> = {
  call: { out: tr("Made"), in: tr("Received") },
  message: { out: tr("Sent"), in: tr("Received") },
  email: { out: tr("Sent", undefined, "email"), in: tr("Received", undefined, "email") },
};

export const CALL_OUTCOMES = [
  "connected",
  "no_answer",
  "voicemail",
  "busy",
  "wrong_number",
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export const OUTCOME_LABEL: Readonly<Record<CallOutcome, string>> = {
  connected: tr("Answered"),
  no_answer: tr("No answer"),
  voicemail: "Voicemail",
  busy: tr("Busy"),
  wrong_number: tr("Wrong number"),
};

/** Which fields a kind has (mirrors the table checks `interactions_*_by_kind`). */
export const kindHasDirection = (kind: InteractionKind): boolean =>
  kind === "call" || kind === "message" || kind === "email";
export const kindHasDuration = (kind: InteractionKind): boolean =>
  kind === "call" || kind === "meeting" || kind === "visit";

/**
 * Roles offered for a person in a project (ADR-0027 D3, as amended): free text 1–40, these are
 * the suggestions the field lists, in the instance's language. The first is the default.
 */
export const ROLE_SUGGESTIONS: readonly [string, ...string[]] = [
  tr("client"),
  tr("decision maker"),
  tr("supplier"),
  tr("technician"),
  tr("accountant"),
  tr("partner"),
  tr("other"),
];

export const ORG_KINDS = ["client", "supplier", "partner", "public_body", "other"] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

export const ORG_KIND_LABEL: Readonly<Record<OrgKind, string>> = {
  client: tr("Client"),
  supplier: tr("Supplier"),
  partner: tr("Partner"),
  public_body: tr("Public body"),
  other: tr("Other"),
};
