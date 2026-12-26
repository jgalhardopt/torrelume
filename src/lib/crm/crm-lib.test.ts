import { describe, expect, it } from "vitest";

import { conversationHeadline } from "@/components/crm/ProjectConversations";

import { kindHasDirection, kindHasDuration } from "./labels";
import {
  normaliseDomain,
  normaliseEmail,
  normalisePhone,
  normaliseTaxId,
  telHref,
} from "./normalise";
import {
  contactPatchSchema,
  interactionPatchSchema,
  logInteractionSchema,
  newProjectContactSchema,
} from "./schema";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOMAS = "22222222-2222-4222-8222-222222222222";

describe("normalise", () => {
  it("emails: lowercased, mailto and angle brackets dropped, nonsense refused", () => {
    expect(normaliseEmail("  Tomas@Fennimoor.example ")).toBe("tomas@fennimoor.example");
    expect(normaliseEmail("mailto:tomas@fennimoor.example")).toBe("tomas@fennimoor.example");
    expect(normaliseEmail("Tomas Fennimoor <Tomas@Fennimoor.example>")).toBe(
      "tomas@fennimoor.example",
    );
    expect(normaliseEmail("tomas@fennimoor")).toBeNull();
    expect(normaliseEmail("tomas fennimoor@x.example")).toBeNull();
    expect(normaliseEmail("")).toBeNull();
  });

  it("phones: dashes, dots and brackets become spaces; 00 becomes +; letters refused", () => {
    expect(normalisePhone("912-345-678")).toBe("912 345 678");
    expect(normalisePhone("(+351) 912.345.678")).toBe("+351 912 345 678");
    expect(normalisePhone("00351 912345678")).toBe("+351 912345678");
    expect(normalisePhone("+351912345678")).toBe("+351912345678");
    expect(normalisePhone("912 ABC 678")).toBeNull();
    expect(normalisePhone("12")).toBeNull();
  });

  it("tax ids: compact, upper case", () => {
    expect(normaliseTaxId("PT 509 999 990")).toBe("PT509999990");
    expect(normaliseTaxId("509.999.990")).toBe("509999990");
    expect(normaliseTaxId("12")).toBeNull();
  });

  it("domains: from a URL, an address or @domain", () => {
    expect(normaliseDomain("https://www.Fennimoor.example/contactos")).toBe("fennimoor.example");
    expect(normaliseDomain("tomas@fennimoor.example")).toBe("fennimoor.example");
    expect(normaliseDomain("@fennimoor.example")).toBe("fennimoor.example");
    expect(normaliseDomain("fennimoor")).toBeNull();
  });

  it("tel: links drop the spaces and keep the +", () => {
    expect(telHref("+351 912 345 678")).toBe("tel:+351912345678");
  });
});

describe("labels", () => {
  it("mirror the table's kind checks", () => {
    expect(
      ["call", "meeting", "message", "visit", "email"].filter((k) => kindHasDirection(k as never)),
    ).toEqual(["call", "message", "email"]);
    expect(
      ["call", "meeting", "message", "visit", "email"].filter((k) => kindHasDuration(k as never)),
    ).toEqual(["call", "meeting", "visit"]);
  });
});

describe("newProjectContactSchema", () => {
  it("tidies emails and phones, drops blanks and duplicates, defaults the role", () => {
    const parsed = newProjectContactSchema.parse({
      project_id: PROJECT,
      name: "  Tomas  ",
      job_title: " ",
      emails: ["Tomas@Fennimoor.example", "", "tomas@fennimoor.example"],
      phones: ["912-345-678"],
    });
    expect(parsed).toEqual({
      project_id: PROJECT,
      name: "Tomas",
      job_title: undefined,
      emails: ["tomas@fennimoor.example"],
      phones: ["912 345 678"],
      role: "cliente",
      is_primary: false,
    });
  });

  it("says which email is wrong", () => {
    const parsed = newProjectContactSchema.safeParse({
      project_id: PROJECT,
      name: "Tomas",
      emails: ["tomas@"],
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe("Email inválido: tomas@");
  });

  it("refuses a blank name", () => {
    expect(newProjectContactSchema.safeParse({ project_id: PROJECT, name: "  " }).success).toBe(
      false,
    );
  });
});

describe("contactPatchSchema", () => {
  it("an emptied job title is null; an empty patch is refused", () => {
    expect(contactPatchSchema.parse({ job_title: "" })).toEqual({ job_title: null });
    expect(contactPatchSchema.safeParse({}).success).toBe(false);
  });
});

describe("logInteractionSchema", () => {
  it("a call needs a direction", () => {
    const parsed = logInteractionSchema.safeParse({ kind: "call", project_id: PROJECT });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["direction"]);
  });

  it("drops the fields a kind does not have instead of refusing them", () => {
    const parsed = logInteractionSchema.parse({
      kind: "meeting",
      direction: "out",
      outcome: "connected",
      duration_min: 30,
      project_id: PROJECT,
    });
    expect(parsed.direction).toBeUndefined();
    expect(parsed.outcome).toBeUndefined();
    expect(parsed.duration_min).toBe(30);

    const message = logInteractionSchema.parse({
      kind: "message",
      direction: "in",
      duration_min: 3,
    });
    expect(message.duration_min).toBeUndefined();
  });

  it("blank texts are absent; participants de-duplicated; source text by default", () => {
    const parsed = logInteractionSchema.parse({
      kind: "call",
      direction: "out",
      summary_md: "  ",
      next_step: "",
      contact_ids: [TOMAS, TOMAS],
    });
    expect(parsed.summary_md).toBeUndefined();
    expect(parsed.next_step).toBeUndefined();
    expect(parsed.contact_ids).toEqual([TOMAS]);
    expect(parsed.source).toBe("text");
    expect(parsed.project_id).toBeNull();
  });

  it("a due date needs a next step; a follow-up needs a project and a next step", () => {
    expect(
      logInteractionSchema.safeParse({ kind: "visit", next_step_due: "2026-12-12" }).error
        ?.issues[0]?.path,
    ).toEqual(["next_step"]);
    expect(
      logInteractionSchema.safeParse({
        kind: "visit",
        next_step: "Enviar proposta",
        create_follow_up: true,
      }).error?.issues[0]?.path,
    ).toEqual(["create_follow_up"]);
  });

  it("refuses the kinds that are not logged by hand and sources the browser cannot claim", () => {
    expect(logInteractionSchema.safeParse({ kind: "email", direction: "in" }).success).toBe(false);
    expect(logInteractionSchema.safeParse({ kind: "visit", source: "atlas" }).success).toBe(false);
  });
});

describe("interactionPatchSchema", () => {
  it("emptied texts become null; nothing to change is refused", () => {
    expect(interactionPatchSchema.parse({ summary_md: "", next_step: "Ligar" })).toEqual({
      summary_md: null,
      next_step: "Ligar",
    });
    expect(interactionPatchSchema.safeParse({}).success).toBe(false);
  });
});

describe("conversationHeadline", () => {
  const base = {
    id: "i",
    occurred_at: "2026-12-10T10:00:00Z",
    duration_min: null,
    outcome: null,
    subject: null,
    summary_md: null,
    ai_summary_md: null,
    next_step: null,
    next_step_due: null,
    follow_up_task_id: null,
    mail_from: null,
    source: "text",
    created_by: "owner",
    people: [],
  } as const;

  it("reads as one line", () => {
    expect(
      conversationHeadline({
        ...base,
        kind: "call",
        direction: "out",
        outcome: "connected",
        duration_min: 12,
      }),
    ).toBe("Chamada feita · Atendeu · 12 min");
    expect(conversationHeadline({ ...base, kind: "message", direction: "in" })).toBe(
      "Mensagem recebida",
    );
    expect(
      conversationHeadline({ ...base, kind: "meeting", direction: null, duration_min: 45 }),
    ).toBe("Reunião · 45 min");
  });
});
