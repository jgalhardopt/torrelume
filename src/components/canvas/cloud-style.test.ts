import { describe, expect, it } from "vitest";
import type { ProjectStats } from "@/lib/data/types";
import {
  CLOUD_BASE_SIZE,
  CLOUD_DENSITY_MAX,
  CLOUD_DENSITY_MIN,
  CLOUD_MAX_SIZE,
  HEAT_GRADIENT,
  aiRing,
  blendTealToTerracotta,
  cloudStyle,
  cloudTone,
  formatCountdown,
} from "./cloud-style";

const stats = (over: Partial<ProjectStats> = {}): ProjectStats => ({
  project_id: "p1",
  pending_count: 0,
  hitl_count: 0,
  ai_working_count: 0,
  highest_priority: null,
  nearest_deadline: null,
  done_count: 0,
  archived_count: 0,
  ...over,
});

describe("cloudTone — docs/03 §2–3 ramp", () => {
  it("is idle when nothing is open", () => {
    expect(cloudTone(stats())).toBe("idle");
  });

  it("follows the most urgent open task", () => {
    expect(cloudTone(stats({ pending_count: 3, highest_priority: "low" }))).toBe("low");
    expect(cloudTone(stats({ pending_count: 3, highest_priority: "medium" }))).toBe("medium");
    expect(cloudTone(stats({ pending_count: 3, highest_priority: "high" }))).toBe("high");
    expect(cloudTone(stats({ pending_count: 3, highest_priority: "urgent" }))).toBe("urgent");
  });

  it("lets HITL override any priority", () => {
    expect(cloudTone(stats({ pending_count: 9, highest_priority: "low", hitl_count: 1 }))).toBe(
      "urgent",
    );
  });

  it("degrades to idle when an open task has no priority", () => {
    expect(cloudTone(stats({ pending_count: 2, highest_priority: null }))).toBe("idle");
  });
});

describe("cloudStyle size — docs/03 §3", () => {
  it("starts at the 160px base", () => {
    expect(cloudStyle(stats()).size).toBe(CLOUD_BASE_SIZE);
  });

  it("adds 4px per pending task", () => {
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "low" })).size).toBe(164);
    expect(cloudStyle(stats({ pending_count: 10, highest_priority: "low" })).size).toBe(200);
  });

  it("caps at 320px, which is exactly 40 pending tasks", () => {
    expect(cloudStyle(stats({ pending_count: 40, highest_priority: "low" })).size).toBe(
      CLOUD_MAX_SIZE,
    );
    expect(cloudStyle(stats({ pending_count: 400, highest_priority: "low" })).size).toBe(
      CLOUD_MAX_SIZE,
    );
  });
});

describe("cloudStyle density — docs/03 §3", () => {
  it("runs from 0.15 to 0.6 over the same 0…40 clamp", () => {
    expect(cloudStyle(stats()).density).toBeCloseTo(CLOUD_DENSITY_MIN, 5);
    expect(cloudStyle(stats({ pending_count: 20, highest_priority: "low" })).density).toBeCloseTo(
      (CLOUD_DENSITY_MIN + CLOUD_DENSITY_MAX) / 2,
      5,
    );
    expect(cloudStyle(stats({ pending_count: 99, highest_priority: "low" })).density).toBeCloseTo(
      CLOUD_DENSITY_MAX,
      5,
    );
  });
});

describe("cloudStyle colour — docs/03 §3", () => {
  it("paints a static teal border when nothing is open", () => {
    const style = cloudStyle(stats());
    expect(style.colour).toBe("#07e7cc");
    expect(style.isGradient).toBe(false);
    expect(style.pulseClass).toBeNull();
  });

  it("uses teal at 40% for low and teal-dim for medium", () => {
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "low" })).colour).toBe(
      "rgb(7 231 204 / 0.4)",
    );
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "medium" })).colour).toBe(
      "#059e8c",
    );
  });

  it("uses terracotta at 60% for high", () => {
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "high" })).colour).toBe(
      "rgb(226 114 91 / 0.6)",
    );
  });

  it("uses the full heat gradient for urgent and for HITL", () => {
    const urgent = cloudStyle(stats({ pending_count: 1, highest_priority: "urgent" }));
    expect(urgent.colour).toBe(HEAT_GRADIENT);
    expect(urgent.isGradient).toBe(true);

    const hitl = cloudStyle(stats({ pending_count: 1, highest_priority: "medium", hitl_count: 2 }));
    expect(hitl.colour).toBe(HEAT_GRADIENT);
  });
});

describe("cloudStyle pulse — docs/03 §2", () => {
  it("maps each priority to its pulse class", () => {
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "low" })).pulseClass).toBe(
      "pulse-low",
    );
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "medium" })).pulseClass).toBe(
      "pulse-medium",
    );
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "high" })).pulseClass).toBe(
      "pulse-high",
    );
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "urgent" })).pulseClass).toBe(
      "pulse-urgent",
    );
  });

  it("forces pulse-urgent whenever an agent is blocked on a human", () => {
    expect(
      cloudStyle(stats({ pending_count: 12, highest_priority: "low", hitl_count: 1 })).pulseClass,
    ).toBe("pulse-urgent");
  });
});

describe("blendTealToTerracotta", () => {
  it("returns pure teal at 0 and pure terracotta at 1", () => {
    expect(blendTealToTerracotta(0)).toBe("rgb(7 231 204)");
    expect(blendTealToTerracotta(1)).toBe("rgb(226 114 91)");
  });

  it("blends linearly in between and clamps out-of-range ratios", () => {
    expect(blendTealToTerracotta(0.5)).toBe("rgb(117 173 148)");
    expect(blendTealToTerracotta(-5)).toBe("rgb(7 231 204)");
    expect(blendTealToTerracotta(Number.NaN)).toBe("rgb(7 231 204)");
  });

  it("moves the cloud blend along the ramp", () => {
    expect(cloudStyle(stats()).heat).toBe(0);
    expect(cloudStyle(stats({ pending_count: 1, highest_priority: "urgent" })).heat).toBe(1);
  });
});

describe("formatCountdown", () => {
  const now = Date.parse("2026-09-16T12:00:00Z");

  it("has no chip without a deadline", () => {
    expect(formatCountdown(null, now)).toBeNull();
    expect(formatCountdown("not-a-date", now)).toBeNull();
  });

  it("phrases the span through formatDeadline (days from 48 h, then hours)", () => {
    expect(formatCountdown("2026-09-19T16:00:00Z", now)?.label).toBe("faltam 3 d");
    expect(formatCountdown("2026-09-16T17:30:00Z", now)?.label).toBe("faltam 5 h");
  });

  it("flags an overdue deadline", () => {
    const past = formatCountdown("2026-09-16T07:00:00Z", now);
    expect(past).toEqual({ label: "atrasado 5 h", overdue: true });
  });
});

describe("aiRing (docs/03 §3)", () => {
  it("is hidden when no AI task is in progress", () => {
    expect(aiRing(stats())).toEqual({
      visible: false,
      count: 0,
      spinning: false,
      blocked: false,
    });
  });

  it("is visible and spinning once agents are working", () => {
    expect(aiRing(stats({ ai_working_count: 3 }))).toEqual({
      visible: true,
      count: 3,
      spinning: true,
      blocked: false,
    });
  });

  it("flags blocked from hitl_count, independent of ai_working_count", () => {
    expect(aiRing(stats({ ai_working_count: 2, hitl_count: 1 })).blocked).toBe(true);
    expect(aiRing(stats({ ai_working_count: 0, hitl_count: 1 })).blocked).toBe(true);
    expect(aiRing(stats({ ai_working_count: 2, hitl_count: 0 })).blocked).toBe(false);
  });

  it("clamps a negative or fractional count defensively", () => {
    expect(aiRing(stats({ ai_working_count: -2 })).count).toBe(0);
    expect(aiRing(stats({ ai_working_count: 2.9 })).count).toBe(2);
  });
});
