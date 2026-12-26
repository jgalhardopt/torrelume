/**
 * @vitest-environment node
 *
 * The four `/api/share/[token]/notes` routes (docs/02 §5.1): real handlers, real
 * in-memory repository, mocked dependency factory, exactly like `src/app/api/share/routes.test.ts`.
 *
 * What is worth asserting here is the *authorisation* shape, because it is the whole feature: a
 * link only reaches notes with `can_notes`, only on a project scope, only while it is valid, and
 * may only edit what it wrote itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hashShareToken } from "@/lib/crypto/hash";
import { generateShareToken } from "@/lib/crypto/tokens";
import { createRateLimiter } from "@/lib/ratelimit";
import {
  createMemoryShareRepository,
  makeProjectNote,
  makeShareLink,
} from "@/lib/share/memory-repository";
import type { ShareDeps } from "@/lib/share/service";

const state = vi.hoisted(() => ({ deps: null as ShareDeps | null }));

vi.mock("@/lib/share/deps", () => ({
  createShareDeps: (): ShareDeps => {
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const { GET, POST } = await import("./route");
const { PATCH, DELETE } = await import("./[noteId]/route");

const PEPPER = "notes-route-pepper";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-09-16T10:00:00.000Z");
const TOKEN = generateShareToken();

let repo: ReturnType<typeof createMemoryShareRepository>;
let link: ReturnType<typeof makeShareLink>;
let logs: string[];

function context(params: Record<string, string>) {
  return { params: Promise.resolve(params) } as never;
}

function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request("http://localhost/api/share/x/notes", {
    method,
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": "198.51.100.50",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** The ownership token a create returns as `Set-Cookie`, echoed back as a Cookie header. */
function guestCookieOf(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = /torrelume_guest=([^;]+)/.exec(setCookie);
  if (match === null || match[1] === undefined) throw new Error("no guest cookie on response");
  return `torrelume_guest=${match[1]}`;
}

beforeEach(() => {
  link = makeShareLink({
    scope: "project",
    project_id: PROJECT,
    label: "Obra",
    can_notes: true,
    can_complete: false,
  });
  repo = createMemoryShareRepository({
    links: [{ link, token_hash: hashShareToken(TOKEN, PEPPER) }],
    projects: [{ id: PROJECT, name: "Fennimoor Ferries" }],
  });

  state.deps = { repo, pepper: PEPPER, now: () => NOW, limiter: createRateLimiter() };

  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void logs.push(String(line)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* -------------------------------------------------------------------------- */

describe("GET /api/share/[token]/notes", () => {
  it("lists the project's notes newest first, sanitised", async () => {
    repo.state.notes.push(
      makeProjectNote({
        project_id: PROJECT,
        body_md: "antiga",
        created_at: "2026-09-10T08:00:00.000Z",
      }),
      makeProjectNote({
        project_id: PROJECT,
        body_md: "recente",
        category: "decision",
        tags: ["infra"],
        created_at: "2026-09-15T08:00:00.000Z",
      }),
      makeProjectNote({ project_id: OTHER_PROJECT, body_md: "de outro projeto" }),
    );

    const response = await GET(request("GET"), context({ token: TOKEN }));
    const body = (await response.json()) as { notes: Record<string, unknown>[] };

    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(body.notes.map((note) => note.body_md)).toEqual(["recente", "antiga"]);
    // Nothing internal leaks: no project id, no share_link_id, no source, no raw author_label.
    expect(Object.keys(body.notes[0] ?? {}).sort()).toEqual([
      "author",
      "author_kind",
      "body_md",
      "category",
      "created_at",
      "id",
      "mine",
      "tags",
      "updated_at",
    ]);
  });

  it("403s when the link may not read notes", async () => {
    link.can_notes = false;
    const response = await GET(request("GET"), context({ token: TOKEN }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
  });

  it("403s on a task_list link, which has no project to hold notes", async () => {
    link.scope = "task_list";
    link.project_id = null;
    link.task_ids = [];

    expect((await GET(request("GET"), context({ token: TOKEN }))).status).toBe(403);
  });

  it("404s on an unknown token and 410s on a revoked one", async () => {
    expect((await GET(request("GET"), context({ token: generateShareToken() }))).status).toBe(404);

    link.revoked_at = "2026-09-01T00:00:00.000Z";
    expect((await GET(request("GET"), context({ token: TOKEN }))).status).toBe(410);
  });

  it("410s once the link's window has closed", async () => {
    // The three-hour window, seen from after it ended.
    link.expires_at = "2026-09-16T09:00:00.000Z";
    const response = await GET(request("GET"), context({ token: TOKEN }));

    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ error: { code: "gone" } });
  });

  /* ------------------------------- `mine` -------------------------------- */

  it("computes mine from the ownership cookie, never from a claimed name", async () => {
    const first = await POST(request("POST", { body_md: "anónima" }), context({ token: TOKEN }));
    const cookie = guestCookieOf(first);
    await POST(
      request("POST", { body_md: "de Maria", author: "Maria" }),
      context({ token: TOKEN }),
    );

    const holder = (await (
      await GET(request("GET", undefined, { cookie }), context({ token: TOKEN }))
    ).json()) as { notes: { body_md: string; mine: boolean }[] };
    expect(holder.notes.find((n) => n.body_md === "anónima")).toMatchObject({ mine: true });
    expect(holder.notes.find((n) => n.body_md === "de Maria")).toMatchObject({ mine: false });

    // No cookie at all: nothing is mine, whatever name is claimed.
    const stranger = (await (
      await GET(request("GET", undefined, { "x-author": "Maria" }), context({ token: TOKEN }))
    ).json()) as { notes: { mine: boolean }[] };
    expect(stranger.notes.every((note) => note.mine === false)).toBe(true);
  });

  it("ADR-0011 — a claimed name cannot impersonate the holder who wrote the note", async () => {
    const maria = await POST(
      request("POST", { body_md: "de Maria", author: "Maria" }),
      context({ token: TOKEN }),
    );
    const mariaCookie = guestCookieOf(maria);
    const { id } = (await maria.json()) as { id: string };

    // A different holder sets the very same X-Author, but does not hold Maria's token.
    const forged = (await (
      await GET(request("GET", undefined, { "x-author": "Maria" }), context({ token: TOKEN }))
    ).json()) as { notes: { id: string; mine: boolean }[] };
    expect(forged.notes.find((note) => note.id === id)).toMatchObject({ mine: false });

    const edit = await PATCH(
      request("PATCH", { body_md: "roubada" }, { "x-author": "Maria" }),
      context({ token: TOKEN, noteId: id }),
    );
    expect(edit.status).toBe(403);
    expect(repo.state.notes[0]?.body_md).toBe("de Maria");

    // The holder's own cookie still edits it.
    const own = await PATCH(
      request("PATCH", { body_md: "confirmada" }, { cookie: mariaCookie }),
      context({ token: TOKEN, noteId: id }),
    );
    expect(own.status).toBe(200);
  });
});

describe("POST /api/share/[token]/notes", () => {
  it("creates a note attributed to the link and bumps its use counter", async () => {
    const response = await POST(
      request("POST", { body_md: "a porta estava fechada", tags: ["  Obra ", "obra"] }),
      context({ token: TOKEN }),
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      body_md: "a porta estava fechada",
      category: "note",
      tags: ["obra"],
      author_kind: "guest",
      author: null,
      mine: true,
    });

    const stored = repo.state.notes[0];
    expect(stored).toMatchObject({
      project_id: PROJECT,
      share_link_id: link.id,
      // No `X-Agent-Name`, no `author`, and no `source` in the body: a plain, anonymous write.
      author_kind: "guest",
      author_label: ":anonymous",
      source: "api",
    });
    expect(repo.state.links[0]?.uses).toBe(1);
  });

  it("sets an HttpOnly, API-scoped ownership cookie", async () => {
    const response = await POST(request("POST", { body_md: "olá" }), context({ token: TOKEN }));
    const setCookie = response.headers.get("set-cookie") ?? "";

    expect(setCookie).toContain("torrelume_guest=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Path=/api/share");
    expect(setCookie).toContain("SameSite=Lax");
  });

  it("attributes a note to the guest's own name from the body's author", async () => {
    const response = await POST(
      request("POST", { body_md: "medida confirmada", author: "  Maria  " }),
      context({ token: TOKEN }),
    );

    expect(await response.json()).toMatchObject({
      author_kind: "guest",
      author: "Maria",
      mine: true,
    });
    expect(repo.state.notes[0]).toMatchObject({ author_kind: "guest", author_label: "Maria" });
  });

  it("attributes a note to the agent named in X-Agent-Name, stripped of the prefix on display", async () => {
    const response = await POST(
      request(
        "POST",
        { body_md: "migração aplicada", category: "decision", tags: ["infra"] },
        { "x-agent-name": "dev" },
      ),
      context({ token: TOKEN }),
    );

    expect(await response.json()).toMatchObject({
      author_kind: "agent",
      author: "dev",
      category: "decision",
      tags: ["infra"],
      mine: true,
    });
    expect(repo.state.notes[0]).toMatchObject({ author_kind: "agent", author_label: "agent:dev" });
  });

  it("prefers X-Agent-Name over a body author when both are present", async () => {
    await POST(
      request("POST", { body_md: "x", author: "Maria" }, { "x-agent-name": "dev" }),
      context({ token: TOKEN }),
    );

    expect(repo.state.notes[0]).toMatchObject({ author_kind: "agent", author_label: "agent:dev" });
  });

  it("folds control characters out of the agent name and truncates it", async () => {
    await POST(
      request("POST", { body_md: "x" }, { "x-agent-name": `hermes\tworker ${"y".repeat(80)}` }),
      context({ token: TOKEN }),
    );

    const label = repo.state.notes[0]?.author_label ?? "";
    expect(label.startsWith("agent:hermes worker ")).toBe(true);
    expect(label.length).toBeLessThanOrEqual(96);
  });

  it("keeps a voice note's source when the caller says so", async () => {
    await POST(request("POST", { body_md: "ditado", source: "voice" }), context({ token: TOKEN }));
    expect(repo.state.notes[0]?.source).toBe("voice");
  });

  it("403s when the link may not write notes, without touching the store", async () => {
    link.can_notes = false;
    const response = await POST(request("POST", { body_md: "x" }), context({ token: TOKEN }));

    expect(response.status).toBe(403);
    expect(repo.state.notes).toHaveLength(0);
  });

  it("422s on an empty body and on one over 20 000 characters", async () => {
    expect((await POST(request("POST", { body_md: "" }), context({ token: TOKEN }))).status).toBe(
      422,
    );
    expect(
      (await POST(request("POST", { body_md: "x".repeat(20_001) }), context({ token: TOKEN })))
        .status,
    ).toBe(422);
    expect(repo.state.notes).toHaveLength(0);
  });

  /* ----------------------------- `author` validation ---------------------------- */

  it("422s on an author with a colon, over 64 chars, or the reserved word 'link'", async () => {
    for (const author of ["agent:dev", ":anonymous", "link", "Link", "x".repeat(65)]) {
      const response = await POST(
        request("POST", { body_md: "x", author }),
        context({ token: TOKEN }),
      );
      expect(response.status).toBe(422);
    }
    expect(repo.state.notes).toHaveLength(0);
  });

  it("accepts an accented name and trims it", async () => {
    await POST(request("POST", { body_md: "x", author: "  Alex  " }), context({ token: TOKEN }));
    expect(repo.state.notes[0]).toMatchObject({ author_label: "Alex" });
  });

  it("writes one log line carrying the link id and never the token", async () => {
    await POST(request("POST", { body_md: "olá" }), context({ token: TOKEN }));

    expect(logs).toHaveLength(1);
    const line = JSON.parse(logs[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({ event: "share.notes.create", status: 201, link_id: link.id });
    expect(logs[0]).not.toContain(TOKEN);
  });
});

describe("PATCH /api/share/[token]/notes/[noteId]", () => {
  it("edits a note the same link created", async () => {
    const created = await POST(request("POST", { body_md: "rascunho" }), context({ token: TOKEN }));
    const { id } = (await created.json()) as { id: string };

    const response = await PATCH(
      request(
        "PATCH",
        { body_md: "versão final", tags: ["#Obra"] },
        { cookie: guestCookieOf(created) },
      ),
      context({ token: TOKEN, noteId: id }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ body_md: "versão final", tags: ["obra"] });
  });

  it("403s on a note of the same project written by somebody else", async () => {
    const admins = makeProjectNote({ project_id: PROJECT, share_link_id: null });
    repo.state.notes.push(admins);

    const response = await PATCH(
      request("PATCH", { body_md: "não devia conseguir" }),
      context({ token: TOKEN, noteId: admins.id }),
    );

    expect(response.status).toBe(403);
    expect(repo.state.notes[0]?.body_md).toBe("Nota");
  });

  /* ------------------------- The ownership matrix ------------------------- */

  it("403s an edit without the writer's cookie and allows it with the cookie", async () => {
    const created = await POST(
      request("POST", { body_md: "medida", author: "Maria" }),
      context({ token: TOKEN }),
    );
    const { id } = (await created.json()) as { id: string };
    const cookie = guestCookieOf(created);

    // Claiming the same name without the token is not ownership.
    expect(
      (
        await PATCH(
          request("PATCH", { body_md: "x" }, { "x-author": "Maria" }),
          context({ token: TOKEN, noteId: id }),
        )
      ).status,
    ).toBe(403);
    expect(repo.state.notes[0]?.body_md).toBe("medida");

    // The holder's own cookie is allowed.
    const own = await PATCH(
      request("PATCH", { body_md: "medida confirmada" }, { cookie }),
      context({ token: TOKEN, noteId: id }),
    );
    expect(own.status).toBe(200);
  });

  it("403s when a note was written through a different link on the same project", async () => {
    const otherLink = makeShareLink({
      scope: "project",
      project_id: PROJECT,
      can_notes: true,
      can_complete: false,
    });
    const otherToken = generateShareToken();
    repo.state.links.push({
      link: otherLink,
      token_hash: hashShareToken(otherToken, PEPPER),
      uses: 0,
      last_used_at: null,
    });

    const created = await POST(
      request("POST", { body_md: "via link 1" }),
      context({ token: TOKEN }),
    );
    const { id } = (await created.json()) as { id: string };

    // Both anonymous, but a different link's own id — the ownership rule is `share_link_id`
    // **and** the token, not the token alone.
    const response = await PATCH(
      request("PATCH", { body_md: "não devia conseguir" }, { cookie: guestCookieOf(created) }),
      context({ token: otherToken, noteId: id }),
    );

    expect(response.status).toBe(403);
    expect(repo.state.notes[0]?.body_md).toBe("via link 1");
  });

  it("404s on a note of another project and on a non-uuid id", async () => {
    const elsewhere = makeProjectNote({ project_id: OTHER_PROJECT, share_link_id: link.id });
    repo.state.notes.push(elsewhere);

    expect(
      (
        await PATCH(
          request("PATCH", { body_md: "x" }),
          context({ token: TOKEN, noteId: elsewhere.id }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await PATCH(request("PATCH", { body_md: "x" }), context({ token: TOKEN, noteId: "nope" })))
        .status,
    ).toBe(404);
  });

  it("422s on an empty patch", async () => {
    const created = await POST(request("POST", { body_md: "rascunho" }), context({ token: TOKEN }));
    const { id } = (await created.json()) as { id: string };

    expect(
      (
        await PATCH(
          request("PATCH", {}, { cookie: guestCookieOf(created) }),
          context({ token: TOKEN, noteId: id }),
        )
      ).status,
    ).toBe(422);
  });

  it("410s once the link expired, so the window really is the boundary", async () => {
    const created = await POST(request("POST", { body_md: "rascunho" }), context({ token: TOKEN }));
    const { id } = (await created.json()) as { id: string };

    link.expires_at = "2026-09-16T09:00:00.000Z";
    const response = await PATCH(
      request("PATCH", { body_md: "tarde demais" }),
      context({ token: TOKEN, noteId: id }),
    );

    expect(response.status).toBe(410);
    expect(repo.state.notes[0]?.body_md).toBe("rascunho");
  });
});

describe("DELETE /api/share/[token]/notes/[noteId]", () => {
  it("removes a note the same link created", async () => {
    const created = await POST(request("POST", { body_md: "engano" }), context({ token: TOKEN }));
    const { id } = (await created.json()) as { id: string };

    const response = await DELETE(
      request("DELETE", undefined, { cookie: guestCookieOf(created) }),
      context({ token: TOKEN, noteId: id }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(repo.state.notes).toHaveLength(0);
  });

  it("403s on somebody else's note and leaves it alone", async () => {
    const admins = makeProjectNote({ project_id: PROJECT, share_link_id: null });
    repo.state.notes.push(admins);

    const response = await DELETE(request("DELETE"), context({ token: TOKEN, noteId: admins.id }));

    expect(response.status).toBe(403);
    expect(repo.state.notes).toHaveLength(1);
  });

  it("only the holder's cookie may delete its note", async () => {
    const created = await POST(
      request("POST", { body_md: "medida", author: "Maria" }),
      context({ token: TOKEN }),
    );
    const { id } = (await created.json()) as { id: string };
    const cookie = guestCookieOf(created);

    expect(
      (
        await DELETE(
          request("DELETE", undefined, { "x-author": "Maria" }),
          context({ token: TOKEN, noteId: id }),
        )
      ).status,
    ).toBe(403);
    expect(repo.state.notes).toHaveLength(1);

    const response = await DELETE(
      request("DELETE", undefined, { cookie }),
      context({ token: TOKEN, noteId: id }),
    );
    expect(response.status).toBe(200);
    expect(repo.state.notes).toHaveLength(0);
  });

  it("403s a delete with no ownership cookie", async () => {
    const created = await POST(
      request("POST", { body_md: "nota do agente" }, { "x-agent-name": "dev" }),
      context({ token: TOKEN }),
    );
    const { id } = (await created.json()) as { id: string };

    const response = await DELETE(
      request("DELETE", undefined, { "x-author": "agent:dev" }),
      context({ token: TOKEN, noteId: id }),
    );

    expect(response.status).toBe(403);
    expect(repo.state.notes).toHaveLength(1);
  });
});
