import { describe, expect, it } from "vitest";

import {
  INLINE_CANDIDATES,
  LIGAR,
  MORE_ITEMS,
  PHONE_COMMS,
  NAV_GROUP_LABEL,
  TRIAGEM_LABEL,
  currentNav,
  inlineMoreCount,
  isInMore,
  startsGroup,
} from "./nav-items";

describe("currentNav", () => {
  it("is the view on the home page", () => {
    expect(currentNav("/", "canvas")).toBe("canvas");
    expect(currentNav("/", "list")).toBe("lista");
  });

  it("is the route elsewhere, nested routes included", () => {
    expect(currentNav("/sala", "canvas")).toBe("sala");
    expect(currentNav("/approvals", "canvas")).toBe("approvals");
    expect(currentNav("/settings/keys", "list")).toBe("settings");
    expect(currentNav("/manual", "canvas")).toBe("manual");
    expect(currentNav("/calendario", "list")).toBe("calendario");
    expect(currentNav("/correio", "list")).toBe("correio");
    expect(currentNav("/contactos", "list")).toBe("contactos");
    expect(currentNav("/contactos/organizacoes/x", "list")).toBe("contactos");
  });

  it("is nothing for a page that is not a destination, or a lookalike path", () => {
    expect(currentNav("/dev/components", "canvas")).toBeNull();
    expect(currentNav("/activityx", "canvas")).toBeNull();
  });
});

describe("Themed groups", () => {
  it("lists Comunicação, Supervisão and Sistema in that order, each group together", () => {
    expect(MORE_ITEMS.map((item) => [item.key, item.group])).toEqual([
      ["atlas", "comms"],
      ["correio", "comms"],
      ["calendario", "comms"],
      ["contactos", "comms"],
      ["activity", "oversight"],
      ["analytics", "oversight"],
      ["sentinela", "oversight"],
      ["search", "system"],
      ["settings", "system"],
      ["manual", "system"],
    ]);
    expect(INLINE_CANDIDATES.slice(0, 3).map((item) => item.key)).toEqual([
      "atlas",
      "correio",
      "calendario",
    ]);
    expect(isInMore("atlas", true)).toBe(true);
    expect(isInMore("calendario", true)).toBe(true);
  });

  it("starts a group where the group changes, never before the first entry", () => {
    const [atlas, correio, , , activity] = MORE_ITEMS;
    expect(startsGroup(atlas!, undefined)).toBe(false);
    expect(startsGroup(correio!, atlas)).toBe(false);
    expect(startsGroup(activity!, MORE_ITEMS[3])).toBe(true);
  });

  it("names the groups in pt-PT and the unfiled tasks Triagem", () => {
    expect(NAV_GROUP_LABEL).toEqual({
      work: "Trabalho",
      attention: "À espera de ti",
      comms: "Comunicação",
      oversight: "Supervisão",
      system: "Sistema",
    });
    expect(TRIAGEM_LABEL).toBe("Triagem");
  });
});

describe("isInMore", () => {
  it("is true for every Mais entry, and for the canvas and the list on a phone only", () => {
    for (const item of MORE_ITEMS) expect(isInMore(item.key, false)).toBe(true);
    expect(isInMore("canvas", false)).toBe(false);
    expect(isInMore("canvas", true)).toBe(true);
    // The phone opens on Sala; Lista is a row of Mais there, a bar icon elsewhere.
    expect(isInMore("lista", true)).toBe(true);
    expect(isInMore("lista", false)).toBe(false);
    expect(isInMore(null, true)).toBe(false);
  });
});

describe("Mais entries shown inline when they fit", () => {
  it("leaves Pesquisa in the menu (the bar has its own search button)", () => {
    expect(INLINE_CANDIDATES.map((item) => item.key)).not.toContain("search");
    expect(INLINE_CANDIDATES.length).toBe(MORE_ITEMS.length - 1);
  });

  it("takes candidates in order while they fit, never skipping one", () => {
    expect(inlineMoreCount(1000, 500, [100, 100, 100])).toBe(3);
    expect(inlineMoreCount(750, 500, [100, 100, 100])).toBe(2);
    expect(inlineMoreCount(700, 500, [100, 300, 50])).toBe(1);
    expect(inlineMoreCount(400, 500, [100])).toBe(0);
  });

  it("shows nothing extra before the widths are measured", () => {
    expect(inlineMoreCount(1000, 500, [0, 0])).toBe(0);
    expect(inlineMoreCount(0, 0, [80])).toBe(0);
  });

  it("an entry shown inline no longer marks Mais on desktop; the phone ignores the bar", () => {
    expect(isInMore("activity", false, ["activity"])).toBe(false);
    expect(isInMore("manual", false, ["activity"])).toBe(true);
    expect(isInMore("activity", true, ["activity"])).toBe(true);
  });
});

describe("Comms on the phone's top bar, Ligar everywhere", () => {
  it("puts Atlas, Correio and Agenda on the phone bar, in menu order; Contactos stays in Mais", () => {
    expect(PHONE_COMMS.map((item) => item.key)).toEqual(["atlas", "correio", "calendario"]);
  });

  it("calls through the ⌘K address, which waits for a second tap", () => {
    expect(LIGAR.href).toBe("/atlas?ligar=1");
  });
});
