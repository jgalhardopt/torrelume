/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import {
  ATTEMPTS_PER_CODE,
  ATTEMPTS_PER_GUEST,
  createLoginGuard,
  GUESTS_PER_CODE,
  codeLength,
  failuresPerDay,
  maxGuessesPerCode,
  maxGuessesPerDay,
  NONCE_TTL_MS,
  SHARED_LIMIT,
  createLoginGuards,
  DIGITS_FOR_PEOPLE,
} from "./login-guard";

const MINUTE = 60_000;

function setup(digits = 8) {
  let clock = Date.UTC(2026, 0, 5, 12);
  const slept: number[] = [];
  const options = {
    now: () => clock,
    sleep: async (ms: number) => {
      slept.push(ms);
    },
    digits: () => digits,
  };
  const guard = createLoginGuard(options);
  return {
    guard,
    slept,
    restart: () => createLoginGuard(options),
    pass: (ms: number) => {
      clock += ms;
    },
  };
}

/** A browser that asked for a code and got one. */
function browser(guard: ReturnType<typeof createLoginGuard>): string {
  const nonce = guard.nonceFor(undefined);
  expect(guard.maySend(nonce)).toBe(true);
  guard.sent(nonce);
  return nonce;
}

const count = (times: number, attempt: () => boolean): number =>
  Array.from({ length: times }, attempt).filter(Boolean).length;

describe("the nonce", () => {
  it("is new for a new browser, kept for a known one, and never an odd value", () => {
    const { guard } = setup();
    const nonce = guard.nonceFor(undefined);
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(guard.nonceFor(undefined)).not.toBe(nonce);
    expect(guard.nonceFor(nonce)).toBe(nonce);
    expect(guard.nonceFor("<script>")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("checking a code", () => {
  it("allows ten attempts for one code, whatever address they come from; the 11th is refused", () => {
    const { guard } = setup();
    const nonce = browser(guard);
    expect(count(ATTEMPTS_PER_CODE, () => guard.mayCheck(nonce))).toBe(10);
    expect(guard.mayCheck(nonce)).toBe(false);
  });

  it("starts again with the next code", () => {
    const { guard, pass } = setup();
    const nonce = browser(guard);
    count(6, () => guard.mayCheck(nonce));
    // One that comes without the pause leaves what is left.
    expect(guard.maySend(nonce)).toBe(true);
    guard.sent(nonce);
    expect(count(20, () => guard.mayCheck(nonce))).toBe(ATTEMPTS_PER_CODE - 6);
    expect(guard.maySend(nonce)).toBe(false);
    pass(2 * 60_000);
    expect(guard.maySend(nonce)).toBe(true);
    guard.sent(nonce);
    expect(count(20, () => guard.mayCheck(nonce))).toBe(ATTEMPTS_PER_CODE);
  });

  it("gives everybody without a valid nonce one small budget", () => {
    const { guard } = setup();
    const forged = () => guard.nonceFor(undefined);
    expect(count(500, () => guard.mayCheck(forged()))).toBe(SHARED_LIMIT.limit);
    expect(guard.mayCheck(undefined)).toBe(false);
  });

  it("does not let that budget, once used up, stop the browser that asked for the code", () => {
    const { guard } = setup();
    const owner = browser(guard);
    count(500, () => guard.mayCheck(undefined));
    expect(guard.mayCheck(owner)).toBe(true);
  });

  it("counts an expired nonce as none", () => {
    const { guard, pass } = setup();
    const nonce = browser(guard);
    count(500, () => guard.mayCheck(undefined));
    pass(NONCE_TTL_MS);
    expect(guard.mayCheck(nonce)).toBe(false);
  });

  it("knows no nonce after a restart, and still checks a code from the shared budget", () => {
    const { guard, restart } = setup();
    const nonce = browser(guard);
    count(ATTEMPTS_PER_CODE, () => guard.mayCheck(nonce));
    const fresh = restart();
    expect(count(500, () => fresh.mayCheck(nonce))).toBe(SHARED_LIMIT.limit);
  });

  it("bounds the guesses of somebody who knows the address and has endless addresses", () => {
    const { guard, pass } = setup();
    let guesses = 0;
    let codes = 0;
    let nonce = guard.nonceFor(undefined);
    for (let second = 0; second < 24 * 3600; second += 1) {
      if (second % 60 === 0) {
        // A new browser is the best strategy once the free resends are gone; try both.
        const other = guard.nonceFor(undefined);
        const winner = guard.maySend(nonce) ? nonce : guard.maySend(other) ? other : null;
        if (winner !== null) {
          guard.sent(winner);
          nonce = winner;
          codes += 1;
        }
      }
      if (guard.mayCheck(nonce)) guesses += 1;
      if (guard.mayCheck(undefined)) guesses += 1;
      pass(1000);
    }
    // One day of it: under 1 in 10,000 against an 8-digit code.
    expect(codes).toBeLessThan(600);
    expect(guesses).toBeLessThan(10_000);
  });
});

describe("a request while the last code is alive", () => {
  it("gives that browser four attempts of its own, once", () => {
    const { guard } = setup();
    browser(guard);
    const late = guard.nonceFor(undefined);
    expect(guard.maySend(late)).toBe(false);
    expect(guard.joinLast(late, "net-a")).toBe(true);
    count(500, () => guard.mayCheck(undefined));
    expect(count(20, () => guard.mayCheck(late))).toBe(ATTEMPTS_PER_GUEST);
    // Asking again gives no new ones for the same code.
    expect(guard.joinLast(late, "net-a")).toBe(false);
    expect(guard.mayCheck(late)).toBe(false);
  });

  it("has one place per network and ten in all, so a few addresses cannot fill them", () => {
    const { guard } = setup();
    browser(guard);
    const join = (network: string | null) => guard.joinLast(guard.nonceFor(undefined), network);
    expect(count(50, () => join("net-a"))).toBe(1);
    expect(Array.from({ length: 30 }, (_, n) => join(`net-${n}`)).filter(Boolean)).toHaveLength(
      GUESTS_PER_CODE - 1,
    );
    // Without a proxy header nobody's network is known: only the number is limited.
    const { guard: other } = setup();
    browser(other);
    expect(count(50, () => other.joinLast(other.nonceFor(undefined), null))).toBe(GUESTS_PER_CODE);
  });

  it("keeps the place when a new code replaces the old one", () => {
    const { guard, pass } = setup();
    browser(guard);
    const late = guard.nonceFor(undefined);
    guard.joinLast(late, "net-a");
    count(20, () => guard.mayCheck(late));
    pass(MINUTE);
    browser(guard);
    expect(count(20, () => guard.mayCheck(late))).toBe(ATTEMPTS_PER_GUEST);
  });

  it("never allows more guesses at one code than it says, whoever asks from wherever", () => {
    const { guard, pass } = setup();
    let most = 0;
    let guesses = 0;
    const known: string[] = [];
    for (let second = 0; second < 4 * 3600; second += 1) {
      const nonce = guard.nonceFor(undefined);
      if (second % 5 === 0) {
        const winner = [nonce, ...known.slice(-3)].find((n) => guard.maySend(n));
        if (winner !== undefined && second % 60 === 0) {
          guard.sent(winner, `net-${second}`);
          guesses = 0;
        } else {
          if (winner !== undefined) guard.notSent();
          guard.joinLast(nonce, `net-${second}`);
        }
        known.push(nonce);
      }
      for (const n of [undefined, ...known.slice(-150)]) if (guard.mayCheck(n)) guesses += 1;
      most = Math.max(most, guesses);
      pass(1000);
    }
    expect(maxGuessesPerCode(8)).toBe(90);
    expect(most).toBeGreaterThan(ATTEMPTS_PER_CODE + ATTEMPTS_PER_GUEST);
    expect(most).toBeLessThanOrEqual(maxGuessesPerCode(8));
    // Under one in a million for each code.
    expect(maxGuessesPerCode(8) / 10 ** 8).toBeLessThan(1e-6);
  });
});

describe("the length of the codes", () => {
  it("is what the install says, and the auth server's default when it says nothing usable", () => {
    expect(codeLength("8")).toBe(8);
    for (const value of [undefined, "", "eight", "4", "80", "7.5"])
      expect(codeLength(value)).toBe(6);
  });

  it("gives places to other browsers from 8 digits up only", () => {
    for (const [digits, joins] of [
      [6, false],
      [7, false],
      [8, true],
    ] as const) {
      const { guard } = setup(digits);
      browser(guard);
      const late = guard.nonceFor(undefined);
      expect(guard.joinLast(late, "net-a"), String(digits)).toBe(joins);
      // Without a place it draws on the shared budget, like everybody.
      expect(count(500, () => guard.mayCheck(late))).toBe(
        joins ? ATTEMPTS_PER_GUEST : SHARED_LIMIT.limit,
      );
    }
    expect(maxGuessesPerCode(6)).toBe(50);
  });
});

describe("a whole day of attack", () => {
  /** Endless addresses, every slot, every place, every guess the guard allows. */
  function attack(digits: number, hours: number) {
    const { guard, pass } = setup(digits);
    let guesses = 0;
    let codes = 0;
    let holder = guard.nonceFor(undefined);
    let joined: string[] = [];
    for (let at = 0; at < hours * 3600; at += 10) {
      if (at % 60 === 0) {
        const other = guard.nonceFor(undefined);
        const winner = guard.maySend(holder) ? holder : guard.maySend(other) ? other : null;
        if (winner !== null) {
          guard.sent(winner, `net-${at}`);
          holder = winner;
          codes += 1;
        }
      }
      const guest = guard.nonceFor(undefined);
      if (guard.joinLast(guest, `guest-${at}`)) joined = [...joined, guest].slice(-20);
      for (const nonce of [holder, undefined, ...joined]) {
        while (guard.mayCheck(nonce)) guesses += 1;
      }
      pass(10_000);
    }
    return { guard, guesses, codes, holder, pass };
  }

  it.each([
    // Digits, the most guesses in a day, and the chance that gives somebody who never pauses.
    [6, 2_360, 1 / 420],
    [8, 3_860, 1 / 25_000],
  ])("with %i digits brings at most %i guesses", (digits, most, chance) => {
    expect(maxGuessesPerDay(digits)).toBe(most);
    const { guesses, codes } = attack(digits, 24);
    expect(guesses).toBeGreaterThan(failuresPerDay(digits));
    expect(guesses).toBeLessThanOrEqual(most);
    expect(codes).toBeGreaterThan(150);
    expect(maxGuessesPerDay(digits) / 10 ** digits).toBeLessThan(chance);
  });

  it("then leaves only the browser the living code was sent for, until the day has passed", () => {
    const { guard, pass } = attack(8, 24);
    // Somebody else: no place, no shared budget.
    const late = guard.nonceFor(undefined);
    expect(guard.joinLast(late, "net-owner")).toBe(false);
    expect(guard.mayCheck(late)).toBe(false);
    expect(guard.mayCheck(undefined)).toBe(false);
    // The browser that gets the next slot.
    pass(8 * MINUTE);
    const owner = browser(guard);
    expect(count(20, () => guard.mayCheck(owner))).toBe(ATTEMPTS_PER_CODE);
    // A sign-in clears the pauses and the places, not the day's count.
    guard.signedIn();
    expect(guard.mayCheck(undefined)).toBe(false);
    pass(25 * 60 * MINUTE);
    expect(guard.mayCheck(undefined)).toBe(true);
  });

  it("does not count a check that ended in a sign-in", () => {
    const { guard } = setup(6);
    for (let n = 0; n < failuresPerDay(6) + 10; n += 1) {
      expect(guard.mayCheck(browser(guard))).toBe(true);
      guard.signedIn();
    }
  });
});

describe("sending a code", () => {
  it("grows the pause between codes, but never beyond the life of the last one", () => {
    const { guard, pass } = setup();
    const waits: number[] = [];
    for (let n = 0; n < 9; n += 1) {
      let waited = 0;
      while (!guard.maySend(guard.nonceFor(undefined))) {
        pass(MINUTE);
        waited += 1;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([0, 1, 1, 2, 4, 8, 8, 8, 8]);
    expect(Math.max(...waits) * MINUTE).toBeLessThan(NONCE_TTL_MS);
  });

  it("lets a browser with a valid nonce ask again twice without that pause", () => {
    const { guard, pass } = setup();
    for (let n = 0; n < 5; n += 1) {
      while (!guard.maySend(guard.nonceFor(undefined))) pass(MINUTE);
    }
    pass(8 * MINUTE);
    const owner = browser(guard);
    expect(guard.maySend(guard.nonceFor(undefined))).toBe(false);
    for (const expected of [true, true, false]) {
      const allowed = guard.maySend(owner);
      expect(allowed).toBe(expected);
      if (allowed) guard.sent(owner);
    }
  });

  it("does not count a send that failed, and forgets everything after a sign-in", () => {
    const { guard } = setup();
    expect(guard.maySend(guard.nonceFor(undefined))).toBe(true);
    guard.notSent();
    browser(guard);
    count(500, () => guard.mayCheck(undefined));
    guard.signedIn();
    expect(guard.mayCheck(undefined)).toBe(true);
    expect(guard.maySend(guard.nonceFor(undefined))).toBe(true);
  });
});

describe("pacing", () => {
  it("makes an answer without a call take about as long as the last calls did", async () => {
    const { guard, slept, pass } = setup();
    for (let n = 0; n < 30; n += 1) {
      const startedAt = Date.UTC(2026, 0, 5, 12) + n * 2000;
      pass(2000);
      guard.measured("send", startedAt);
    }
    await guard.pace("send", Date.UTC(2026, 0, 5, 12) + 30 * 2000);
    // Somewhat longer, so that a real call is over by then and cannot be told apart.
    expect(slept[0]).toBeGreaterThan(2500);
    expect(slept[0]).toBeLessThan(3100);
  });
});

describe("several people (ADR-0032 D9)", () => {
  it("share the day's failures, and nothing else", () => {
    const guards = createLoginGuards({ now: () => 1_000_000, digits: () => 8 });
    const [owner, ana] = [guards.of("owner@example.com"), guards.of("ana@example.com")];
    expect(guards.of(" Owner@Example.com")).toBe(owner);

    const [one, two] = [owner.nonceFor(undefined), ana.nonceFor(undefined)];
    expect(owner.maySend(one)).toBe(true);
    owner.sent(one);
    // Her code does not wait for the owner's, and the owner's place is not taken by it.
    expect(ana.maySend(two)).toBe(true);
    ana.sent(two);
    for (let i = 0; i < ATTEMPTS_PER_CODE; i += 1) expect(owner.mayCheck(one)).toBe(true);
    expect(owner.mayCheck(one)).toBe(false);
    expect(ana.mayCheck(two)).toBe(true);
  });

  it("a stranger who uses up the attempts takes nobody's place at the code", () => {
    let now = Date.UTC(2026, 0, 5, 12);
    const guard = createLoginGuards({ now: () => now, digits: () => 8 }).of("a@example.com");
    const [owner, stranger] = [guard.nonceFor(undefined), guard.nonceFor(undefined)];
    expect(guard.maySend(owner)).toBe(true);
    guard.sent(owner, "203.0.113.9");
    now += 61_000;
    expect(guard.maySend(stranger)).toBe(true);
    guard.sent(stranger, "198.51.100.7");
    while (guard.mayCheck(stranger));
    // Asking again brings the owner no new code, and the newest one can still be typed.
    expect(guard.maySend(owner)).toBe(false);
    expect(guard.joinLast(owner, "203.0.113.9")).toBe(true);
    expect(guard.mayCheck(owner, "203.0.113.9")).toBe(true);
  });

  it("nor do two browsers that take turns", () => {
    let now = Date.UTC(2026, 0, 5, 12);
    const guard = createLoginGuards({ now: () => now, digits: () => 8 }).of("a@example.com");
    const pair = [guard.nonceFor(undefined), guard.nonceFor(undefined)];
    let guesses = 0;
    for (let minute = 0; minute < 24 * 60; minute += 1, now += 60_000) {
      for (let turn = 0; turn < 6; turn += 1) {
        const nonce = pair[turn % 2]!;
        if (guard.maySend(nonce)) guard.sent(nonce);
        while (guard.mayCheck(nonce)) guesses += 1;
      }
    }
    expect(guesses).toBeLessThanOrEqual(maxGuessesPerDay(8));
  });

  it("asking again without the pause brings no more guesses in a day", () => {
    let now = Date.UTC(2026, 0, 5, 12);
    const guard = createLoginGuards({ now: () => now, digits: () => 8 }).of("a@example.com");
    let guesses = 0;
    // A new browser at every pause, from as many addresses as it likes, with both codes it may skip the pause for.
    for (let minute = 0; minute < 24 * 60; minute += 1, now += 60_000) {
      const nonce = guard.nonceFor(undefined);
      for (let send = 0; send < 3 && guard.maySend(nonce); send += 1) {
        guard.sent(nonce);
        while (guard.mayCheck(nonce)) guesses += 1;
      }
    }
    expect(guesses).toBeGreaterThan(1_000);
    expect(guesses + failuresPerDay(8)).toBeLessThanOrEqual(maxGuessesPerDay(8));
  });

  it("one network cannot use up the day for the others", () => {
    let now = Date.UTC(2026, 0, 5, 12);
    const guards = createLoginGuards({ now: () => now, digits: () => 8 });
    const people = ["a", "b", "c", "d", "e"].map((name) => guards.of(`${name}@example.com`));
    // A stranger asks first at every address all day, and tries from a second browser as well.
    for (let slot = 0; slot < 180; slot += 1) {
      for (const guard of people) {
        const [first, second] = [guard.nonceFor(undefined), guard.nonceFor(undefined)];
        if (guard.maySend(first)) guard.sent(first, "198.51.100.7");
        guard.joinLast(second, "198.51.100.7");
        for (const nonce of [first, second, undefined])
          for (let n = 0; n < 20; n += 1) guard.mayCheck(nonce, "198.51.100.7");
      }
      now += 8 * 60_000;
    }
    // Somebody else, who did not get to ask first, still has a place at the living code.
    const ana = people[0]!;
    const late = ana.nonceFor(undefined);
    if (!ana.maySend(late)) expect(ana.joinLast(late, "203.0.113.9")).toBe(true);
    else ana.sent(late, "203.0.113.9");
    expect(ana.mayCheck(late, "203.0.113.9")).toBe(true);
  });

  it("are not many more chances for a stranger, with codes of 8 digits", () => {
    expect(maxGuessesPerDay(DIGITS_FOR_PEOPLE, 10) / 1e8).toBeLessThan(1 / 4_000);
    expect(maxGuessesPerDay(6, 10) / 1e6).toBeGreaterThan(1 / 60);
  });
});
