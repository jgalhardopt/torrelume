import { DEMO_MODE } from "./demo/flag";

/**
 * Feature kill-switches, read from the environment at module load.
 *
 * Semantics are deliberately "on unless explicitly disabled": an unset variable must not
 * silently turn a shipped feature off (a realtime canvas that quietly stops updating looks
 * identical to a broken one). Set the value to `0` or `false` to turn a feature off. Only
 * `NEXT_PUBLIC_*` names reach the browser bundle; never put a secret here.
 */

const isOff = (value: string | undefined): boolean => value === "0" || value === "false";

export type FeatureFlags = {
  /** Realtime subscriptions on the canvas and master list (M1+). `NEXT_PUBLIC_FLAG_REALTIME=0` disables. */
  readonly realtime: boolean;
};

export const flags: FeatureFlags = {
  // The demo sandbox has no Realtime server.
  realtime: !DEMO_MODE && !isOff(process.env.NEXT_PUBLIC_FLAG_REALTIME),
};
