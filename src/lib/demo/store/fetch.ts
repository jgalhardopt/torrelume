/**
 * The demo sandbox's Supabase: answers the REST, RPC, Auth and Storage calls of supabase-js from
 * memory. Server code reaches it through `src/lib/supabase/transport.ts`, the browser through
 * `/api/demo/supabase`. Nothing here opens a connection.
 */
import { readCappedBody } from "../../security/read-body";
import { DEMO_SERVICE_KEY, MAX_BODY_BYTES } from "../constants";
import { DEMO_SUPABASE_URL } from "../flag";
import { DEMO_REFUSED_CODE, DemoRefused, isDemoRefused } from "../refusal";
import { markRefused } from "../refused-cookie";
import { demoPersonEmail } from "../see-as";
import { personId } from "../seed/studio";
import { DEMO_ACCESS_TOKEN, demoUser } from "../session";
import { requestContext, visitorUserId, type VisitorContext } from "../visitor";
import { demoStore } from "./global";
import { parseSelect } from "./parse";
import { parseQuery, projection, runQuery, type RowSource } from "./query";
import { runRpc } from "./rpc";
import { PersonRules } from "./rules";
import type { SandboxStore } from "./sandbox";
import { PERSON_RPCS, REFUSED_RPCS, SUPPORTED_RPCS, type SupportedRpc } from "./schema";
import { StoreError, unsupported, type Json, type Row } from "./types";
import { accessOf, deleteRows, insertRows, updateRows } from "./write";
import { Work } from "./work";

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

export type DemoRequestOptions = {
  readonly store: SandboxStore;
  readonly context: VisitorContext;
  readonly now?: number;
};

/** The transport of every server-side supabase-js client in a demo build. */
export async function demoFetch(input: FetchInput, init?: FetchInit): Promise<Response> {
  const now = Date.now();
  const context = await requestContext(now);
  const request = new Request(input, init);
  const response = await handleDemoRequest(request, { store: demoStore(), context, now });
  if (response.headers.has(REFUSED_HEADER)) await markRefused();
  return response;
}

/** On a refused answer, so the caller can tell it from an ordinary error without reading it. */
export const REFUSED_HEADER = "x-demo-refused";

export async function handleDemoRequest(
  request: Request,
  options: DemoRequestOptions,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (url.origin !== DEMO_SUPABASE_URL) throw unsupported(`the origin ${url.origin}`);
    const body = await readBody(request);
    const [, service, version, ...rest] = url.pathname.split("/").map(decodeURIComponent);
    if (version !== "v1") throw unsupported(`the path ${url.pathname.slice(0, 80)}`);
    if (service === "auth") return auth(request, rest, options);
    if (!isSignedIn(request)) {
      throw new StoreError(401, "42501", "demo store: no demo session on this request");
    }
    if (service === "rest") return restRequest(request, url, rest, body, options);
    if (service === "storage") return storage(request, rest, body);
    throw unsupported(`the service "${String(service).slice(0, 40)}"`);
  } catch (error) {
    return failure(error);
  }
}

async function readBody(request: Request): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const text = await readCappedBody(request, MAX_BODY_BYTES);
  if (text === "too_large") throw new DemoRefused("too_long");
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // An upload. Nothing that takes one is allowed in the demo.
    return undefined;
  }
}

function failure(error: unknown): Response {
  if (isDemoRefused(error)) {
    return Response.json(
      { code: DEMO_REFUSED_CODE, message: error.message, details: null, hint: null },
      { status: 403, headers: { [REFUSED_HEADER]: error.reason } },
    );
  }
  if (error instanceof StoreError) {
    // Table, column and operator names only: what a visitor typed is never part of a message.
    if (error.options.fault === true) console.error(`demo store: ${error.code} ${error.message}`);
    return Response.json(
      {
        code: error.code,
        message: error.message,
        details: error.options.details ?? null,
        hint: null,
      },
      { status: error.status },
    );
  }
  console.error("demo store: unexpected failure", error);
  return Response.json(
    { code: "XX000", message: "demo store: internal error", details: null, hint: null },
    { status: 500 },
  );
}

/** Says in the server's log what visitors reach for: a table or function name, never their text. */
function refused(what: string): DemoRefused {
  console.info(`demo: refused ${what}`);
  return new DemoRefused();
}

const bearer = (request: Request): string =>
  /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";

const isSignedIn = (request: Request): boolean =>
  [DEMO_ACCESS_TOKEN, DEMO_SERVICE_KEY].includes(bearer(request));

/* ---------------------------------------- auth ---------------------------------------- */

function auth(request: Request, path: string[], { context }: DemoRequestOptions): Response {
  if (path[0] === "user" && request.method === "GET") {
    if (bearer(request) !== DEMO_ACCESS_TOKEN) {
      return Response.json(
        { code: 401, error_code: "no_session", msg: "no session" },
        { status: 401 },
      );
    }
    const as = context.as ?? null;
    return Response.json(
      as === null
        ? demoUser(visitorUserId(context.visitor))
        : demoUser(personId(as), demoPersonEmail(as)),
    );
  }
  if (path[0] === "logout") return new Response(null, { status: 204 });
  // Sign-in codes, password changes, token refreshes: there is nobody to sign in.
  return Response.json(
    { code: 403, error_code: "demo", msg: new DemoRefused().message },
    { status: 403, headers: { [REFUSED_HEADER]: "feature" } },
  );
}

/* ---------------------------------------- rest ---------------------------------------- */

const READ_METHODS = new Set(["GET", "HEAD"]);

function restRequest(
  request: Request,
  url: URL,
  path: string[],
  body: unknown,
  { store, context, now = Date.now() }: DemoRequestOptions,
): Response {
  const existing = store.find(context.visitor);
  const baseline = existing?.baseline ?? store.baseline(context.visitor);
  const userId = visitorUserId(context.visitor);
  let sandbox = existing;
  const work = new Work();
  // The visitor is the one admin of their own demo; the four colleagues are the same for everybody.
  const profiles = (baseline.tables.profiles ?? []).map((row) =>
    row.role === "admin" ? { ...row, id: userId } : row,
  );
  /** Every row: what the owner reads, and the server with its own key. */
  const all: RowSource = (table) =>
    table === "profiles" ? profiles : (sandbox?.rows(table) ?? baseline.tables[table] ?? []);
  // "See as": the visitor's session answers as the colleague they chose. The service key reads everything, as
  // the service role does in a real database.
  const as = bearer(request) === DEMO_ACCESS_TOKEN ? (context.as ?? null) : null;
  const rules = as === null ? undefined : new PersonRules(personId(as), all, now, work);
  const source: RowSource = rules === undefined ? all : (table) => rules.visible(table);
  const open = () => (sandbox ??= store.open(context.visitor, context.ip));

  if (path[0] === "rpc") {
    const name = path[1] ?? "";
    if (REFUSED_RPCS.has(name)) throw refused(`function ${name}`);
    if (!(SUPPORTED_RPCS as readonly string[]).includes(name)) {
      throw unsupported(`the function "${name.slice(0, 60)}"`);
    }
    if (rules !== undefined && !PERSON_RPCS.has(name as SupportedRpc)) {
      throw new StoreError(403, "42501", `permission denied for function ${name}`);
    }
    const args = request.method === "GET" ? Object.fromEntries(url.searchParams) : (body ?? {});
    return Response.json(
      runRpc(name as SupportedRpc, args as Record<string, Json>, {
        source,
        all,
        sandbox: open,
        now,
        work,
        ...(rules === undefined ? {} : { rules }),
      }),
    );
  }

  const table = path[0] ?? "";
  if (path.length !== 1) throw unsupported(`the path ${url.pathname.slice(0, 80)}`);
  const access = accessOf(table);
  const query = parseQuery(url.searchParams);

  if (READ_METHODS.has(request.method)) {
    return respond(
      request,
      200,
      runQuery(table, ranged(request, query), source, work),
      query.offset,
    );
  }

  if (access === "ignored") return new Response(null, { status: 204 });
  if (access !== "sandbox") throw refused(`${request.method} ${table}`);
  const prefer = request.headers.get("prefer") ?? "";
  let written: readonly Row[];
  switch (request.method) {
    case "POST": {
      const conflict = url.searchParams.get("on_conflict");
      const resolution = prefer.includes("resolution=merge-duplicates")
        ? "merge"
        : prefer.includes("resolution=ignore-duplicates")
          ? "ignore"
          : undefined;
      written = insertRows(
        open(),
        table,
        Array.isArray(body) ? body : [body],
        {
          ...(conflict === null ? {} : { onConflict: conflict.split(",") }),
          ...(resolution === undefined ? {} : { resolution }),
        },
        now,
        work,
        rules,
      );
      break;
    }
    case "PATCH":
      written = updateRows(open(), table, query.where, body, now, work, rules);
      break;
    case "DELETE":
      written = deleteRows(open(), table, query.where, now, work, rules);
      break;
    default:
      throw unsupported(`the method ${request.method}`);
  }
  rules?.forget();

  const created = request.method === "POST";
  if (!prefer.includes("return=representation")) {
    return new Response(null, { status: created ? 201 : 204 });
  }
  const select = parseSelect(url.searchParams.get("select") ?? "*");
  const rows = written
    .map(projection(table, select, source, work))
    .filter((row): row is Row => row !== null);
  return respond(request, created ? 201 : 200, { rows, total: rows.length }, 0);
}

/** `.range(from, to)` arrives as `offset` and `limit`; a `Range` header is not used by the app. */
function ranged(request: Request, query: ReturnType<typeof parseQuery>) {
  if (request.headers.has("range")) throw unsupported("the Range header");
  return query;
}

function respond(
  request: Request,
  status: number,
  page: { readonly rows: readonly Row[]; readonly total: number },
  offset: number,
): Response {
  const { rows, total } = page;
  const counted = /count=(exact|planned|estimated)/.test(request.headers.get("prefer") ?? "");
  if (counted && offset > total) {
    throw new StoreError(416, "PGRST103", "Requested range not satisfiable");
  }
  const range = rows.length === 0 ? "*" : `${offset}-${offset + rows.length - 1}`;
  const headers = { "content-range": `${range}/${counted ? total : "*"}` };
  if ((request.headers.get("accept") ?? "").includes("vnd.pgrst.object")) {
    if (rows.length !== 1) {
      throw new StoreError(406, "PGRST116", "Cannot coerce the result to a single JSON object", {
        details: `The result contains ${rows.length} rows`,
      });
    }
    return Response.json(rows[0], { status, headers });
  }
  if (request.method === "HEAD") return new Response(null, { status, headers });
  return Response.json(rows, { status, headers });
}

/* ---------------------------------------- storage ---------------------------------------- */

/**
 * Only signing for reading: every seeded picture is a file of `public/demo`, and
 * `demoStorageUrl` (`../storage-url.ts`) turns the signed link into its path.
 */
const MAX_SIGNED_PATHS = 200;

function storage(request: Request, path: string[], body: unknown): Response {
  if (request.method === "POST" && path[0] === "object" && path[1] === "sign") {
    const bucket = path[2] ?? "";
    const link = (name: string) => `/object/sign/${bucket}/${name}?token=demo`;
    if (path.length > 3) return Response.json({ signedURL: link(path.slice(3).join("/")) });
    const paths = (body as { paths?: unknown } | undefined)?.paths;
    if (!Array.isArray(paths) || paths.length > MAX_SIGNED_PATHS) {
      throw unsupported("this signing request");
    }
    return Response.json(
      paths.map((name) => ({ path: String(name), error: null, signedURL: link(String(name)) })),
    );
  }
  // Deleting a board also deletes its picture: there is no file to remove here, and nothing failed.
  if (request.method === "DELETE") return Response.json([]);
  throw refused(`storage ${request.method}`);
}
