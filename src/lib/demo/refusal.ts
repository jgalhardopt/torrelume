import { tr } from "@/i18n/common";

/**
 * What a visitor cannot do in the demo: anything that holds a secret or reaches another service.
 * One error, with one sentence, wherever it is raised.
 */
export const DEMO_REFUSED_CODE = "DEMO";

export type DemoRefusalReason = "feature" | "full" | "busy" | "too_long";

export function demoRefusalMessage(reason: DemoRefusalReason = "feature"): string {
  switch (reason) {
    case "full":
      return tr("This demo sandbox is full. It resets after 30 minutes without use.");
    case "busy":
      return tr("Too many new demo sandboxes from your network. Try again in a few minutes.");
    case "too_long":
      return tr("That text is too long for the demo.");
    default:
      return tr("Not available in the demo.");
  }
}

export class DemoRefused extends Error {
  readonly code = DEMO_REFUSED_CODE;
  readonly reason: DemoRefusalReason;

  constructor(reason: DemoRefusalReason = "feature") {
    super(demoRefusalMessage(reason));
    this.name = "DemoRefused";
    this.reason = reason;
  }
}

/**
 * By code, not `instanceof`: the store lives on `globalThis` and keeps the classes of the bundle that
 * made it, so a refusal may come from another copy of this module than the one that catches it.
 */
export const isDemoRefused = (error: unknown): error is DemoRefused =>
  error instanceof Error && (error as { code?: unknown }).code === DEMO_REFUSED_CODE;
