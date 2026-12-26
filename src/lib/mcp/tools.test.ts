/**
 * @vitest-environment node
 *
 * The tool catalogue as a contract (docs/02 §7): which capability each tool needs, the
 * JSON Schema clients see, and the protocol helpers.
 */
import { describe, expect, it } from "vitest";

import { mandateCapabilitySchema } from "@/lib/contracts/mandate";

import {
  MCP_LATEST_PROTOCOL_VERSION,
  acceptsJson,
  isJsonContentType,
  negotiateProtocolVersion,
  parseIncoming,
} from "./protocol";
import { MCP_TOOLS, inputJsonSchema, taskListInputSchema, toolsFor } from "./tools";

describe("catalogue", () => {
  it("maps each tool to one D3 capability (docs/02 §7 table)", () => {
    expect(Object.fromEntries(MCP_TOOLS.map((tool) => [tool.name, tool.capability]))).toEqual({
      project_get: "project.read",
      task_list: "task.read",
      task_create: "task.write",
      task_update: "task.write",
      task_comment: "note.write",
      report_attach: "report.write",
      phase_set: "phase.write",
      approval_request: "approval.request",
      // (ADR-0023 D7)
      calendar_list: "calendar.read",
      calendar_create: "calendar.write",
      calendar_update: "calendar.write",
      calendar_cancel: "calendar.write",
    });
    for (const tool of MCP_TOOLS) {
      expect(mandateCapabilitySchema.options).toContain(tool.capability);
    }
  });

  // ADR-0026 amendment A1 — MCP serves mandates, and a mandate can never hold mail
  // access, so mail lives on the Agent API only (Atlas's global key). No tool, no capability.
  it("has no mail tool and no mail capability (ADR-0026 A1)", () => {
    for (const tool of MCP_TOOLS) {
      expect(tool.name).not.toMatch(/mail/i);
      expect(tool.capability).not.toMatch(/^mail/);
    }
    expect(mandateCapabilitySchema.options.filter((c) => c.startsWith("mail"))).toEqual([]);
    const everything = toolsFor(mandateCapabilitySchema.options).map((t) => t.name);
    expect(everything.filter((name) => /mail/i.test(name))).toEqual([]);
  });

  // ADR-0027 A3 — contacts are third-party data and Atlas is not a mandate, so they stay
  // on the Agent API (contacts:read / interactions:write on Atlas's key). No MCP CRM tool.
  it("has no contacts or conversations tool (ADR-0027 A3)", () => {
    const everything = toolsFor(mandateCapabilitySchema.options).map((t) => t.name);
    expect(everything.filter((name) => /contact|interaction|crm|situation/i.test(name))).toEqual(
      [],
    );
    expect(mandateCapabilitySchema.options.filter((c) => /contact|interaction/.test(c))).toEqual(
      [],
    );
  });

  it("names the audit action each tool's RPC writes", () => {
    expect(MCP_TOOLS.map((tool) => tool.action)).toEqual([
      "project.get",
      "task.list",
      "task.create",
      "task.update",
      "task.comment",
      "report.attach",
      "phase.set",
      "approval.request",
      "calendar.list",
      "calendar.create",
      "calendar.update",
      "calendar.cancel",
    ]);
  });

  it("a mandate without capabilities sees no tool", () => {
    expect(toolsFor([])).toEqual([]);
  });

  it("only the three read tools are read-only", () => {
    expect(
      MCP_TOOLS.filter((tool) => tool.annotations.readOnlyHint).map((tool) => tool.name),
    ).toEqual(["project_get", "task_list", "calendar_list"]);
  });

  it("only the calendar write tools reach outside torrelume (they email Alex's Gmail)", () => {
    expect(
      MCP_TOOLS.filter((tool) => tool.annotations.openWorldHint).map((tool) => tool.name),
    ).toEqual(["calendar_create", "calendar_update", "calendar_cancel"]);
  });
});

describe("input JSON Schema", () => {
  it("is a closed object, without $schema or format-shadowing patterns", () => {
    for (const tool of MCP_TOOLS) {
      const schema = inputJsonSchema(tool.input);
      const text = JSON.stringify(schema);
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);
      expect(text).not.toContain("$schema");
      expect(text).not.toContain('"format":"uuid","pattern"');
      expect(text.length).toBeLessThan(6000);
    }
  });

  it("documents the limits a model needs (task_list)", () => {
    const schema = inputJsonSchema(taskListInputSchema) as {
      properties: Record<string, { maximum?: number; description?: string }>;
      required: string[];
    };
    expect(schema.required).toEqual(["project_id"]);
    expect(schema.properties.limit?.maximum).toBe(100);
    expect(schema.properties.detail?.description).toContain("4000");
  });
});

describe("protocol helpers", () => {
  it("negotiates: same version when supported, latest otherwise", () => {
    expect(negotiateProtocolVersion("2025-03-26")).toBe("2025-03-26");
    expect(negotiateProtocolVersion("2025-11-25")).toBe("2025-11-25");
    expect(negotiateProtocolVersion("2024-11-05")).toBe(MCP_LATEST_PROTOCOL_VERSION);
    expect(negotiateProtocolVersion("")).toBe(MCP_LATEST_PROTOCOL_VERSION);
  });

  it("classifies requests, notifications and responses", () => {
    expect(parseIncoming({ jsonrpc: "2.0", id: 1, method: "ping" })).toMatchObject({
      ok: true,
      message: { kind: "request", id: 1, method: "ping", params: {} },
    });
    expect(parseIncoming({ jsonrpc: "2.0", method: "notifications/initialized" })).toMatchObject({
      ok: true,
      message: { kind: "notification" },
    });
    expect(parseIncoming({ jsonrpc: "2.0", id: 1, result: {} })).toMatchObject({
      ok: true,
      message: { kind: "response" },
    });
    expect(parseIncoming({ jsonrpc: "2.0", id: 1.5, method: "ping" })).toMatchObject({ ok: false });
    expect(parseIncoming({ jsonrpc: "2.0", id: 1, method: "ping", params: [1] })).toMatchObject({
      ok: false,
      id: 1,
    });
    expect(parseIncoming([])).toMatchObject({
      ok: false,
      message: expect.stringContaining("Batch"),
    });
    expect(parseIncoming("ping")).toMatchObject({ ok: false });
  });

  it("content negotiation", () => {
    expect(acceptsJson(null)).toBe(true);
    expect(acceptsJson("application/json, text/event-stream")).toBe(true);
    expect(acceptsJson("text/event-stream;q=1, application/*;q=0.5")).toBe(true);
    expect(acceptsJson("text/html")).toBe(false);
    expect(isJsonContentType("application/json; charset=utf-8")).toBe(true);
    expect(isJsonContentType("application/jsonp")).toBe(false);
    expect(isJsonContentType(null)).toBe(false);
  });
});
