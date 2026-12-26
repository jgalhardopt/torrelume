import { describe, expect, it } from "vitest";

import {
  contactMatches,
  foldText,
  lastContactByContact,
  openNextSteps,
  organizationMatches,
  splitList,
  type NextStepSource,
} from "./directory";
import { domainSchema, organizationInputSchema, tagsSchema } from "./schema";

/** The pure rules behind `/contactos`. */

const tomas = {
  name: "Inês Conceito",
  job_title: "Gerente",
  organization: { name: "Fennimoor Ferries" },
  phones: ["+351 912 345 678"],
  emails: [{ email: "ines@fennimoor.example" }],
  tags: ["litoral"],
};

describe("contactMatches", () => {
  it.each([
    ["", true],
    ["conceito", true],
    ["ines", true], // accents ignored
    ["FENNIMOOR", true], // organisation, case ignored
    ["ines@fennimoor", true], // email
    ["gerente", true],
    ["litoral", true], // tag
    ["ines fennimoor", true], // every word, anywhere
    ["912345", true], // phone digits without spaces
    ["912 345 678", true],
    ["+351912", true],
    ["clara", false],
    ["ines lisboa", false],
    ["999", false],
  ])("%j → %s", (query, expected) => {
    expect(contactMatches(tomas, query)).toBe(expected);
  });

  it("a short number is not read as a phone", () => {
    expect(contactMatches({ ...tomas, name: "Loja 12" }, "12")).toBe(true);
    expect(contactMatches(tomas, "91")).toBe(false);
  });
});

describe("organizationMatches", () => {
  const org = {
    name: "Câmara do Porto Novo",
    domains: ["cityhall.example"],
    tags: [],
    tax_id: "PT501",
  };
  it("reads the name, domains and NIF", () => {
    expect(organizationMatches(org, "camara")).toBe(true);
    expect(organizationMatches(org, "cityhall")).toBe(true);
    expect(organizationMatches(org, "pt501")).toBe(true);
    expect(organizationMatches(org, "faro")).toBe(false);
  });
});

describe("helpers", () => {
  it("folds accents and case", () => {
    expect(foldText("Ação ÉVORA")).toBe("acao evora");
  });
  it("splits one per line or by commas", () => {
    expect(splitList("a@b.example\n c@d.example, ,e@f.example;")).toEqual([
      "a@b.example",
      "c@d.example",
      "e@f.example",
    ]);
  });
  it("keeps the newest conversation per person", () => {
    const last = lastContactByContact([
      { contact_id: "a", occurred_at: "2026-12-01T10:00:00+00:00" },
      { contact_id: "a", occurred_at: "2026-12-09T10:00:00+00:00" },
      { contact_id: "a", occurred_at: "2026-12-05T10:00:00+00:00" },
      { contact_id: "b", occurred_at: null },
    ]);
    expect([...last]).toEqual([["a", "2026-12-09T10:00:00+00:00"]]);
  });
});

describe("openNextSteps (ADR-0027 Amendment A1)", () => {
  const obra = { id: "p1", name: "Obra" };
  const site = { id: "p2", name: "Site" };
  const row = (
    over: Partial<NextStepSource> & { id: string; occurred_at: string },
  ): NextStepSource => ({
    next_step: "Ligar",
    next_step_due: null,
    project: obra,
    follow_up_open: null,
    ...over,
  });

  it("without a task, only the newest conversation of a project counts", () => {
    const steps = openNextSteps([
      row({ id: "new", occurred_at: "2026-12-09T10:00:00Z", next_step: "Enviar proposta" }),
      row({ id: "old", occurred_at: "2026-12-01T10:00:00Z", next_step: "Marcar visita" }),
    ]);
    expect(steps.map((s) => s.interaction_id)).toEqual(["new"]);
  });

  it("a newer conversation without a next step closes the older one", () => {
    expect(
      openNextSteps([
        row({ id: "new", occurred_at: "2026-12-09T10:00:00Z", next_step: null }),
        row({ id: "old", occurred_at: "2026-12-01T10:00:00Z" }),
      ]),
    ).toEqual([]);
  });

  it("with a task, the step is open while the task is, however old", () => {
    const steps = openNextSteps([
      row({ id: "new", occurred_at: "2026-12-09T10:00:00Z", next_step: null }),
      row({ id: "task-open", occurred_at: "2026-11-01T10:00:00Z", follow_up_open: true }),
      row({ id: "task-done", occurred_at: "2026-11-02T10:00:00Z", follow_up_open: false }),
    ]);
    expect(steps.map((s) => [s.interaction_id, s.has_task])).toEqual([["task-open", true]]);
  });

  it("each project (and no project) is its own group; soonest due first, no date last", () => {
    const steps = openNextSteps([
      row({ id: "a", occurred_at: "2026-12-09T10:00:00Z", next_step_due: null }),
      row({
        id: "b",
        occurred_at: "2026-12-08T10:00:00Z",
        project: site,
        next_step_due: "2026-12-20",
      }),
      row({
        id: "c",
        occurred_at: "2026-12-07T10:00:00Z",
        project: null,
        next_step_due: "2026-12-02",
      }),
    ]);
    expect(steps.map((s) => s.interaction_id)).toEqual(["c", "b", "a"]);
  });
});

describe("schemas", () => {
  it("tags: trimmed, repeats in any case dropped, at most 20", () => {
    expect(tagsSchema.parse([" Cliente ", "cliente", "", "vip  litoral"])).toEqual([
      "Cliente",
      "vip litoral",
    ]);
    expect(tagsSchema.safeParse(Array.from({ length: 21 }, (_, i) => `t${i}`)).success).toBe(false);
  });

  it("domains: tidied, webmail refused", () => {
    expect(domainSchema.parse("@Fennimoor.example")).toBe("fennimoor.example");
    expect(domainSchema.safeParse("hotmail.com").success).toBe(false);
    expect(domainSchema.safeParse("fennimoor").success).toBe(false);
  });

  it("an organisation: site gets https://, blanks are null, a bad phone is refused", () => {
    expect(
      organizationInputSchema.parse({
        name: "Fennimoor",
        website: "HTTP://fennimoor.example",
        tax_id: " ",
      }),
    ).toMatchObject({ website: "http://fennimoor.example", tax_id: null, kind: "client" });
    expect(
      organizationInputSchema.safeParse({ name: "Fennimoor", website: "não é site" }).success,
    ).toBe(false);
    expect(organizationInputSchema.safeParse({ name: "Fennimoor", phone: "abc" }).success).toBe(
      false,
    );
    expect(organizationInputSchema.safeParse({ name: " " }).success).toBe(false);
  });
});
