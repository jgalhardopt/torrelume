/**
 * No way out: in a demo build nothing but this app's own port on this machine can be dialled, and
 * no name can be looked up. The features that reach out are refused before they get here; this is
 * the wall behind them, for the one somebody forgets.
 *
 * It patches Node itself, so it holds for every library in the process: `fetch`, `node:https`,
 * imapflow, nodemailer, a WebSocket. A blocked call fails the way an unreachable host does, through
 * the socket's `error` event, so callers handle it as they already do.
 */
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

export class DemoNetworkBlocked extends Error {
  readonly code = "EDEMOBLOCKED";
  constructor() {
    super("The demo cannot reach other services.");
    this.name = "DemoNetworkBlocked";
  }
}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|::1|::ffff:127(\.\d{1,3}){3})$/i;
const isLoopback = (host: unknown): boolean =>
  host === undefined ||
  host === null ||
  host === "" ||
  (typeof host === "string" && LOOPBACK.test(host));

type Target = { readonly port?: unknown; readonly host?: unknown; readonly path?: unknown };

/** The forms of `socket.connect()`: options, `port[, host]`, a path, and Node's own `[options, cb]`. */
export function connectTarget(args: readonly unknown[]): Target {
  const [first, second] = args;
  if (Array.isArray(first)) return connectTarget(first);
  if (typeof first === "object" && first !== null) return first as Target;
  if (typeof first === "string" && !/^\d+$/.test(first)) return { path: first };
  return { port: first, host: typeof second === "string" ? second : undefined };
}

export function isAllowedTarget(target: Target, ownPort: number): boolean {
  // A path is a Unix socket: another program on this machine.
  if (target.path !== undefined && target.path !== null) return false;
  return (
    Number.isInteger(ownPort) &&
    ownPort > 0 &&
    Number(target.port) === ownPort &&
    isLoopback(target.host)
  );
}

const INSTALLED = Symbol.for("torrelume.demo.network");
type Callable = (...args: unknown[]) => unknown;
type Patchable = Record<string, unknown>;

/** Installs the wall. `ownPort` is read on every call: Next sets `PORT` when it starts to listen. */
export function blockNetwork(ownPort: () => number = () => Number(process.env.PORT)): void {
  const holder = globalThis as unknown as Record<symbol, boolean | undefined>;
  if (holder[INSTALLED]) return;
  holder[INSTALLED] = true;

  const connect = net.Socket.prototype.connect as unknown as Callable;
  (net.Socket.prototype as unknown as Patchable).connect = function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    if (isAllowedTarget(connectTarget(args), ownPort())) return connect.apply(this, args);
    process.nextTick(() => this.destroy(new DemoNetworkBlocked()));
    return this;
  };

  const refuseCallback = (...args: unknown[]): void => {
    const callback = args.at(-1);
    if (typeof callback === "function")
      process.nextTick(() => (callback as Callable)(new DemoNetworkBlocked()));
    else throw new DemoNetworkBlocked();
  };
  const refusePromise = async (): Promise<never> => {
    throw new DemoNetworkBlocked();
  };
  const QUERY = /^(lookup|lookupService|reverse|resolve\w*)$/;
  const replace = (object: object, refusal: Callable, exceptLoopback: boolean): void => {
    for (const name of Object.getOwnPropertyNames(object)) {
      if (!QUERY.test(name)) continue;
      const original = (object as Patchable)[name];
      if (typeof original !== "function") continue;
      Object.defineProperty(object, name, {
        configurable: true,
        writable: true,
        enumerable: true,
        value(this: unknown, ...args: unknown[]) {
          // The app's own server looks up the name it listens on.
          if (exceptLoopback && name === "lookup" && isLoopback(args[0])) {
            return (original as Callable).apply(this, args);
          }
          return refusal(...args);
        },
      });
    }
  };
  replace(dns, refuseCallback, true);
  replace(dns.promises, refusePromise, true);
  // The resolvers speak UDP by themselves, without a net or dgram socket.
  replace(dns.Resolver.prototype, refuseCallback, false);
  replace(Object.getPrototypeOf(dns.Resolver.prototype) as object, refuseCallback, false);
  replace(dns.promises.Resolver.prototype, refusePromise, false);
  replace(Object.getPrototypeOf(dns.promises.Resolver.prototype) as object, refusePromise, false);

  for (const name of ["send", "connect"]) {
    (dgram.Socket.prototype as unknown as Patchable)[name] = () => {
      throw new DemoNetworkBlocked();
    };
  }
  // `import { lookup } from "node:dns"` sees the replacements too.
  syncBuiltinESMExports();
}
