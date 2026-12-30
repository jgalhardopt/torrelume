import { describe, expect, it } from "vitest";

import {
  matchesCreatorFilter,
  parseCreatorFilter,
  taskCreator,
  type TaskCreatorKind,
} from "./creator";
import type { TaskRow } from "./sort";

const t = (origin: string, source: string | null) =>
  ({ origin, source }) as Pick<TaskRow, "origin" | "source">;

describe("taskCreator", () => {
  it.each<[string, string | null, TaskCreatorKind, string]>([
    ["ui", null, "owner", "Alex"],
    ["mcp", "agent:builder-1", "agent", "builder-1"],
    ["mcp", null, "agent", "Agente"],
    ["hermes", "hermes:dev", "agent", "dev"],
    ["atlas", null, "atlas", "Atlas"],
    ["webhook", "atlas", "atlas", "Atlas"],
    ["webhook", "hermes:research", "agent", "research"],
    ["webhook", "agent:checker", "agent", "checker"],
    ["webhook", "n8n", "integration", "n8n"],
    ["webhook", null, "integration", "Integração"],
    ["share", null, "guest", "convidado"],
    ["seed", null, "system", "Sistema"],
  ])("%s / %s → %s %s", (origin, source, kind, label) => {
    expect(taskCreator(t(origin, source))).toEqual({ kind, label });
  });

  it("never reads a future origin as Alex", () => {
    expect(taskCreator(t("claude_code", "agent:mac")).kind).toBe("agent");
    expect(taskCreator(t("claude_code", null)).kind).toBe("system");
  });

  it("keeps labels short and on one line", () => {
    const label = taskCreator(t("webhook", `make\n${"x".repeat(80)}`)).label;
    expect(label.length).toBeLessThanOrEqual(40);
    expect(label).not.toMatch(/\n/);
  });
});

describe("matchesCreatorFilter", () => {
  it("all keeps everything; mine = Alex; agents = agents + Atlas", () => {
    expect(matchesCreatorFilter(t("share", null), "all")).toBe(true);
    expect(matchesCreatorFilter(t("ui", null), "mine")).toBe(true);
    expect(matchesCreatorFilter(t("mcp", "agent:x"), "mine")).toBe(false);
    expect(matchesCreatorFilter(t("mcp", "agent:x"), "agents")).toBe(true);
    expect(matchesCreatorFilter(t("atlas", null), "agents")).toBe(true);
    expect(matchesCreatorFilter(t("webhook", "make"), "agents")).toBe(false);
    expect(matchesCreatorFilter(t("ui", null), "agents")).toBe(false);
  });

  it("parses the URL value", () => {
    expect(parseCreatorFilter("mine")).toBe("mine");
    expect(parseCreatorFilter("agents")).toBe("agents");
    expect(parseCreatorFilter("x")).toBe("all");
    expect(parseCreatorFilter(null)).toBe("all");
  });
});

describe("a task that another person made (ADR-0032)", () => {
  const ana = "aaaaaaaa-0000-4000-8000-00000000000a";
  const hers = { origin: "ui", source: null, created_by: ana } as const;
  const his = { origin: "ui", source: null, created_by: null } as const;

  it("names them, never the owner", () => {
    expect(taskCreator(hers, { [ana]: "Ana" })).toEqual({ kind: "person", label: "Ana" });
    expect(taskCreator(hers)).toEqual({ kind: "person", label: "colega" });
    expect(taskCreator(his, { [ana]: "Ana" }).kind).toBe("owner");
  });

  it("is under Only mine for whoever made it", () => {
    expect(matchesCreatorFilter(hers, "mine")).toBe(false);
    expect(matchesCreatorFilter(hers, "mine", ana)).toBe(true);
    expect(matchesCreatorFilter(his, "mine", ana)).toBe(false);
    expect(matchesCreatorFilter(his, "mine")).toBe(true);
  });
});
