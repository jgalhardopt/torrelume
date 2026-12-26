/**
 * The one sandbox store of the process. On `globalThis`: the pages, the Server Actions and the route
 * handlers are separate bundles, and a module-level variable would give each its own visitors.
 */
import { createBaseline } from "../seed";
import { anchorOf } from "../visitor";
import { SandboxStore, type Baseline } from "./sandbox";

const KEY = Symbol.for("torrelume.demo.store");
/** Enough for the quarters of an hour that current visits began in. */
const MAX_BASELINES = 12;

export function cachedBaselines(create: (anchor: number) => Baseline): (at: number) => Baseline {
  const cache = new Map<number, Baseline>();
  return (at) => {
    const anchor = anchorOf(at);
    const baseline = cache.get(anchor) ?? create(anchor);
    cache.delete(anchor);
    cache.set(anchor, baseline);
    const [oldest] = cache.keys();
    if (cache.size > MAX_BASELINES && oldest !== undefined) cache.delete(oldest);
    return baseline;
  };
}

export function demoStore(): SandboxStore {
  const holder = globalThis as unknown as Record<symbol, SandboxStore | undefined>;
  return (holder[KEY] ??= new SandboxStore({ baseline: cachedBaselines(createBaseline) }));
}
