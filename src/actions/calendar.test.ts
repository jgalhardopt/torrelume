/**
 * The `/calendario` actions: admin first, the service's own zod schemas, always
 * as `owner`, `/calendario` revalidated, and every service failure as a pt-PT message that never
 * carries the database's own text. The service is mocked; its schemas are the real ones.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAdminUser = vi.fn();
const revalidatePath = vi.fn();
const createEvent = vi.fn();
const updateEvent = vi.fn();
const cancelEvent = vi.fn();
const resendInvite = vi.fn();
const listEvents = vi.fn();

const session = { from: vi.fn() };
vi.mock("@/lib/supabase/session", () => ({ getAdminUser, getPerson: getAdminUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/log", () => ({ log: vi.fn() }));
vi.mock("@/lib/calendar/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar/service")>()),
  createEvent,
  updateEvent,
  cancelEvent,
  resendInvite,
  listEvents,
}));

const {
  cancelCalendarEvent,
  createCalendarEvent,
  listCalendarEvents,
  resendCalendarInvite,
  updateCalendarEvent,
} = await import("./calendar");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const EVENT_ID = "22222222-0000-4000-8000-000000000001";
const EVENT = {
  id: EVENT_ID,
  title: "Reunião",
  starts_at: "2026-12-09T10:00:00.000Z",
  ends_at: "2026-12-09T11:00:00.000Z",
  status: "scheduled",
  invite_status: "sent",
};
const SENT = { ok: true, method: "REQUEST", messageId: "<m@x>" };
const VALID = {
  title: "Reunião",
  starts_at: "2026-12-09T10:00:00.000Z",
  ends_at: "2026-12-09T11:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
});

describe("createCalendarEvent", () => {
  it("creates as owner, revalidates /calendario and returns the event and the mail", async () => {
    createEvent.mockResolvedValue({ ok: true, event: EVENT, invite: SENT });
    const result = await createCalendarEvent(VALID);
    expect(result).toEqual({ ok: true, event: EVENT, invite: SENT });
    expect(createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Reunião", timezone: "Europe/Lisbon" }),
      "owner",
    );
    expect(revalidatePath).toHaveBeenCalledWith("/calendario");
  });

  it("a saved event whose mail failed is still a success (the page offers Reenviar)", async () => {
    const failed = { ...EVENT, invite_status: "failed" };
    const invite = { ok: false, method: "REQUEST", error: "SMTP 535" };
    createEvent.mockResolvedValue({ ok: true, event: failed, invite });
    expect(await createCalendarEvent(VALID)).toEqual({ ok: true, event: failed, invite });
  });

  it("refuses invalid input before the service, naming the field in pt-PT", async () => {
    const result = await createCalendarEvent({ ...VALID, title: "" });
    expect(result).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "Verifica o campo título." },
    });
    expect(await createCalendarEvent({ ...VALID, created_by: "atlas" } as never)).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(createEvent).not.toHaveBeenCalled();
  });

  it("refuses without a session, and refuses a signed-in non-admin the same way", async () => {
    // getAdminUser is null for both: no session, or a session whose email/profile is not admin.
    getAdminUser.mockResolvedValueOnce(null);
    expect(await createCalendarEvent(VALID)).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    getAdminUser.mockResolvedValueOnce(null);
    expect(await resendCalendarInvite(EVENT_ID)).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    expect(createEvent).not.toHaveBeenCalled();
    expect(resendInvite).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("maps a database failure to a pt-PT message without the database's text", async () => {
    createEvent.mockResolvedValue({
      ok: false,
      error: { code: "db_error", message: 'relation "calendar_events" violates check' },
    });
    const result = await createCalendarEvent(VALID);
    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "Não foi possível guardar o evento. Tenta de novo.",
      },
    });
    expect(JSON.stringify(result)).not.toContain("relation");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("passes the service's own pt-PT check through (end before start)", async () => {
    createEvent.mockResolvedValue({
      ok: false,
      error: { code: "validation_error", message: "O fim tem de ser depois do início" },
    });
    expect(await createCalendarEvent(VALID)).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "O fim tem de ser depois do início." },
    });
  });
});

describe("updateCalendarEvent", () => {
  it("sends only the patch, as owner", async () => {
    updateEvent.mockResolvedValue({ ok: true, event: EVENT, invite: null });
    const result = await updateCalendarEvent({ id: EVENT_ID, patch: { location: "Lumeira" } });
    expect(result).toEqual({ ok: true, event: EVENT, invite: null });
    expect(updateEvent).toHaveBeenCalledWith(EVENT_ID, { location: "Lumeira" }, "owner");
    expect(revalidatePath).toHaveBeenCalledWith("/calendario");
  });

  it("refuses a bad id and an empty patch", async () => {
    expect(await updateCalendarEvent({ id: "nope", patch: { title: "x" } })).toMatchObject({
      ok: false,
      error: { code: "validation_failed", message: "Evento inválido." },
    });
    expect(await updateCalendarEvent({ id: EVENT_ID, patch: {} })).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(updateEvent).not.toHaveBeenCalled();
  });

  it("maps cancelled, conflict and not found to pt-PT", async () => {
    updateEvent.mockResolvedValueOnce({ ok: false, error: { code: "cancelled", message: "x" } });
    expect(await updateCalendarEvent({ id: EVENT_ID, patch: { title: "y" } })).toEqual({
      ok: false,
      error: { code: "validation_failed", message: "O evento já foi cancelado." },
    });
    updateEvent.mockResolvedValueOnce({ ok: false, error: { code: "conflict", message: "x" } });
    expect(await updateCalendarEvent({ id: EVENT_ID, patch: { title: "y" } })).toMatchObject({
      ok: false,
      error: { message: "O evento mudou entretanto. Recarrega e tenta de novo." },
    });
    updateEvent.mockResolvedValueOnce({ ok: false, error: { code: "not_found", message: "x" } });
    expect(await updateCalendarEvent({ id: EVENT_ID, patch: { title: "y" } })).toEqual({
      ok: false,
      error: { code: "not_found", message: "Evento não encontrado." },
    });
  });
});

describe("cancelCalendarEvent and resendCalendarInvite", () => {
  it("cancel and resend go to the service as owner and revalidate", async () => {
    const cancelled = { ...EVENT, status: "cancelled" };
    cancelEvent.mockResolvedValue({ ok: true, event: cancelled, invite: SENT });
    expect(await cancelCalendarEvent(EVENT_ID)).toMatchObject({ ok: true, event: cancelled });
    expect(cancelEvent).toHaveBeenCalledWith(EVENT_ID, "owner");

    resendInvite.mockResolvedValue({ ok: true, event: EVENT, invite: SENT });
    expect(await resendCalendarInvite(EVENT_ID)).toMatchObject({ ok: true });
    expect(resendInvite).toHaveBeenCalledWith(EVENT_ID, "owner");
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  it("refuses an id that is not a uuid", async () => {
    expect(await cancelCalendarEvent("1")).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
    expect(await resendCalendarInvite("1")).toMatchObject({ ok: false });
    expect(cancelEvent).not.toHaveBeenCalled();
    expect(resendInvite).not.toHaveBeenCalled();
  });
});

describe("listCalendarEvents", () => {
  it("reads the range in the session of whoever asks, never with the service key", async () => {
    listEvents.mockResolvedValue({ ok: true, events: [EVENT] });
    const query = { from: "2026-12-07", to: "2026-12-14", includeCancelled: true };
    expect(await listCalendarEvents(query)).toEqual({ ok: true, events: [EVENT] });
    expect(listEvents).toHaveBeenCalledWith(query, { db: session });
  });

  it("refuses without an admin and maps a failed read", async () => {
    getAdminUser.mockResolvedValueOnce(null);
    expect(await listCalendarEvents()).toMatchObject({
      ok: false,
      error: { code: "unauthorized" },
    });
    listEvents.mockResolvedValue({ ok: false, error: { code: "db_error", message: "boom" } });
    expect(await listCalendarEvents()).toEqual({
      ok: false,
      error: { code: "internal_error", message: "Não foi possível ler a agenda." },
    });
    expect(await listCalendarEvents({ from: "ontem" })).toMatchObject({
      ok: false,
      error: { code: "validation_failed" },
    });
  });
});
