/**
 * @vitest-environment node
 *
 * The fallback text keeps docs/02 §3's shape
 * (`[CRÍTICO] <summary>` / `→ <action>` / `<url>`) and escapes everything.
 */
import { describe, expect, it } from "vitest";

import { formatAlert, type AlertTask } from "./format";

const task: AlertTask = {
  title: "Migrar DNS <prod>",
  project: "example.com",
  priority: "urgent",
  is_ai_blocker: true,
  url: "https://app.example.com/?project=p1&task=t1",
};

describe("formatAlert", () => {
  it("renders the critical alert in pt-PT HTML", () => {
    const text = formatAlert(task, {
      verdict: "critical",
      summary: "Agente bloqueado no DNS de produção.",
      action: "Aprovar a mudança de nameservers",
    });

    expect(text).toBe(
      [
        "<b>[CRÍTICO]</b> Agente bloqueado no DNS de produção.",
        "→ Aprovar a mudança de nameservers",
        "<i>example.com · Migrar DNS &lt;prod&gt;</i>",
        "https://app.example.com/?project=p1&amp;task=t1",
      ].join("\n"),
    );
  });

  it("drops the action line when the LLM returned none", () => {
    const text = formatAlert(task, { verdict: "critical", summary: "Incidente.", action: null });
    expect(text).not.toContain("→");
  });

  it("labels a HITL fallback that is not critical", () => {
    const text = formatAlert(task, { verdict: "notify", summary: "Triagem falhou.", action: null });
    expect(text.startsWith("<b>[AGENTE BLOQUEADO]</b>")).toBe(true);
  });

  it("labels a non-HITL notify and omits the project for an inbox task", () => {
    const text = formatAlert(
      { ...task, project: null, is_ai_blocker: false },
      { verdict: "notify", summary: "Pendente.", action: null },
    );
    expect(text.startsWith("<b>[ATENÇÃO]</b>")).toBe(true);
    expect(text).toContain("<i>Migrar DNS &lt;prod&gt;</i>");
  });
});
