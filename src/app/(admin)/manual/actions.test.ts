import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAdminUser } from "@/lib/supabase/session";

import { loadHelp } from "./actions";

vi.mock("@/lib/supabase/session", () => ({ getAdminUser: vi.fn() }));

describe("loadHelp", () => {
  beforeEach(() => vi.mocked(getAdminUser).mockReset());

  it("refuses without an admin session", async () => {
    vi.mocked(getAdminUser).mockResolvedValue(null);
    expect(await loadHelp()).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
  });

  it("gives the admin the short form of every section, not the full text", async () => {
    vi.mocked(getAdminUser).mockResolvedValue({ id: "admin" } as Awaited<
      ReturnType<typeof getAdminUser>
    >);
    const result = await loadHelp();
    if (!result.ok) throw new Error("expected the help");
    expect(result.sections.map((section) => section.id)).toContain("mandates");
    for (const section of result.sections) {
      expect(Object.keys(section).sort()).toEqual(["blocks", "id", "label", "title"]);
    }
  });
});
