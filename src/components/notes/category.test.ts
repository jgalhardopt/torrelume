import { describe, expect, it } from "vitest";
import { authorLabel, typedAuthorLabel } from "./category";

describe("authorLabel", () => {
  it("names the admin only by author_kind", () => {
    expect(authorLabel({ author_kind: "admin", author_label: "whatever" })).toBe("Alex");
  });

  it("never lets a guest's chosen name read as Alex, Sistema or Atlas", () => {
    for (const name of ["admin", "Alex", "owner", "system", "seed", "atlas", "agent:dev"]) {
      expect(authorLabel({ author_kind: "guest", author_label: name })).toBe(`Convidado: ${name}`);
    }
  });

  it("keeps the anonymous and old link shapes", () => {
    expect(authorLabel({ author_kind: "guest", author_label: ":anonymous" })).toBe("anónimo");
    expect(authorLabel({ author_kind: "guest", author_label: "link:4f2a9c11-aaaa" })).toBe(
      "link 4f2a9c…",
    );
  });

  it("always prefixes a caller-chosen agent name, whatever it looks like", () => {
    const names = [
      "Alex",
      "admin",
      "Atlas",
      "system",
      "Hermes dev",
      "anónimo",
      "ad\u200bmin",
      "at\u00adlas",
      "\uff21dmin",
    ];
    for (const name of names) {
      const shown = authorLabel({ author_kind: "agent", author_label: `agent:${name}` });
      expect(shown.startsWith("Agente: ")).toBe(true);
    }
    expect(authorLabel({ author_kind: "agent", author_label: "agent:ad\u200bmin" })).toBe(
      "Agente: admin",
    );
    expect(authorLabel({ author_kind: "agent", author_label: "agent:" })).toBe("Agente");
  });

  it("always prefixes a guest name and strips format characters", () => {
    for (const name of ["ad\u200bmin", "at\u00adlas", "Hermes dev", "anónimo", "Sis\u2060tema"]) {
      const shown = authorLabel({ author_kind: "guest", author_label: name });
      expect(shown.startsWith("Convidado: ")).toBe(true);
      expect(shown).not.toMatch(/\p{Cf}/u);
    }
  });

  // Line separators forced "Alex" onto a line of its own, away from the prefix, and
  // the Hangul fillers / blank Braille pattern are letters that draw nothing.
  it("folds line breaks to a space and drops letters that draw nothing", () => {
    expect(authorLabel({ author_kind: "guest", author_label: "x\u2028Alex" })).toBe(
      "Convidado: x Alex",
    );
    expect(authorLabel({ author_kind: "guest", author_label: "x\u2029\nAlex" })).toBe(
      "Convidado: x Alex",
    );
    for (const filler of ["\u3164", "\u115f", "\u1160", "\u2800", "\uffa0"]) {
      expect(
        authorLabel({ author_kind: "guest", author_label: `${filler}Al${filler}ex${filler}` }),
      ).toBe("Convidado: Alex");
      expect(typedAuthorLabel("agent", `${filler}${filler}`)).toBe("Agente");
    }
    expect(typedAuthorLabel("guest", "Clara \t  Maria")).toBe("Convidado: Clara Maria");
  });

  it("a typed name that looks like a sentinel is never read as one", () => {
    for (const name of [":anonymous", "link:abcdef123", "agent:atlas"]) {
      expect(typedAuthorLabel("guest", name)).toBe(`Convidado: ${name}`);
    }
    expect(typedAuthorLabel("agent", "link:x")).toBe("Agente: link:x");
    expect(typedAuthorLabel("agent", "agent:atlas")).toBe("Agente: agent:atlas");
    expect(typedAuthorLabel("guest", "ad\u200bmin")).toBe("Convidado: admin");
    // On a stored label the sentinels belong to the guest kind only; an agent's are not read.
    expect(authorLabel({ author_kind: "agent", author_label: "agent:link:x" })).toBe(
      "Agente: link:x",
    );
    expect(authorLabel({ author_kind: "agent", author_label: "agent::anonymous" })).toBe(
      "Agente: :anonymous",
    );
    expect(authorLabel({ author_kind: "guest", author_label: ":anonymous" })).toBe("anónimo");
  });

  it("only the admin kind reads as Alex", () => {
    expect(authorLabel({ author_kind: "guest", author_label: "Alex" })).toBe("Convidado: Alex");
    expect(authorLabel({ author_kind: "agent", author_label: "agent:Alex" })).toBe("Agente: Alex");
  });

  // The same `agent:atlas` row comes from the Agent API key "atlas" and from anyone
  // holding a share link who sends `X-Agent-Name: atlas`; only `share_link_id` tells them apart.
  it("marks an agent note that came through a share link, never like an API agent's", () => {
    const LINK = "4f2a9c11-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const viaKey = authorLabel({
      author_kind: "agent",
      author_label: "agent:atlas",
      share_link_id: null,
    });
    const viaLink = authorLabel({
      author_kind: "agent",
      author_label: "agent:atlas",
      share_link_id: LINK,
    });
    expect(viaKey).toBe("Agente: atlas");
    expect(viaLink).toBe("Agente (link): atlas");
    expect(viaLink).not.toBe(viaKey);

    for (const name of ["Atlas", "Alex", "admin", "Sistema", "ad\u200bmin"]) {
      const shown = authorLabel({
        author_kind: "agent",
        author_label: `agent:${name}`,
        share_link_id: LINK,
      });
      expect(shown.startsWith("Agente (link): ")).toBe(true);
    }
    expect(authorLabel({ author_kind: "agent", author_label: "agent:", share_link_id: LINK })).toBe(
      "Agente (link)",
    );
    // A guest is only ever a link holder: its label already says so.
    expect(authorLabel({ author_kind: "guest", author_label: "Clara", share_link_id: LINK })).toBe(
      "Convidado: Clara",
    );
    // The admin's own notes never carry a link.
    expect(authorLabel({ author_kind: "admin", author_label: "admin", share_link_id: null })).toBe(
      "Alex",
    );
  });

  it("shortens agent labels", () => {
    expect(authorLabel({ author_kind: "agent", author_label: "agent:dev" })).toBe("Agente: dev");
  });
});
