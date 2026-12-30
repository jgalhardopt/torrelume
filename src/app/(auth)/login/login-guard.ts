import { createHash, randomBytes } from "node:crypto";

import { createRateLimiter, type RateLimiter } from "@/lib/ratelimit";

/**
 * The overall limits of the sign-in, on top of the per-caller ones in `actions.ts`.
 *
 * Per-caller limits alone let somebody with many addresses guess for ever; one shared limit lets
 * anybody lock the owner out. So attempts are counted per *browser that asked for a code*:
 *
 *  - Asking for a code gives the browser a random nonce in a cookie, whatever address was typed.
 *    Only a request that sent a code, or found one still alive, makes the nonce count.
 *  - The browser a code was sent for gets ten attempts at it (`sent`).
 *  - Sending: the pause between two codes grows, up to eight minutes. That is less than a code lives,
 *    so a refused request always leaves a valid code in the inbox. A browser with a valid nonce may
 *    ask again twice without waiting (the auth server still wants a minute between mails).
 *  - A browser that was refused for that reason gets four attempts of its own at the living code
 *    (`joinLast`): ten browsers per code, one per network. So whoever takes every send slot from a few
 *    addresses only mails the owner codes that work. When a new code replaces the old one, the
 *    browsers that waited keep their place.
 *  - Without a place (a code from `npm run admin:code`, another device): one small budget for
 *    everybody, charged only for the admin's address. Whoever knows the address can use it up.
 *
 * Places for others than the receiver exist only when the codes have 8 digits (`LOGIN_CODE_LENGTH`;
 * unknown counts as 6), because every place is more guesses:
 *
 *   digits   guesses at one code   failures in a day, then only the receiver   chance in a day
 *   8        90                    2,000                                       about 1 in 26,000
 *   6        50                    500                                         about 1 in 420
 *
 * (`maxGuessesPerCode`, `maxGuessesPerDay`; the last column is somebody who never pauses.) The day's
 * number counts failed checks over all codes. Past it only the browser the living code was sent for
 * may still check one, and nobody gets a code before the pause is over.
 *
 * What a stranger can still do. With 8 digits: take all ten places from more than ten networks, or
 * use up the day's failures, which takes five addresses about half a day. With 6 digits: take every
 * send slot and the shared budget from a few addresses, which locks out the owner who did not get a
 * slot. In each case the link that `npm run admin:code` prints still works: no limit touches it.
 *
 * One guard per address that may sign in (`createLoginGuards`): codes, pauses and places are each
 * address's own, so ten people do not lock each other out. The day's failures are counted over all of
 * them, so more people do not mean more guesses for strangers.
 *
 * In memory, per process, like `@/lib/ratelimit`. After a restart no nonce is known: a code that was
 * on its way is checked against the shared budget, which is empty again, and still works.
 */

/** As long as a code lives (`otp_expiry` in config.toml, GOTRUE_MAILER_OTP_EXP in the stack). */
export const NONCE_TTL_MS = 10 * 60_000;
export const ATTEMPTS_PER_CODE = 10;
export const SHARED_LIMIT = { limit: 20, windowMs: 15 * 60_000 } as const;
/** For a browser that asked while the last code was still alive. */
export const ATTEMPTS_PER_GUEST = 4;
export const GUESTS_PER_CODE = 10;
const FREE_RESENDS = 2;

/** From this length on, a guess is worth so little that more browsers may have some of their own. */
const LONG_CODE = 8;
/** Failed checks in 24 hours, over all codes. */
export const failuresPerDay = (digits: number): number => (digits >= LONG_CODE ? 2_000 : 500);

/** The most guesses one code can get. The shared budget's window may turn once while it lives. */
export const maxGuessesPerCode = (digits: number): number =>
  ATTEMPTS_PER_CODE +
  (digits >= LONG_CODE ? GUESTS_PER_CODE * ATTEMPTS_PER_GUEST : 0) +
  2 * SHARED_LIMIT.limit;

/**
 * The most guesses a day can bring, over all people who may sign in: the failures allowed to all
 * together, then the receivers' own at each address.
 */
export const maxGuessesPerDay = (digits: number, people = 1): number =>
  failuresPerDay(digits) +
  people * ((24 * 60) / LAST_PAUSE_MIN + PAUSE_MIN.length) * ATTEMPTS_PER_CODE;

/**
 * Other people sign in only where codes have this many digits. Each address is a target of its own:
 * with 6 digits and ten people, somebody who knows them all and never pauses would get in within
 * two months; with 8, in about thirteen years.
 */
export const DIGITS_FOR_PEOPLE = LONG_CODE;

/** How many digits the auth server mails, from the install's settings; 6, its default, if unknown. */
export function codeLength(value = process.env.LOGIN_CODE_LENGTH): number {
  const digits = Number(value ?? "");
  return Number.isInteger(digits) && digits >= 6 && digits <= 10 ? digits : 6;
}

const SENDS_WINDOW_MS = 60 * 60_000;
/** For everybody but the owner together. The rest of the auth server's 30 is the owner's. */
export const PEOPLE_SENDS_PER_HOUR = 18;
/** Of those, for addresses that already had one this hour. The others are first codes, for ten people. */
export const PEOPLE_REPEATS_PER_HOUR = 8;
/** Minutes since the last code before the next one, by how many were sent in the last hour. */
const LAST_PAUSE_MIN = 8;
const PAUSE_MIN = [0, 1, 1, 2, 4, LAST_PAUSE_MIN] as const;
const HOUR_MS = 60 * 60_000;
/** One more than a day, because the oldest hour is only partly inside it. */
const DAY_HOURS = 25;

export const NONCE_COOKIE = "torrelume-login";
const NONCE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** A browser's place at the living code. */
interface Entry {
  expiresAt: number;
  attempts: number;
  /** `ATTEMPTS_PER_CODE` for the browser the code was sent for, `ATTEMPTS_PER_GUEST` for others. */
  limit: number;
  resends: number;
  /** Where it asked from, or null when the server cannot tell. */
  network: string | null;
}

type Step = "send" | "check";

export interface LoginGuardOptions {
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Digits of the codes the auth server mails. */
  readonly digits?: () => number;
  /** What the guards of one install have in common. Absent = a guard on its own. */
  readonly common?: LoginCommon;
}

/**
 * How much of the day's failures may come from one network. Without this, one that knows five addresses uses
 * all of them up in half a day, and from then on only the browser that asked first gets in.
 */
export const FAILURES_PER_NETWORK = { limit: 200, windowMs: 24 * 60 * 60_000 } as const;

interface LoginCommon {
  /**
   * Checks that did not end in a sign-in, by hour. Not those of the browser a code was sent for: they have
   * a limit of their own (`maxGuessesPerDay` adds the two), and who asks first is often the stranger.
   */
  readonly failures: Map<number, number>;
  readonly networks: RateLimiter;
  /** How long the auth server takes, learnt from the real calls. */
  readonly typicalMs: Record<Step, number>;
}
const freshCommon = (now: () => number = () => Date.now()): LoginCommon => ({
  failures: new Map(),
  networks: createRateLimiter(now),
  typicalMs: { send: 700, check: 150 },
});

export type LoginGuard = ReturnType<typeof createLoginGuard>;

export function createLoginGuard({
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  digits = () => codeLength(),
  common: { failures, networks, typicalMs } = freshCommon(now),
}: LoginGuardOptions = {}) {
  const shared = createRateLimiter(now);
  /**
   * The places at the newest code, by hash, so a memory dump holds nothing a browser could send.
   * Nothing is taken out while that code lives, which is what bounds the guesses at it.
   */
  let nonces = new Map<string, Entry>();
  let codeAt = -Infinity;
  let sends: number[] = [];
  /** Browsers whose next code comes without the pause: it brings no new attempts. */
  const early = new Set<string>();
  /** Attempts by receivers since the last code that waited for the pause, whichever browser they came from. */
  let tried = 0;

  const hash = (nonce: string): string => createHash("sha256").update(nonce).digest("hex");

  const live = (nonce: string | undefined): Entry | undefined => {
    if (nonce === undefined) return undefined;
    const entry = nonces.get(hash(nonce));
    return entry !== undefined && entry.expiresAt > now() ? entry : undefined;
  };

  const countFailure = (by: number): void => {
    const hour = Math.floor(now() / HOUR_MS);
    failures.set(hour, Math.max(0, (failures.get(hour) ?? 0) + by));
    for (const old of failures.keys()) if (old <= hour - DAY_HOURS) failures.delete(old);
  };
  const dayIsUsedUp = (): boolean => {
    const hour = Math.floor(now() / HOUR_MS);
    let sum = 0;
    for (const [at, number] of failures) if (at > hour - DAY_HOURS) sum += number;
    return sum >= failuresPerDay(digits());
  };

  /** Adds a guest if there is a place for one more, and none from the same network. */
  const seat = (key: string, guest: Entry): boolean => {
    if (digits() < LONG_CODE) return false;
    let guests = 0;
    for (const entry of nonces.values()) {
      if (entry.limit === ATTEMPTS_PER_CODE) continue;
      guests += 1;
      if (guest.network !== null && entry.network === guest.network) return false;
    }
    if (guests >= GUESTS_PER_CODE) return false;
    nonces.set(key, guest);
    return true;
  };

  return {
    /** The browser's own nonce when it sent a usable one, else a new one. Set it on every answer. */
    nonceFor(cookie: string | undefined): string {
      return cookie !== undefined && NONCE_SHAPE.test(cookie)
        ? cookie
        : randomBytes(32).toString("base64url");
    },

    /** Whether a code may go out now. Takes the slot; give it back with `notSent`. */
    maySend(nonce: string): boolean {
      const at = now();
      sends = sends.filter((sent) => at - sent < SENDS_WINDOW_MS);
      const last = sends[sends.length - 1];
      const pause = (PAUSE_MIN[Math.min(sends.length, PAUSE_MIN.length - 1)] ?? 0) * 60_000;
      const entry = live(nonce);
      // With few attempts left, a new code would leave this browser worse off than its place at the old one,
      // and a stranger may be who used them.
      const enough = tried <= ATTEMPTS_PER_CODE - ATTEMPTS_PER_GUEST;
      const free = entry !== undefined && entry.resends < FREE_RESENDS && enough && !dayIsUsedUp();
      const waited = last === undefined || at - last >= pause;
      if (!free && !waited) return false;
      if (waited) early.delete(hash(nonce));
      else early.add(hash(nonce));
      sends.push(at);
      return true;
    },

    notSent(): void {
      sends.pop();
    },

    /**
     * A code went out for this browser: its attempts start again, and everybody else's do. After a code
     * without the pause they go on where they were, so there are never more than ten to a pause
     * (`maxGuessesPerDay` counts on that).
     */
    sent(nonce: string, network: string | null = null): void {
      const at = now();
      const key = hash(nonce);
      const before = live(nonce);
      const waiting = [...nonces].filter(([other, entry]) => other !== key && entry.expiresAt > at);
      codeAt = at;
      if (!early.delete(key)) tried = 0;
      nonces = new Map([
        [
          key,
          {
            expiresAt: at + NONCE_TTL_MS,
            attempts: tried,
            limit: ATTEMPTS_PER_CODE,
            resends: before === undefined ? 0 : before.resends + 1,
            network,
          },
        ],
      ]);
      // The browser the last code was for comes first in the map, so it is the first to keep a place.
      for (const [other, entry] of waiting) {
        seat(other, { ...entry, attempts: 0, limit: ATTEMPTS_PER_GUEST });
      }
    },

    /**
     * No code went out because the last one still works: gives this browser its own attempts at it.
     * False when no place or attempt is left; without a place the shared budget counts for it.
     */
    joinLast(nonce: string, network: string | null = null): boolean {
      const at = now();
      if (at - codeAt >= NONCE_TTL_MS) {
        // The code is from before a restart: nobody has a place at it yet.
        nonces = new Map();
        codeAt = at;
      }
      const known = nonces.get(hash(nonce));
      const expiresAt = at + NONCE_TTL_MS;
      if (known !== undefined) {
        known.expiresAt = expiresAt;
        return (
          known.attempts < known.limit && (known.limit === ATTEMPTS_PER_CODE || !dayIsUsedUp())
        );
      }
      if (dayIsUsedUp()) return false;
      return seat(hash(nonce), {
        expiresAt,
        attempts: 0,
        limit: ATTEMPTS_PER_GUEST,
        resends: FREE_RESENDS,
        network,
      });
    },

    /**
     * Charges one attempt for the admin's address. Never call it for another address. It counts as a
     * failure until `signedIn` says otherwise, so attempts under way at once cannot pass the limit.
     */
    mayCheck(nonce: string | undefined, network: string | null = null): boolean {
      const entry = live(nonce);
      const receiver = entry?.limit === ATTEMPTS_PER_CODE;
      if (!receiver && dayIsUsedUp()) return false;
      if (entry === undefined) {
        if (!shared.check("shared", SHARED_LIMIT).ok) return false;
      } else {
        if (entry.attempts >= entry.limit) return false;
        entry.attempts += 1;
      }
      if (receiver) {
        tried += 1;
        return true;
      }
      if (network !== null && !networks.check(network, FAILURES_PER_NETWORK).ok) return false;
      countFailure(1);
      return true;
    },

    /**
     * The owner is in, so whatever strangers used up no longer matters. The day's failures stay
     * counted: they bound what a stranger may try in a day, however often the owner signs in.
     */
    signedIn(nonce?: string): void {
      if (live(nonce)?.limit !== ATTEMPTS_PER_CODE) countFailure(-1);
      nonces = new Map();
      codeAt = -Infinity;
      sends = [];
      shared.reset();
    },

    /** Remembers how long a real call took. */
    measured(step: Step, startedAt: number): void {
      typicalMs[step] = Math.min(8_000, typicalMs[step] * 0.7 + (now() - startedAt) * 0.3);
    },

    /**
     * Waits until somewhat more time has passed than the last real calls took. Both kinds of answer go
     * through it, and a real call is over by then, so the time does not tell which one it was.
     */
    async pace(step: Step, startedAt: number): Promise<void> {
      const target = typicalMs[step] * (1.3 + Math.random() * 0.2);
      const left = target - (now() - startedAt);
      if (left > 0) await sleep(left);
    },
  };
}

interface PeopleSend {
  readonly at: number;
  readonly email: string;
  /** Not the address's first of the hour. */
  readonly again: boolean;
  /** False once it is used, or when nobody knows that it arrived. */
  living: boolean;
}
interface PeopleSlot {
  readonly notTried: () => void;
  readonly failed: () => void;
}

export type LoginGuards = ReturnType<typeof createLoginGuards>;

/** The guards of one install. */
export function createLoginGuards(options: Omit<LoginGuardOptions, "common"> = {}) {
  const common = freshCommon(options.now);
  const guards = new Map<string, LoginGuard>();
  const { now = () => Date.now() } = options;
  let peopleSends: PeopleSend[] = [];
  return {
    /**
     * May another code go to somebody other than the owner? The auth server has one mail limit for the
     * whole install (30 an hour in the stack), so without this a stranger who knows a few addresses could
     * use it up and lock everybody out, the owner too.
     *
     * An address's first code of the hour comes before anybody's second: codes asked for again have a
     * share of their own, so whoever keeps asking for some addresses takes nothing from the others.
     * After two codes an address waits until the last one is about to die.
     *
     * Takes a slot. `notTried` returns it when the auth server says it sent nothing; `failed` keeps it,
     * because a mail may have gone out, but nobody is told to look for it. A refusal says whether the
     * address has a `living` code.
     */
    takePeopleSlot(
      email: string,
    ): PeopleSlot | { readonly refused: true; readonly living: boolean } {
      const at = now();
      peopleSends = peopleSends.filter((sent) => at - sent.at < SENDS_WINDOW_MS);
      const own = peopleSends.filter((sent) => sent.email === email);
      const age = at - (own.findLast((sent) => sent.living)?.at ?? -Infinity);
      const again = own.length > 0;
      if (
        peopleSends.length >= PEOPLE_SENDS_PER_HOUR ||
        (again && peopleSends.filter((sent) => sent.again).length >= PEOPLE_REPEATS_PER_HOUR) ||
        (own.length >= 2 && age < NONCE_TTL_MS - 60_000)
      ) {
        return { refused: true, living: age < NONCE_TTL_MS };
      }
      const slot = { at, email, again, living: true };
      peopleSends.push(slot);
      return {
        notTried: () => {
          peopleSends = peopleSends.filter((sent) => sent !== slot);
        },
        failed: () => {
          slot.living = false;
        },
      };
    },

    /** Somebody signed in: the address's codes are used up, so the next one need not wait. */
    peopleSignedIn(email: string): void {
      for (const sent of peopleSends) if (sent.email === email) sent.living = false;
    },

    /** For what depends on no address: the cookie's nonce, and how long an answer takes. */
    general: createLoginGuard({ ...options, common }),

    /** The guard of one address. Only ask for one that may sign in: each is kept. */
    of(email: string): LoginGuard {
      const key = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
      let guard = guards.get(key);
      if (guard === undefined) {
        guard = createLoginGuard({ ...options, common });
        guards.set(key, guard);
      }
      return guard;
    },
  };
}

// On `globalThis`: Next may bundle this module more than once, and the limits must be one set.
const KEY = Symbol.for("torrelume.login-guards");
const holder = globalThis as unknown as Record<symbol, LoginGuards | undefined>;
export const loginGuards: LoginGuards = (holder[KEY] ??= createLoginGuards());
