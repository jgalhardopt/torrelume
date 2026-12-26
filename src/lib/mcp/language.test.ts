/**
 * @vitest-environment node
 *
 * Text a model or a script reads stays in English on every install (this suite runs the Portuguese
 * one); only the names of the app and its owner are the instance's.
 */
import { describe, expect, it } from "vitest";

import { mandateCapabilitySchema } from "@/lib/contracts/mandate";

import { toolsFor } from "./tools";

describe("MCP texts", () => {
  const text = JSON.stringify(toolsFor(mandateCapabilitySchema.options));

  it("are English and name the instance's owner and app", () => {
    expect(text).toContain("waiting on Alex (HITL)");
    expect(text).toContain("Torrelume renders it");
    expect(text).not.toMatch(/[ãõçáéíóúâêô]|\{owner\}|\{Owner\}|\{app\}/i);
  });

  it("say which zone the calendar assumes", () => {
    expect(text).toContain("midnight in Europe/Lisbon");
    expect(text).toContain("IANA zone. Default Europe/Lisbon.");
  });
});
