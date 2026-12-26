/**
 * Does the demo see its visitors' addresses, or only its own proxy's? The limit on new sandboxes
 * counts them (`networkOf`), so with a wrong `DEMO_PROXY_HOPS` one busy visitor closes the demo to
 * everybody. Nothing else would show it: the app works, and refuses. So the log says at the start how
 * the address is read, and warns when the first visitors all seem to come from one private address.
 */
import { isPrivateAddress } from "../mail/ssrf";

/** Enough to tell a public demo from somebody trying it at home with two browsers. */
export const WATCHED_VISITORS = 5;

const hopsOf = (env: Readonly<Record<string, string | undefined>>): number => {
  const hops = Number(env.TRUSTED_PROXY_HOPS);
  return Number.isInteger(hops) && hops >= 1 && hops <= 10 ? hops : 1;
};

export function addressNote(env: Readonly<Record<string, string | undefined>>): string {
  const hops = hopsOf(env);
  const entry = hops === 1 ? "the last entry" : `entry ${hops} from the end`;
  const source = env.DEMO_PROXY_HOPS ? `DEMO_PROXY_HOPS=${env.DEMO_PROXY_HOPS}` : "the default";
  return `demo: a visitor's address is ${entry} of X-Forwarded-For (${source}: ${hops} ${hops === 1 ? "proxy" : "proxies"} in front). Set DEMO_PROXY_HOPS if that is not so.`;
}

export type AddressWatch = {
  see: (address: string | null, visitor: string | null) => void;
};

/** Judges the first `WATCHED_VISITORS` visitors, says at most one thing, then does nothing. */
export function createAddressWatch(warn: (text: string) => void): AddressWatch {
  const visitors = new Set<string>();
  let first: string | null | undefined;
  let done = false;
  return {
    see(address, visitor) {
      if (done || visitor === null) return;
      if (first === undefined) first = address;
      // One address of the outside, or two different ones: the visitors can be told apart.
      if (address !== first || (address !== null && !isPrivateAddress(address))) {
        done = true;
        visitors.clear();
        return;
      }
      visitors.add(visitor);
      if (visitors.size < WATCHED_VISITORS) return;
      done = true;
      visitors.clear();
      warn(
        address === null
          ? `demo: the first ${WATCHED_VISITORS} visitors came without a usable X-Forwarded-For entry, so new sandboxes are not limited per network. Put a proxy in front that sets it, and check DEMO_PROXY_HOPS.`
          : `demo: the first ${WATCHED_VISITORS} visitors all came from the private address ${address}. That is probably a proxy, and all visitors share one limit on new sandboxes. Set DEMO_PROXY_HOPS to the number of proxies in front.`,
      );
    },
  };
}

// On `globalThis`: pages, actions and routes are separate bundles with one set of visitors.
const KEY = Symbol.for("torrelume.demo.address-watch");
export function addressWatch(): AddressWatch {
  const holder = globalThis as unknown as Record<symbol, AddressWatch | undefined>;
  return (holder[KEY] ??= createAddressWatch((text) => console.warn(text)));
}
