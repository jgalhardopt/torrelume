"use server";

/**
 * The three writes the canvas performs: move a cloud, wire two clouds together,
 * cut the wire.
 *
 * Every action follows the same four steps, in this order:
 *   1. `getAdminUser()` — the authoritative gate (ADMIN_EMAIL **and** `profiles.role`).
 *      A `null` here is an unauthenticated/forbidden caller and returns an error envelope
 *      rather than throwing, because these are called from the browser and a thrown Server
 *      Action error reaches the client as an opaque digest.
 *   2. Zod — the arguments arrive from a client component, so they are untrusted input.
 *   3. The cookie-backed Supabase client, so the write is still subject to RLS (docs/01 §5).
 *      The admin check above is defence in depth, not the authorisation itself.
 *   4. `revalidatePath('/')` — the canvas page re-renders with the fresh snapshot, which
 *      `useLiveGraph` adopts as authoritative and which retires the optimistic position.
 *
 * The error shape mirrors the API envelope in docs/02 (`{ code, message, details? }`), so a
 * failed action and a failed fetch can be surfaced by the same toast.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { EDGE_LABEL_MAX, edgeStyleSchema, type EdgeStyle } from "@/components/canvas/edge-style";
import { edgeKindSchema, uuidSchema } from "@/lib/contracts/common";
import type { Json } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser, getPerson } from "@/lib/supabase/session";
import { dbErrorMessage } from "@/lib/db/error-message";

export type ActionErrorCode = "unauthorized" | "validation_failed" | "not_found" | "internal_error";

export type ActionError = {
  readonly code: ActionErrorCode;
  readonly message: string;
  readonly details?: unknown;
};

export type ActionResult =
  { readonly ok: true } | { readonly ok: false; readonly error: ActionError };

export type CreateEdgeResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const CANVAS_PATH = "/";

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionResult => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

const UNAUTHORIZED = tr("Admin session required.");

/** `{ fieldErrors }`, the same flattening `src/lib/auth/errors.ts` uses for HTTP 422. */
const flatten = (error: z.ZodError): { fieldErrors: Record<string, string[]> } => ({
  fieldErrors: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {}),
});

/**
 * React Flow works in unbounded canvas space, but a `double precision` column will happily
 * take `1e308` and make every subsequent `fitView` useless, so coordinates are bounded.
 */
const COORDINATE_LIMIT = 1_000_000;

const coordinateSchema = z.number().finite().min(-COORDINATE_LIMIT).max(COORDINATE_LIMIT);

const updatePositionSchema = z.object({
  id: uuidSchema,
  position: z.object({ x: coordinateSchema, y: coordinateSchema }),
});

const createEdgeSchema = z
  .object({
    source: uuidSchema,
    target: uuidSchema,
    kind: edgeKindSchema.default("relates_to"),
  })
  .refine((value) => value.source !== value.target, {
    // Mirrors `check (source_id <> target_id)` in docs/01 §3: catch it before the round trip.
    message: tr("A project cannot connect to itself."),
    path: ["target"],
  });

const deleteEdgeSchema = z.object({ id: uuidSchema });

/**
 * The editable half of an edge. `label` is nullable *and* optional, which are two
 * different requests: absent means "leave the text alone", `null` (or an empty string, normalised
 * below) means "this line has no text". Both have to be expressible or the editor could never
 * clear a label it had once set.
 */
const edgeLabelSchema = z.string().trim().max(EDGE_LABEL_MAX, tr("Text is too long."));

const edgePatchSchema = z
  .object({
    kind: edgeKindSchema.optional(),
    label: z.union([edgeLabelSchema, z.null()]).optional(),
    style: edgeStyleSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: tr("Nothing to update."),
  });

const updateEdgeSchema = z.object({ id: uuidSchema, patch: edgePatchSchema });

/* -------------------------------------------------------------------------- */
/* Per-node paint (docs/01 §9.11)                                             */
/* -------------------------------------------------------------------------- */

/**
 * `check (node_size is null or (node_size >= 120 and node_size <= 640))` — the same floor and
 * ceiling `<NodeResizer>` enforces in the browser (`PROJECT_NODE_MIN_SIZE` /
 * `PROJECT_NODE_MAX_SIZE` in `src/components/canvas/graph-to-flow.ts`). The numbers are repeated
 * rather than imported because every export of a `"use server"` module has to be an async
 * function, so this file cannot publish them and the canvas cannot import them from here.
 *
 * Rounded to whole pixels: a corner drag reports fractions, and `node_size` is a *size*, not a
 * measurement — 247.63 px and 248 px are the same node and only one of them survives a re-read
 * without re-triggering `pruneSizePending`.
 */
const NODE_SIZE_MIN = 120;
const NODE_SIZE_MAX = 640;

const nodeSizeSchema = z
  .number()
  .finite()
  .min(NODE_SIZE_MIN, tr("Project is too small."))
  .max(NODE_SIZE_MAX, tr("Project is too large."))
  .transform((value) => Math.round(value));

/**
 * `check (cover_opacity >= 0.10 and cover_opacity <= 1.00)` on a `numeric(3,2)` column: two
 * decimals, so the value rounded here is exactly the value the row stores and the slider never
 * previews something Postgres will quietly change underneath it (the argument `regions.ts` makes).
 */
const COVER_OPACITY_MIN = 0.1;
const COVER_OPACITY_MAX = 1;

const coverOpacitySchema = z
  .number()
  .finite()
  .min(COVER_OPACITY_MIN, tr("Opacity is too low."))
  .max(COVER_OPACITY_MAX, tr("Opacity is too high."))
  .transform((value) => Math.round(value * 100) / 100);

/**
 * `projects.status` carries `active | paused | archived`, but this action only ever writes the
 * two *live* values: archiving is `archiveProject` (it stamps `archived_at` in the same
 * statement), and letting a paint control write `archived` would be a way to hide a project
 * from the canvas without ever recording when.
 */
const nodeStatusSchema = z.enum(["active", "paused"]);

const updateNodeStyleSchema = z
  .object({
    id: uuidSchema,
    // Nullable *and* optional, two different requests: absent means "leave the size alone",
    // `null` means "back to the automatic size" (docs/03 §3).
    node_size: nodeSizeSchema.nullable().optional(),
    cover_opacity: coverOpacitySchema.optional(),
    status: nodeStatusSchema.optional(),
  })
  .refine(
    (value) =>
      value.node_size !== undefined ||
      value.cover_opacity !== undefined ||
      value.status !== undefined,
    { message: tr("Nothing to update."), path: ["node_size"] },
  );

export type ProjectNodeStyleInput = {
  /** `null` resets the cloud to the workload-driven size docs/03 §3 derives. */
  readonly node_size?: number | null;
  readonly cover_opacity?: number;
  readonly status?: "active" | "paused";
};

export type ProjectPosition = { readonly x: number; readonly y: number };

/**
 * Persist a cloud's position after a drag. The canvas already moved the node, so this is the
 * confirmation half of an optimistic update: `{ ok: false }` tells `CanvasView` to drop its
 * pending override and fall back to whatever the server last said.
 */
export async function updateProjectPosition(
  id: string,
  position: ProjectPosition,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updatePositionSchema.safeParse({ id, position });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid position."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update({
      position_x: parsed.data.position.x,
      position_y: parsed.data.position.y,
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  // RLS filters silently: zero rows back means the project is gone or not ours.
  if ((data ?? []).length === 0) return fail("not_found", tr("Project not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * The three per-node paint decisions on a project cloud, as one patch: the manual size
 * override, the cover opacity and active/paused (docs/01 §9.11).
 *
 * Split from `updateProjectPosition` for the reason `regions.ts` splits `updateRegion` from
 * `updateRegionBounds`: a size is written on every corner drag (debounced by `CanvasView`) while
 * the opacity and the status are deliberate edits made in a panel, and one function would let a
 * drag carry a stale status back to the row.
 *
 * An absent field is left alone; `node_size: null` is the one value that *means* something —
 * "stop overriding, go back to the workload-driven size".
 */
export async function updateProjectNodeStyle(
  id: string,
  patch: ProjectNodeStyleInput,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateNodeStyleSchema.safeParse({ id, ...patch });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid node style."), flatten(parsed.error));
  }

  const { node_size, cover_opacity, status } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update({
      ...(node_size === undefined ? {} : { node_size }),
      ...(cover_opacity === undefined ? {} : { cover_opacity }),
      ...(status === undefined ? {} : { status }),
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Project not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/** Wire two clouds together. `kind` defaults to `relates_to`, the column default in docs/01 §3. */
export async function createEdge(
  source: string,
  target: string,
  kind?: "depends_on" | "relates_to" | "blocks",
): Promise<CreateEdgeResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = createEdgeSchema.safeParse({
    source,
    target,
    ...(kind === undefined ? {} : { kind }),
  });
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        message: tr("Invalid connection."),
        details: flatten(parsed.error),
      },
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_edges")
    .insert({
      source_id: parsed.data.source,
      target_id: parsed.data.target,
      kind: parsed.data.kind,
    })
    .select("id")
    .maybeSingle();

  if (error !== null) {
    // Dropping the same wire twice hits `project_edges_unique`; the raw PostgREST
    // message tells the owner nothing. Same sentence `updateEdge` uses for the same collision.
    if (error.code === UNIQUE_VIOLATION) {
      return {
        ok: false,
        error: {
          code: "validation_failed",
          message: tr("A connection of this type already exists between these projects."),
        },
      };
    }
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(error) } };
  }
  if (data === null) {
    return { ok: false, error: { code: "not_found", message: tr("Project not found.") } };
  }

  revalidatePath(CANVAS_PATH);
  return { ok: true, id: data.id };
}

/** Remove one edge (the Delete key on a selected edge). */
export async function deleteEdge(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = deleteEdgeSchema.safeParse({ id });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid connection."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_edges")
    .delete()
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Connection not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * Edit one connective line: its type, its text, its appearance.
 *
 * The lines between projects are editable, with or without text. This
 * is the write behind `EdgeEditor`, and it is deliberately a **patch**: the editor sends only the
 * fields it touched, so two edits from two tabs do not clobber each other's untouched columns.
 *
 * Changing `kind` can collide with `project_edges_unique (source_id, target_id, kind)` — the same
 * two projects already wired that way. PostgREST reports that as `23505`, which as a raw message
 * ("duplicate key value violates unique constraint …") tells the owner nothing, so it is mapped
 * to the sentence that actually describes what happened.
 *
 * An empty or whitespace-only `label` is stored as `null`, not as `""`: "no text" has one
 * representation in the column, so `edgeLabelText` never has to ask twice.
 */
export async function updateEdge(
  id: string,
  patch: {
    readonly kind?: "depends_on" | "relates_to" | "blocks";
    readonly label?: string | null;
    readonly style?: EdgeStyle;
  },
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateEdgeSchema.safeParse({ id, patch });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid connection."), flatten(parsed.error));
  }

  const { kind, label, style } = parsed.data.patch;
  const values: {
    kind?: "depends_on" | "relates_to" | "blocks";
    label?: string | null;
    style?: Json;
  } = {};
  if (kind !== undefined) values.kind = kind;
  if (label !== undefined) values.label = label === null || label.length === 0 ? null : label;
  if (style !== undefined) values.style = style as Json;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_edges")
    .update(values)
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) {
    if (error.code === UNIQUE_VIOLATION) {
      return fail(
        "validation_failed",
        tr("A connection of this type already exists between these projects."),
      );
    }
    return fail("internal_error", dbErrorMessage(error));
  }
  // RLS filters silently: zero rows back means the edge is gone or not ours.
  if ((data ?? []).length === 0) return fail("not_found", tr("Connection not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Inbox + project CRUD                                                       */
/* -------------------------------------------------------------------------- */

export type CreateProjectResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const nameSchema = z.string().trim().min(1, tr("The name is required.")).max(200);

/** Same shape `slugify()` below produces, so a client-supplied slug is held to the same rule. */
const slugInputSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(80)
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    tr("Invalid slug. Use lowercase letters, numbers and hyphens."),
  );

const descriptionSchema = z.string().max(20_000);

const createProjectSchema = z.object({
  name: nameSchema,
  slug: slugInputSchema.optional(),
  // Maps to `context_md` ("what the project is", docs/01 §3) — the modal's free-text field.
  description: descriptionSchema.default(""),
  position: z.object({ x: coordinateSchema, y: coordinateSchema }),
});

export type CreateProjectInput = z.input<typeof createProjectSchema>;

/** ASCII, lowercase, hyphenated — the shape `slugInputSchema` also requires. */
function slugify(value: string): string {
  const base = value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return base.length === 0 ? "project" : base;
}

/** Postgres unique-violation code, surfaced by PostgREST as `error.code`. */
const UNIQUE_VIOLATION = "23505";
const SLUG_ATTEMPTS = 6;

/**
 * Create a project at a given canvas position. `slug` is taken from the client when given
 * (already validated by `slugInputSchema`); otherwise it is derived from `name`. Either way it
 * must be unique (`projects.slug unique`, docs/01 §3): a collision retries with a numeric
 * suffix (`-2`, `-3`, ...) instead of failing the request.
 */
export async function createProject(input: CreateProjectInput): Promise<CreateProjectResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = createProjectSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        message: tr("Invalid project."),
        details: flatten(parsed.error),
      },
    };
  }

  const supabase = await createClient();
  const base = parsed.data.slug ?? slugify(parsed.data.name);

  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;

    const { data, error } = await supabase
      .from("projects")
      .insert({
        name: parsed.data.name,
        slug: candidate,
        context_md: parsed.data.description,
        position_x: parsed.data.position.x,
        position_y: parsed.data.position.y,
      })
      .select("id")
      .maybeSingle();

    if (error === null) {
      if (data === null) {
        return {
          ok: false,
          error: { code: "internal_error", message: tr("Could not create the project.") },
        };
      }
      revalidatePath(CANVAS_PATH);
      return { ok: true, id: data.id };
    }

    if (error.code !== UNIQUE_VIOLATION) {
      return { ok: false, error: { code: "internal_error", message: dbErrorMessage(error) } };
    }
    // Slug taken — loop retries with the next numeric suffix.
  }

  return {
    ok: false,
    error: { code: "internal_error", message: tr("Could not generate a unique slug.") },
  };
}

/**
 * Archive a project. `docs/01` §3 defines both `status` and `archived_at` as archive markers
 * (`./loaders.ts` and `./reduce.ts` already require either), so both are written together.
 */
/**
 * Rename a project.
 *
 * Only `name` changes. The `slug` stays as it was created: agent keys, the MCP project list,
 * the Hermes skill and the guest links address projects by slug or id, and a rename must not
 * break any of them.
 */
export async function renameProject(id: string, name: string): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(id);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid project."));

  const parsedName = nameSchema.safeParse(name);
  if (!parsedName.success) {
    return fail("validation_failed", parsedName.error.issues[0]?.message ?? tr("Invalid name."));
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update({ name: parsedName.data })
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Project not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

export async function archiveProject(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update({ status: "archived", archived_at: new Date().toISOString() })
    .eq("id", parsed.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Project not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/** Restore an archived project: the inverse column write of `archiveProject`. */
export async function unarchiveProject(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update({ status: "active", archived_at: null })
    .eq("id", parsed.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Project not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

const fileTaskSchema = z.object({ taskId: uuidSchema, projectId: uuidSchema });

/** docs/01 §3 — `task_events.actor`: 'admin' for anything done from the torrelume UI. */
const ADMIN_ACTOR = "admin";

/**
 * File an unfiled inbox task into a project: `tasks.project_id` and `status` (`inbox` →
 * `todo`) move together, so a filed task never sits in the inbox status without a project or
 * vice versa. Only a task currently in `inbox` is eligible — a task already in a project (or
 * mid-flight) is left alone and reported as `not_found`, the same "zero rows back" convention
 * every other write in this module uses for an RLS-hidden or already-moved row.
 */
export async function fileTaskIntoProject(
  taskId: string,
  projectId: string,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = fileTaskSchema.safeParse({ taskId, projectId });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid task or project."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tasks")
    .update({ project_id: parsed.data.projectId, status: "todo" })
    .eq("id", parsed.data.taskId)
    .eq("status", "inbox")
    .is("deleted_at", null)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) {
    return fail("not_found", tr("Task not found in triage."));
  }

  // Mirrors `recordEvent` in `src/actions/tasks.ts`: a failed event must not fail a mutation
  // that already committed, so it is reported and swallowed rather than returned as an error.
  const { error: eventError } = await supabase.from("task_events").insert({
    task_id: parsed.data.taskId,
    type: "update",
    actor: ADMIN_ACTOR,
    payload: {
      via: "ui",
      fields: ["project_id", "status"],
      project_id: parsed.data.projectId,
    } as Json,
  });
  if (eventError !== null) {
    console.error(`torrelume projects: task_events insert failed — ${eventError.message}`);
  }

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}
