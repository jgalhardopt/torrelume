/**
 * The rules behind "ponto da situação" and the briefing's "Seguimentos": open next
 * steps (the per-person rule of ADR-0027 A1) and quiet clients (A3).
 */
import { describe, expect, it } from "vitest";

import {
  QUIET_DAYS,
  SEGUIMENTOS_QUIET_MAX,
  buildSeguimentos,
  isActiveProject,
  isClientLink,
  openStepIds,
  openSteps,
  type ClientLink,
  type StepRow,
} from "./seguimentos";

const P1 = { id: "p1", slug: "fennimoor", name: "Fennimoor" };
const P2 = { id: "p2", slug: "site", name: "Site" };
const TOMAS = { id: "tomas", name: "Tomas" };
const CLARA = { id: "clara", name: "Clara" };

function step(id: string, at: string, extra: Partial<StepRow> = {}): StepRow {
  return {
    id,
    occurred_at: at,
    next_step: `passo ${id}`,
    next_step_due: null,
    project: P1,
    follow_up_open: null,
    follow_up_task_id: null,
    people: [TOMAS],
    ...extra,
  };
}

describe("openStepIds", () => {
  it("keeps only the newest step with a person in a project, per project", () => {
    const rows = [
      step("a", "2026-12-01T10:00:00Z"),
      step("b", "2026-12-05T10:00:00Z"),
      step("c", "2026-11-01T10:00:00Z", { project: P2 }),
    ];
    expect([...openStepIds(rows)].sort()).toEqual(["b", "c"]);
  });

  it("keeps a step open for one person even when another person had a later talk", () => {
    const rows = [
      step("a", "2026-12-01T10:00:00Z", { people: [TOMAS, CLARA] }),
      step("b", "2026-12-05T10:00:00Z", { people: [CLARA], next_step: null }),
    ];
    expect([...openStepIds(rows)]).toEqual(["a"]);
  });

  it("follows the task when there is one, whatever came later", () => {
    const rows = [
      step("a", "2026-12-01T10:00:00Z", { follow_up_open: true, follow_up_task_id: "t1" }),
      step("b", "2026-12-02T10:00:00Z", { follow_up_open: false, follow_up_task_id: "t2" }),
      step("c", "2026-12-03T10:00:00Z", { next_step: null }),
    ];
    expect([...openStepIds(rows)]).toEqual(["a"]);
  });

  it("groups conversations with nobody linked on their own", () => {
    const rows = [
      step("a", "2026-12-01T10:00:00Z", { people: [] }),
      step("b", "2026-12-02T10:00:00Z", { people: [], next_step: null }),
      step("c", "2026-12-01T10:00:00Z"),
    ];
    expect([...openStepIds(rows)].sort()).toEqual(["c"]);
  });
});

describe("openSteps", () => {
  it("sorts soonest due first, marks overdue against today, merges people read twice", () => {
    const rows = [
      step("a", "2026-12-01T10:00:00Z", { next_step_due: "2026-12-12", project: P2 }),
      step("b", "2026-12-02T10:00:00Z", { next_step_due: "2026-12-09" }),
      {
        ...step("b", "2026-12-02T10:00:00Z", { next_step_due: "2026-12-09" }),
        people: [{ id: "clara", name: "" }],
      },
    ];
    const out = openSteps(rows, "2026-12-10");
    expect(out.map((s) => [s.interaction_id, s.overdue])).toEqual([
      ["b", true],
      ["a", false],
    ]);
    expect(out[0]!.people).toEqual([{ id: "clara", name: "" }, TOMAS]);
  });

  it("with onlyPerson, runs the rule for that person alone (their /contactos page)", () => {
    const rows = [
      step("a", "2026-12-01T10:00:00Z", { people: [TOMAS, CLARA] }),
      step("b", "2026-12-05T10:00:00Z", { people: [TOMAS], next_step: null }),
    ];
    expect(openSteps(rows, "2026-12-10")).toHaveLength(1);
    expect(openSteps(rows, "2026-12-10", "tomas")).toEqual([]);
  });
});

describe("who counts for the quiet-clients list", () => {
  const project = {
    id: "p1",
    slug: "fennimoor",
    name: "Fennimoor",
    status: "active",
    phase: "build",
    archived_at: null,
  };

  it("is a client by role (accents and case ignored) or as the principal contact", () => {
    expect(isClientLink({ role: " Cliente ", is_primary: false })).toBe(true);
    expect(isClientLink({ role: "Client", is_primary: false })).toBe(true);
    expect(isClientLink({ role: "fornecedor", is_primary: true })).toBe(true);
    expect(isClientLink({ role: "contabilista", is_primary: false })).toBe(false);
  });

  it("counts a project active only on the board and not parked", () => {
    expect(isActiveProject(project)).toBe(true);
    expect(isActiveProject({ ...project, phase: "paused" })).toBe(false);
    expect(isActiveProject({ ...project, status: "paused" })).toBe(false);
    expect(isActiveProject({ ...project, archived_at: "2026-01-01T00:00:00Z" })).toBe(false);
    expect(isActiveProject({ ...project, phase: "proposal" })).toBe(true);
  });
});

describe("buildSeguimentos", () => {
  const NOW = new Date("2026-12-10T12:00:00Z");
  const project = {
    id: "p1",
    slug: "fennimoor",
    name: "Fennimoor",
    status: "active",
    phase: "build",
    archived_at: null,
  };
  const link = (id: string, name: string, extra: Partial<ClientLink> = {}): ClientLink => ({
    project,
    contact: { id, name, archived_at: null },
    role: "cliente",
    is_primary: false,
    linked_at: "2026-10-01T00:00:00Z",
    ...extra,
  });

  it("lists open steps due today or before; a later talk with the person closes one", () => {
    const due = [
      step("today", "2026-12-08T10:00:00Z", { next_step_due: "2026-12-10", project: P2 }),
      step("late", "2026-11-01T10:00:00Z", { next_step_due: "2026-11-05" }),
    ];
    const history = [
      {
        ...step("newer", "2026-11-20T10:00:00Z", { next_step: null }),
        people: [{ id: "tomas", name: "" }],
      },
    ];
    const out = buildSeguimentos({
      now: NOW,
      today: "2026-12-10",
      due,
      history,
      clients: [],
      touches: [],
    });
    expect(out.next_steps.map((s) => s.interaction_id)).toEqual(["today"]);
    expect(out.next_steps_total).toBe(1);
    expect(out.date).toBe("2026-12-10");
    expect(out.quiet_days).toBe(QUIET_DAYS);
  });

  it("lists clients silent for 14 days or more, longest first; never contacted counts from when they joined", () => {
    const clients = [
      link("a", "Clara"),
      link("b", "Bruno"),
      link("c", "Carla", { linked_at: "2026-12-01T00:00:00Z" }),
      link("d", "Duarte", {
        contact: { id: "d", name: "Duarte", archived_at: "2026-11-01T00:00:00Z" },
      }),
      link("e", "Eva", { role: "técnico" }),
      link("f", "Filipe", { project: { ...project, phase: "paused" } }),
    ];
    const touches = [
      { contact_id: "a", project_id: "p1", occurred_at: "2026-12-05T10:00:00Z" },
      { contact_id: "b", project_id: "p1", occurred_at: "2026-11-20T10:00:00Z" },
      { contact_id: "b", project_id: "p2", occurred_at: "2026-12-09T10:00:00Z" },
    ];
    const out = buildSeguimentos({
      now: NOW,
      today: "2026-12-10",
      due: [],
      history: [],
      clients,
      touches,
    });
    expect(out.quiet_clients).toEqual([
      {
        contact: { id: "b", name: "Bruno" },
        project: { id: "p1", slug: "fennimoor", name: "Fennimoor" },
        role: "cliente",
        last_contact_at: "2026-11-20T10:00:00Z",
        days: 20,
      },
    ]);
  });

  it("caps the list and keeps the total", () => {
    const clients = Array.from({ length: SEGUIMENTOS_QUIET_MAX + 3 }, (_, i) =>
      link(`c${i}`, `P${i}`),
    );
    const out = buildSeguimentos({
      now: NOW,
      today: "2026-12-10",
      due: [],
      history: [],
      clients,
      touches: [],
    });
    expect(out.quiet_clients).toHaveLength(SEGUIMENTOS_QUIET_MAX);
    expect(out.quiet_clients_total).toBe(SEGUIMENTOS_QUIET_MAX + 3);
  });
});

it("says which next steps a colleague wrote", () => {
  const rows = [
    step("hers", "2026-12-09T10:00:00Z", { people: [TOMAS], created_by: "person:ana" }),
    step("his", "2026-12-09T10:00:00Z", { people: [CLARA], created_by: "owner" }),
    step("old", "2026-12-09T10:00:00Z", { project: P2 }),
  ];
  const marked = openSteps(rows, "2026-12-10").filter((open) => open.colleague_text);
  expect(marked.map((open) => open.interaction_id)).toEqual(["hers"]);
});
