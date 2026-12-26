/**
 * ADR-0027 — what the browser may send for people and conversations. Every bound
 * mirrors a check of migration 103; inputs are normalised (`./normalise`) before they are checked,
 * so the owner never meets a database refusal for writing an address in capitals.
 *
 * Fixed by the server, never accepted here (as notes fix their author): `created_by` (`owner`),
 * `ai_summary_md` (Atlas's column, D5), `source` beyond `text` / `voice`, and the mail columns
 * (an email arrives from Correio).
 */
import { tr } from "@/i18n/crm";
import { z } from "zod";

import { isoDatetimeSchema, uuidSchema } from "@/lib/contracts/common";

import { aiSummarySchema } from "./ai-summary";
import {
  CALL_OUTCOMES,
  DIRECTIONS,
  kindHasDirection,
  kindHasDuration,
  LOGGABLE_KINDS,
  ORG_KINDS,
  ROLE_SUGGESTIONS,
} from "./labels";
import {
  normaliseDomain,
  normaliseEmail,
  normalisePhone,
  normaliseTaxId,
  WEBMAIL_DOMAINS,
} from "./normalise";

export const CONTACT_NAME_MAX = 120;
export const JOB_TITLE_MAX = 120;
export const ROLE_MAX = 40;
export const SUMMARY_MAX = 4000;
/** An iPhone call transcript: about an hour of talk, far under the 1 MB action body. */
export const TRANSCRIPT_MAX = 100_000;
export const SUBJECT_MAX = 200;
export const NEXT_STEP_MAX = 500;
export const PHONES_MAX = 5;
export const EMAILS_MAX = 5;
export const NOTES_MAX = 8000;
export const TAGS_MAX = 20;
export const TAG_MAX = 40;
export const ORG_NAME_MAX = 160;
export const WEBSITE_MAX = 300;

const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim().length === 0 ? undefined : value;

export const contactNameSchema = z
  .string()
  .trim()
  .min(1, tr("Name is required."))
  .max(CONTACT_NAME_MAX, tr("Name is too long."));

export const jobTitleSchema = z.preprocess(
  blankToUndefined,
  z.string().trim().max(JOB_TITLE_MAX, tr("Job title is too long.")).optional(),
);

export const roleSchema = z
  .string()
  .trim()
  .min(1, tr("Enter the role in the project."))
  .max(ROLE_MAX, tr("Role is too long."));

/** One address, tidied; refused with a message when it cannot be one. */
export const emailSchema = z.string().transform((raw, ctx) => {
  const value = normaliseEmail(raw);
  if (value === null) {
    ctx.addIssue({
      code: "custom",
      message: tr("Invalid email: {value}", { value: raw.trim().slice(0, 80) }),
    });
    return z.NEVER;
  }
  return value;
});

export const phoneSchema = z.string().transform((raw, ctx) => {
  const value = normalisePhone(raw);
  if (value === null) {
    ctx.addIssue({
      code: "custom",
      message: tr("Invalid phone: {value}", { value: raw.trim().slice(0, 40) }),
    });
    return z.NEVER;
  }
  return value;
});

/** A list from the form: blanks dropped, each tidied, duplicates (after tidying) dropped. */
const dropBlanks = (list: string[]) => list.filter((value) => value.trim().length > 0);
const dedupe = (list: string[]) => [...new Set(list)];

export const emailsSchema = z
  .array(z.string())
  .transform(dropBlanks)
  .pipe(z.array(emailSchema).max(EMAILS_MAX, tr("At most {EMAILS_MAX} emails.", { EMAILS_MAX })))
  .transform(dedupe);

export const phonesSchema = z
  .array(z.string())
  .transform(dropBlanks)
  .pipe(z.array(phoneSchema).max(PHONES_MAX, tr("At most {PHONES_MAX} phones.", { PHONES_MAX })))
  .transform(dedupe);

/** "Nova pessoa" from a project's Pessoas section: the person and their place in the project. */
export const newProjectContactSchema = z.object({
  project_id: uuidSchema,
  name: contactNameSchema,
  job_title: jobTitleSchema,
  emails: emailsSchema.default([]),
  phones: phonesSchema.default([]),
  role: roleSchema.default(ROLE_SUGGESTIONS[0]),
  is_primary: z.boolean().default(false),
});
export type NewProjectContactInput = z.input<typeof newProjectContactSchema>;

/** Tags on a person or an organisation: trimmed, blanks and repeats (any case) dropped, ≤ 20. */
export const tagsSchema = z
  .array(z.string())
  .transform((list) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
      const tag = raw.trim().replace(/\s+/g, " ");
      const key = tag.toLowerCase();
      if (tag.length === 0 || seen.has(key)) continue;
      seen.add(key);
      out.push(tag);
    }
    return out;
  })
  .pipe(
    z
      .array(z.string().max(TAG_MAX, tr("Each tag has at most {TAG_MAX} characters.", { TAG_MAX })))
      .max(TAGS_MAX, tr("At most {TAGS_MAX} tags.", { TAGS_MAX })),
  );

/** Notes (`notes_md`, ≤ 8000): an emptied field is a null column. */
const nullableNotes = z.preprocess(
  (value) => (typeof value === "string" && value.trim().length === 0 ? null : value),
  z.string().trim().max(NOTES_MAX, tr("Notes are too long.")).nullable().optional(),
);

/**
 * A new person from `/contactos` (no project) or from an organisation's page. The same
 * fields as a project's "Nova pessoa", plus the organisation, notes and tags.
 */
export const newContactSchema = z.object({
  name: contactNameSchema,
  job_title: jobTitleSchema,
  organization_id: uuidSchema.nullable().default(null),
  emails: emailsSchema.default([]),
  phones: phonesSchema.default([]),
  notes_md: z.preprocess(
    blankToUndefined,
    z.string().trim().max(NOTES_MAX, tr("Notes are too long.")).optional(),
  ),
  tags: tagsSchema.default([]),
});
export type NewContactInput = z.input<typeof newContactSchema>;

/**
 * A patch on a person: absent fields are left alone; `emails` / `phones` / `tags` replace the
 * lists. The organisation may be null, which takes them out of it.
 */
export const contactPatchSchema = z
  .object({
    name: contactNameSchema.optional(),
    job_title: z.preprocess(
      (value) => (typeof value === "string" && value.trim().length === 0 ? null : value),
      z.string().trim().max(JOB_TITLE_MAX, tr("Job title is too long.")).nullable().optional(),
    ),
    emails: emailsSchema.optional(),
    phones: phonesSchema.optional(),
    organization_id: uuidSchema.nullable().optional(),
    notes_md: nullableNotes,
    tags: tagsSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: tr("Nothing to change."),
  });
export type ContactPatchInput = z.input<typeof contactPatchSchema>;

export const linkContactSchema = z.object({
  project_id: uuidSchema,
  contact_id: uuidSchema,
  role: roleSchema.default(ROLE_SUGGESTIONS[0]),
  is_primary: z.boolean().default(false),
});
export type LinkContactInput = z.input<typeof linkContactSchema>;

export const projectContactPatchSchema = z
  .object({ role: roleSchema.optional(), is_primary: z.boolean().optional() })
  .refine((patch) => patch.role !== undefined || patch.is_primary !== undefined, {
    message: tr("Nothing to change."),
  });

const optionalText = (max: number, tooLong: string) =>
  z.preprocess(blankToUndefined, z.string().trim().max(max, tooLong).optional());

/** `YYYY-MM-DD` (the `date` column). */
export const dueDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, tr("Invalid date."));

/**
 * "Registar chamada" (and the other kinds the owner logs by hand). The kind-specific rules are the
 * table's (`interactions_direction_by_kind`, `…_outcome_calls_only`, `…_duration_by_kind`,
 * `…_due_needs_step`); a field a kind does not have is dropped rather than refused, so switching
 * the kind in the form never leaves a stale value behind that the database would reject.
 */
export const logInteractionSchema = z
  .object({
    kind: z.enum(LOGGABLE_KINDS),
    direction: z.enum(DIRECTIONS).optional(),
    occurred_at: isoDatetimeSchema.optional(),
    duration_min: z.number().int().min(0).max(1440, tr("At most 24 hours.")).optional(),
    outcome: z.enum(CALL_OUTCOMES).optional(),
    subject: optionalText(SUBJECT_MAX, tr("Subject is too long.")),
    summary_md: optionalText(SUMMARY_MAX, tr("Summary is too long.")),
    next_step: optionalText(NEXT_STEP_MAX, tr("Next step is too long.")),
    next_step_due: z.preprocess(blankToUndefined, dueDateSchema.optional()),
    project_id: uuidSchema.nullable().default(null),
    /** "Como correu?" on an agenda event: the meeting is linked to it. */
    calendar_event_id: uuidSchema.nullable().default(null),
    contact_ids: z.array(uuidSchema).max(20).default([]),
    source: z.enum(["text", "voice"]).default("text"),
    /** Turn the next step into a task of the project, due on `next_step_due`. */
    create_follow_up: z.boolean().default(false),
  })
  .transform((value) => ({
    ...value,
    direction: kindHasDirection(value.kind) ? value.direction : undefined,
    outcome: value.kind === "call" ? value.outcome : undefined,
    duration_min: kindHasDuration(value.kind) ? value.duration_min : undefined,
    contact_ids: [...new Set(value.contact_ids)],
  }))
  .superRefine((value, ctx) => {
    if (kindHasDirection(value.kind) && value.direction === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["direction"],
        message: tr("Say whether it was made or received."),
      });
    }
    if (value.next_step_due !== undefined && value.next_step === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["next_step"],
        message: tr("A date needs a next step."),
      });
    }
    if (value.create_follow_up && (value.next_step === undefined || value.project_id === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["create_follow_up"],
        message: tr("The follow-up task needs a project and a next step."),
      });
    }
  });
export type LogInteractionInput = z.input<typeof logInteractionSchema>;
export type LogInteractionData = z.output<typeof logInteractionSchema>;

export interface InteractionPatch {
  occurred_at?: string;
  duration_min?: number | null;
  outcome?: (typeof CALL_OUTCOMES)[number] | null;
  subject?: string | null;
  summary_md?: string | null;
  next_step?: string | null;
  next_step_due?: string | null;
}

/** Editing a logged conversation: the text fields, the outcome, the time. */
export const interactionPatchSchema = z
  .object({
    occurred_at: isoDatetimeSchema.optional(),
    duration_min: z.number().int().min(0).max(1440).nullable().optional(),
    outcome: z.enum(CALL_OUTCOMES).nullable().optional(),
    subject: z.string().trim().max(SUBJECT_MAX).nullable().optional(),
    summary_md: z.string().trim().max(SUMMARY_MAX).nullable().optional(),
    next_step: z.string().trim().max(NEXT_STEP_MAX).nullable().optional(),
    next_step_due: dueDateSchema.nullable().optional(),
  })
  .transform((patch): InteractionPatch => {
    // An emptied text field is a null column (the checks refuse empty strings).
    const blank = (value: string | null | undefined) =>
      value === undefined ? undefined : value === null || value.length === 0 ? null : value;
    const out: InteractionPatch = {};
    if (patch.occurred_at !== undefined) out.occurred_at = patch.occurred_at;
    if (patch.duration_min !== undefined) out.duration_min = patch.duration_min;
    if (patch.outcome !== undefined) out.outcome = patch.outcome;
    for (const key of ["subject", "summary_md", "next_step", "next_step_due"] as const) {
      const value = blank(patch[key]);
      if (value !== undefined) out[key] = value;
    }
    return out;
  })
  .refine((patch) => Object.keys(patch).length > 0, { message: tr("Nothing to change.") });

/* -------------------------------------------------------------------------- */
/* Organisations                                                              */
/* -------------------------------------------------------------------------- */

const blankToNull = (value: unknown) =>
  typeof value === "string" && value.trim().length === 0 ? null : value;

export const orgNameSchema = z
  .string()
  .trim()
  .min(1, tr("Name is required."))
  .max(ORG_NAME_MAX, tr("Name is too long."));

/** `PT 509 999 990` → `PT509999990`; blank is no NIF. */
const taxIdSchema = z.preprocess(
  blankToNull,
  z
    .string()
    .transform((raw, ctx) => {
      const value = normaliseTaxId(raw);
      if (value === null) {
        ctx.addIssue({
          code: "custom",
          message: tr("Invalid tax ID (5 to 20 letters or digits)."),
        });
        return z.NEVER;
      }
      return value;
    })
    .nullable(),
);

/** A bare `fennimoor.example` gets `https://` (the column wants a scheme); blank is no site. */
const websiteSchema = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .transform((raw, ctx) => {
      const value = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      if (
        value.length > WEBSITE_MAX ||
        /\s/.test(value) ||
        !/^https?:\/\/[^/.]+\.[^/]+/i.test(value)
      ) {
        ctx.addIssue({ code: "custom", message: tr("Invalid website.") });
        return z.NEVER;
      }
      return value.replace(/^HTTPS?:\/\//i, (scheme) => scheme.toLowerCase());
    })
    .nullable(),
);

const orgPhoneSchema = z.preprocess(blankToNull, phoneSchema.nullable());

export const organizationInputSchema = z.object({
  name: orgNameSchema,
  kind: z.enum(ORG_KINDS).default("client"),
  tax_id: taxIdSchema.optional(),
  website: websiteSchema.optional(),
  phone: orgPhoneSchema.optional(),
  notes_md: nullableNotes,
  tags: tagsSchema.default([]),
});
export type OrganizationInput = z.input<typeof organizationInputSchema>;

/** A patch on an organisation: absent fields are left alone; blank text clears the column. */
export const organizationPatchSchema = z
  .object({
    name: orgNameSchema.optional(),
    kind: z.enum(ORG_KINDS).optional(),
    tax_id: taxIdSchema.optional(),
    website: websiteSchema.optional(),
    phone: orgPhoneSchema.optional(),
    notes_md: nullableNotes,
    tags: tagsSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: tr("Nothing to change."),
  });
export type OrganizationPatchInput = z.input<typeof organizationPatchSchema>;

/**
 * An organisation's email domain (ADR-0027 D2): `https://www.Fennimoor.example/`,
 * `@fennimoor.example` or an address become `fennimoor.example`; webmail domains are refused (they
 * identify nobody), as the table does.
 */
export const domainSchema = z.string().transform((raw, ctx) => {
  const value = normaliseDomain(raw);
  if (value === null) {
    ctx.addIssue({
      code: "custom",
      message: tr("Invalid domain: {value}", { value: raw.trim().slice(0, 80) }),
    });
    return z.NEVER;
  }
  if (WEBMAIL_DOMAINS.has(value)) {
    ctx.addIssue({
      code: "custom",
      message: tr("{value} is a webmail domain: it does not identify an organization.", { value }),
    });
    return z.NEVER;
  }
  return value;
});

/* -------------------------------------------------------------------------- */
/* A call logged from an iPhone transcript                                    */
/* -------------------------------------------------------------------------- */

export const transcriptTextSchema = z
  .string()
  .trim()
  .min(1, tr("Paste the transcript."))
  .max(
    TRANSCRIPT_MAX,
    tr("The transcript is over {TRANSCRIPT_MAX} characters.", { TRANSCRIPT_MAX }),
  );

/**
 * "Colar transcrição": the call, its four-part summary (D5) and, only when the owner ticks it, the
 * transcript to keep. `summary_by` says who wrote the parts: `ai` (the model, maybe corrected by
 * the owner) goes to `ai_summary_md`, `owner` (no model, or he wrote them himself) to `summary_md`.
 * `source = 'transcript'` and `created_by = 'owner'` are the server's, never sent.
 */
export const transcriptCallSchema = z
  .object({
    direction: z.enum(DIRECTIONS),
    occurred_at: isoDatetimeSchema,
    duration_min: z.number().int().min(0).max(1440, tr("At most 24 hours.")).optional(),
    project_id: uuidSchema.nullable().default(null),
    contact_ids: z.array(uuidSchema).min(1, tr("Choose who the call was with.")).max(20),
    summary: aiSummarySchema,
    summary_by: z.enum(["ai", "owner"]),
    next_step_due: z.preprocess(blankToUndefined, dueDateSchema.optional()),
    keep_transcript: z.boolean().default(false),
    transcript: z.preprocess(blankToUndefined, transcriptTextSchema.optional()),
  })
  .transform((value) => ({ ...value, contact_ids: [...new Set(value.contact_ids)] }))
  .superRefine((value, ctx) => {
    if (value.keep_transcript && value.transcript === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["transcript"],
        message: tr("To save the transcript, paste it first."),
      });
    }
    if (value.next_step_due !== undefined && value.summary.proximo_passo === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["next_step_due"],
        message: tr("A date needs a next step."),
      });
    }
  });
export type TranscriptCallInput = z.input<typeof transcriptCallSchema>;
