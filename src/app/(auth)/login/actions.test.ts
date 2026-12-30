import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimit } from "@/lib/ratelimit";
import { OTP_COOKIE_NAME } from "@/lib/supabase/routing";

/**
 * ADR-0015 — the two-step email-OTP login.
 *
 * `requestLoginCode` must cap how many emails one caller can trigger (the rule of
 * the code send) and never reveal whether the address is the admin's. `verifyLoginCode` caps the
 * guessable half, refuses malformed input before any call, stamps the 7-day freshness cookie on
 * success and sanitises `next`.
 */
let forwardedFor = "203.0.113.7";
/** The cookie jar of the browser that calls the action. */
let jar = new Map<string, string>();
const cookieSet = vi.fn((name: string, value: string, options: { maxAge?: number }) => {
  if (options.maxAge === 0) jar.delete(name);
  else jar.set(name, value);
});
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": forwardedFor }),
  cookies: async () => ({
    set: cookieSet,
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
  }),
}));

// The real guard on a clock the tests move; it waits for nobody, but says how long it would.
let clock = 0;
let digits = 8;
const waited: number[] = [];
const guards = vi.hoisted(() => ({ fresh: () => {} }));
vi.mock("./login-guard", async (importOriginal) => {
  const real = await importOriginal<typeof import("./login-guard")>();
  let all: ReturnType<typeof real.createLoginGuards>;
  guards.fresh = () => {
    all = real.createLoginGuards({
      now: () => clock,
      sleep: async (ms) => {
        waited.push(ms);
      },
      digits: () => digits,
    });
  };
  guards.fresh();
  return {
    ...real,
    get loginGuards() {
      return all;
    },
  };
});

type OtpOutcome = { error: { message: string; code?: string } | null };
const accepted = async (): Promise<OtpOutcome> => ({ error: null });
const refusedCode = async (): Promise<OtpOutcome> => ({ error: { message: "invalid" } });
const signInWithOtp = vi.fn(accepted);
const verifyOtp = vi.fn<(...args: unknown[]) => Promise<OtpOutcome>>(accepted);

// Only the client without cookies can send a code, and only the one with cookies can check it.
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { verifyOtp } }),
}));
vi.mock("@/lib/supabase/anon", () => ({
  createAnonClient: () => ({ auth: { signInWithOtp } }),
}));

/** The people the owner let in. */
const MEMBER = "ana@example.com";
const PEOPLE = Array.from({ length: 10 }, (_, i) => `person${i}@example.com`);
vi.mock("@/lib/people/sign-in", () => ({
  maySignIn: async (email: string, admin: string) =>
    email === admin || email === MEMBER || PEOPLE.includes(email),
}));

const { requestLoginCode, verifyLoginCode } = await import("./actions");
const { maxGuessesPerCode, NONCE_COOKIE, PEOPLE_SENDS_PER_HOUR } = await import("./login-guard");

const ADMIN = "owner@example.com";

/** The last freshness mark that was set. */
const mark = () => cookieSet.mock.calls.filter(([name]) => name === OTP_COOKIE_NAME).at(-1);
const IDLE = { status: "idle", message: "" } as const;

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  // Reset, not clear: an outcome one test sets must not reach the next, in any order.
  cookieSet.mockClear();
  jar = new Map();
  guards.fresh();
  digits = 8;
  waited.length = 0;
  clock = Date.now();
  signInWithOtp.mockReset().mockImplementation(accepted);
  verifyOtp.mockReset().mockImplementation(accepted);
  resetRateLimit();
  forwardedFor = "203.0.113.7";
  vi.stubEnv("ADMIN_EMAIL", ADMIN);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.mocked(console.error).mockRestore();
  vi.mocked(console.warn).mockRestore();
  vi.unstubAllEnvs();
});

describe("requestLoginCode", () => {
  it("sends the admin five codes, then refuses the sixth without sending", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await requestLoginCode(IDLE, form({ email: ADMIN }));
      expect(result.status).toBe("code");
      clock += 8 * 60_000;
    }
    expect(signInWithOtp).toHaveBeenCalledTimes(5);
    // The code email, not a link: no `emailRedirectTo` ever (ADR-0015).
    expect(signInWithOtp).toHaveBeenLastCalledWith({
      email: ADMIN,
      options: { shouldCreateUser: true },
    });

    const blocked = await requestLoginCode(IDLE, form({ email: ADMIN }));

    expect(blocked.status).toBe("error");
    expect(blocked.message).toContain("Demasiados pedidos");
    expect(signInWithOtp).toHaveBeenCalledTimes(5);
  });

  it("answers a stranger with the same generic message and sends nothing", async () => {
    const result = await requestLoginCode(IDLE, form({ email: "someone@else.example" }));

    expect(result.status).toBe("code");
    expect(result.message).toContain("Se este endereço tiver acesso");
    expect(signInWithOtp).not.toHaveBeenCalled();
  });

  it("reports a failed send without leaking detail", async () => {
    signInWithOtp.mockResolvedValue({ error: { message: "quota" } });

    const result = await requestLoginCode(IDLE, form({ email: ADMIN }));

    expect(result.status).toBe("error");
    expect(result.message).toContain("Não foi possível enviar");
  });

  it("is not blocked for the admin by any number of strangers", async () => {
    for (let n = 1; n <= 200; n += 1) {
      forwardedFor = `198.51.${n >> 7}.${n % 128}`;
      await requestLoginCode(IDLE, form({ email: "someone@else.example" }));
    }
    forwardedFor = "203.0.113.7";

    expect((await requestLoginCode(IDLE, form({ email: ADMIN }))).status).toBe("code");
    expect(signInWithOtp).toHaveBeenCalledTimes(1);
  });

  it("counts a caller by the hop the proxy wrote, whatever the client puts in front", async () => {
    for (let n = 0; n < 5; n += 1) {
      forwardedFor = `10.0.0.${n}, 203.0.113.7`;
      await requestLoginCode(IDLE, form({ email: ADMIN }));
      clock += 8 * 60_000;
    }
    forwardedFor = "10.0.0.99, 203.0.113.7";

    expect((await requestLoginCode(IDLE, form({ email: ADMIN }))).status).toBe("error");
    expect(signInWithOtp).toHaveBeenCalledTimes(5);
  });

  it("answers and sets the cookie alike for the admin and a stranger", async () => {
    // The action and the guard on one clock.
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    signInWithOtp.mockImplementation(async () => {
      clock += 900;
      return { error: null };
    });
    const admin = await requestLoginCode(IDLE, form({ email: ADMIN }));
    const [adminCookie] = cookieSet.mock.calls;
    jar = new Map();
    cookieSet.mockClear();
    const stranger = await requestLoginCode(IDLE, form({ email: "someone@else.example" }));

    expect(stranger).toEqual(admin);
    expect(cookieSet.mock.calls[0]?.[0]).toBe(adminCookie?.[0]);
    expect(cookieSet.mock.calls[0]?.[1]).toHaveLength(43);
    expect(cookieSet.mock.calls[0]?.[2]).toEqual(adminCookie?.[2]);
    expect(adminCookie?.[2]).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/login" });
    // The auth server took 900 ms for the admin; the stranger waits about as long.
    expect(waited.at(-1)).toBeGreaterThan(600);
    vi.mocked(Date.now).mockRestore();
  });

  it("does not tell a stranger that the auth server wants a pause", async () => {
    signInWithOtp.mockResolvedValue({
      error: { message: "wait", code: "over_email_send_rate_limit" },
    });
    const result = await requestLoginCode(IDLE, form({ email: ADMIN }));
    expect(result).toEqual({
      status: "code",
      message: expect.stringContaining("Se este endereço"),
    });

    // An install that shows the address anyway says what is going on.
    vi.stubEnv("LOGIN_PREFILL_EMAIL", "1");
    const open = await requestLoginCode(IDLE, form({ email: ADMIN }));
    expect(open.message).toContain("Espera um minuto");
  });

  it("slows down whoever keeps asking for the admin's address from new places", async () => {
    for (let n = 1; n <= 60; n += 1) {
      forwardedFor = `198.51.100.${n}`;
      jar = new Map();
      const result = await requestLoginCode(IDLE, form({ email: ADMIN }));
      expect(result.status).toBe("code");
      clock += 10_000;
    }
    // Ten minutes of it: codes at 0, 1, 2, 4 and 8 minutes, not sixty.
    expect(signInWithOtp).toHaveBeenCalledTimes(5);
  });

  it("says so, on the page and in the log, when the install has no admin address", async () => {
    vi.stubEnv("ADMIN_EMAIL", "");

    const result = await requestLoginCode(IDLE, form({ email: ADMIN }));

    expect(result.status).toBe("error");
    expect(result.message).toContain("npm run setup");
    expect(signInWithOtp).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("ADMIN_EMAIL"));
  });
});

describe("two hours of somebody who knows the address", () => {
  const MINUTE = 60_000;

  /** An auth server: one living code, a minute between mails, ten minutes of life. */
  function authServer() {
    const state = { code: "", at: -Infinity, guesses: 0, most: 0, mails: 0 };
    signInWithOtp.mockImplementation(async () => {
      if (clock - state.at < MINUTE) {
        return { error: { message: "wait", code: "over_email_send_rate_limit" } };
      }
      state.mails += 1;
      state.code = String(10_000_000 + state.mails);
      state.at = clock;
      state.guesses = 0;
      return { error: null };
    });
    verifyOtp.mockImplementation(async (...args: unknown[]) => {
      const { token } = args[0] as { token: string };
      state.guesses += 1;
      state.most = Math.max(state.most, state.guesses);
      const right = token === state.code && clock - state.at < 10 * MINUTE;
      return { error: right ? null : { message: "invalid" } };
    });
    return state;
  }

  it.each([1, 4, 9, 33, 64, 95, 119])(
    "the owner who arrives after %i minutes signs in with the mailed code",
    async (arrival) => {
      vi.spyOn(Date, "now").mockImplementation(() => clock);
      const start = Date.UTC(2026, 0, 5, 12);
      clock = start;
      const server = authServer();
      const addresses = [
        "198.51.100.1",
        "198.51.100.2",
        "198.51.100.3",
        "198.51.100.4",
        "2001:db8::1",
      ];
      const askedAt = new Map<string, number[]>();
      const recent = (address: string) =>
        (askedAt.get(address) ?? []).filter((at) => clock - at < 15 * MINUTE);
      /** A request from this address, in a new browser, if its own limit allows one more. */
      const ask = async (address: string) => {
        if (recent(address).length >= 5) return;
        askedAt.set(address, [...recent(address), clock]);
        forwardedFor = address;
        jar = new Map();
        await requestLoginCode(IDLE, form({ email: ADMIN }));
      };
      const mailed: number[] = [];
      const pause = () =>
        ([0, 1, 1, 2, 4][mailed.filter((at) => clock - at < 60 * MINUTE).length] ?? 8) * MINUTE;
      let ownerJar = new Map<string, string>();
      const results: string[] = [];

      for (let second = 0; second < arrival * 60 + 240; second += 5) {
        clock = start + second * 1000;
        // Takes every send slot the moment it opens, from the address that asked least.
        if (clock - (mailed.at(-1) ?? -Infinity) >= pause()) {
          const [first, ...others] = addresses.toSorted(
            (x, y) => recent(x).length - recent(y).length,
          );
          const before = server.mails;
          await ask(first!);
          if (server.mails > before) mailed.push(clock);
          // Then a place at that code for the others, keeping requests back for the next slots.
          for (const address of others) if (recent(address).length < 3) await ask(address);
        }
        // And the shared budget, as fast as the limits per address allow.
        for (const address of addresses) {
          forwardedFor = address;
          jar = new Map();
          await verifyLoginCode(IDLE, form({ email: ADMIN, code: "00000000" }));
        }
        // The owner asks for a code, and types the newest one in the mailbox a little later.
        const waited = second - arrival * 60;
        if (waited < 0 || results.includes("ok")) continue;
        forwardedFor = "203.0.113.7";
        jar = ownerJar;
        if (waited === 0) {
          const asked = await requestLoginCode(IDLE, form({ email: ADMIN }));
          expect(asked.status).toBe("code");
          expect(asked.message).toContain("código mais recente");
        } else if (waited % 40 === 0) {
          const answer = await verifyLoginCode(IDLE, form({ email: ADMIN, code: server.code }));
          results.push(answer.status);
        }
        ownerJar = jar;
      }

      expect(results.at(-1)).toBe("ok");
      expect(results.length).toBeLessThanOrEqual(2);
      expect(server.most).toBeLessThanOrEqual(maxGuessesPerCode(8));
      vi.mocked(Date.now).mockRestore();
    },
  );

  it("with 6 digits gives up exactly that: a browser without a slot has the shared budget only", async () => {
    digits = 6;
    await requestLoginCode(IDLE, form({ email: ADMIN }));
    verifyOtp.mockImplementation(refusedCode);
    for (let n = 1; n <= 40; n += 1) {
      forwardedFor = `198.51.100.${n}`;
      jar = new Map();
      await verifyLoginCode(IDLE, form({ email: ADMIN, code: "111111" }));
    }
    // The owner, a little late, with the right code: not checked. `npm run admin:code` is the way in.
    verifyOtp.mockClear().mockImplementation(accepted);
    forwardedFor = "203.0.113.7";
    jar = new Map();
    await requestLoginCode(IDLE, form({ email: ADMIN }));
    const answer = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "123456" }));
    expect(answer.status).toBe("error");
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("tells an install that shows the address that the last code still works", async () => {
    vi.stubEnv("LOGIN_PREFILL_EMAIL", "1");
    await requestLoginCode(IDLE, form({ email: ADMIN }));
    forwardedFor = "198.51.100.9";
    jar = new Map();
    const late = await requestLoginCode(IDLE, form({ email: ADMIN }));
    // The form for the code shows only with this status.
    expect(late.status).toBe("code");
    expect(late.message).toContain("o último ainda funciona");
    expect(signInWithOtp).toHaveBeenCalledTimes(1);
  });
});

describe("verifyLoginCode", () => {
  it("verifies the code, stamps the 7-day cookie and returns the sanitised next", async () => {
    const result = await verifyLoginCode(
      IDLE,
      form({ email: ADMIN, code: "123456", next: "/analytics" }),
    );

    expect(verifyOtp).toHaveBeenCalledWith({ type: "email", email: ADMIN, token: "123456" });
    expect(result).toEqual({ status: "ok", message: "", next: "/analytics" });
    expect(cookieSet).toHaveBeenCalledWith(
      OTP_COOKIE_NAME,
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        maxAge: 7 * 24 * 60 * 60,
        path: "/",
      }),
    );
  });

  // The fallback is the start page (ADR-0020 decision 8), no longer `/`.
  it("collapses a malicious next to the start page", async () => {
    const result = await verifyLoginCode(
      IDLE,
      form({ email: ADMIN, code: "123456", next: "//evil.example" }),
    );

    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.next).toBe("/sala");
  });

  it("marks the freshness cookie Secure, except on an explicit http:// site", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com");
    await verifyLoginCode(IDLE, form({ email: ADMIN, code: "123456" }));
    expect(mark()?.[2]).toMatchObject({ secure: true });

    // The browser drops a Secure cookie there, and the code step would never end.
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://192.168.1.10:3000");
    await verifyLoginCode(IDLE, form({ email: ADMIN, code: "123456" }));
    expect(mark()?.[2]).toMatchObject({ secure: false });
  });

  it("is not blocked for the admin by wrong codes from other addresses", async () => {
    for (let n = 1; n <= 100; n += 1) {
      forwardedFor = `198.51.100.${n}`;
      await verifyLoginCode(IDLE, form({ email: "someone@else.example", code: "123456" }));
      await verifyLoginCode(IDLE, form({ email: ADMIN, code: "1" }));
    }
    forwardedFor = "203.0.113.7";

    const result = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "123456" }));
    expect(result.status).toBe("ok");
    expect(verifyOtp).toHaveBeenCalledTimes(1);
  });

  it("lets many addresses try one code ten times in all", async () => {
    await requestLoginCode(IDLE, form({ email: ADMIN }));
    verifyOtp.mockImplementation(refusedCode);
    for (let n = 1; n <= 200; n += 1) {
      forwardedFor = `198.51.100.${n}`;
      const result = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "11111111" }));
      expect(result.message).toContain("Código inválido");
    }
    expect(verifyOtp).toHaveBeenCalledTimes(10);
  });

  it("lets the owner in while a stranger who knows the address uses up the shared budget", async () => {
    await requestLoginCode(IDLE, form({ email: ADMIN }));
    const owner = jar;

    verifyOtp.mockImplementation(refusedCode);
    for (let n = 1; n <= 200; n += 1) {
      forwardedFor = `198.51.100.${n}`;
      jar = new Map([[NONCE_COOKIE, "A".repeat(43)]]);
      await verifyLoginCode(IDLE, form({ email: ADMIN, code: "11111111" }));
    }
    expect(verifyOtp).toHaveBeenCalledTimes(20);

    forwardedFor = "203.0.113.7";
    jar = owner;
    verifyOtp.mockImplementation(accepted);
    expect((await verifyLoginCode(IDLE, form({ email: ADMIN, code: "12345678" }))).status).toBe(
      "ok",
    );
    expect(jar.has(NONCE_COOKIE)).toBe(false);
  });

  it("never charges the shared budget for another address", async () => {
    for (let n = 1; n <= 100; n += 1) {
      forwardedFor = `198.51.100.${n}`;
      await verifyLoginCode(IDLE, form({ email: "someone@else.example", code: "12345678" }));
    }
    forwardedFor = "203.0.113.7";
    expect((await verifyLoginCode(IDLE, form({ email: ADMIN, code: "12345678" }))).status).toBe(
      "ok",
    );
  });

  it("accepts the 8-digit codes Supabase mints on some projects", async () => {
    const result = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "12345678", next: "/" }));

    expect(verifyOtp).toHaveBeenCalledWith({ type: "email", email: ADMIN, token: "12345678" });
    expect(result.status).toBe("ok");
  });

  it("refuses a malformed code before any call", async () => {
    const result = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "12ab34" }));

    expect(result.status).toBe("error");
    expect(result.message).toContain("Código inválido");
    expect(verifyOtp).not.toHaveBeenCalled();

    const tooShort = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "12345" }));
    expect(tooShort.status).toBe("error");
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("answers a wrong code and a stranger with the same refusal", async () => {
    verifyOtp.mockResolvedValue({
      error: { message: "token has expired or is invalid" },
    });

    const wrong = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "000000" }));
    expect(wrong.status).toBe("error");
    expect(wrong.message).toContain("Código inválido");

    const stranger = await verifyLoginCode(IDLE, form({ email: "a@b.example", code: "123456" }));
    expect(stranger.status).toBe("error");
    expect(stranger.message).toContain("Código inválido");
  });

  it("caps verification attempts per caller", async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await verifyLoginCode(IDLE, form({ email: ADMIN, code: "123456" }));
    }
    expect(verifyOtp).toHaveBeenCalledTimes(8);

    const blocked = await verifyLoginCode(IDLE, form({ email: ADMIN, code: "123456" }));

    expect(blocked.status).toBe("error");
    expect(blocked.message).toContain("Demasiados pedidos");
    expect(verifyOtp).toHaveBeenCalledTimes(8);
  });
});

describe("a person the owner let in (ADR-0032 D9)", () => {
  it("gets a code, and never makes an account by asking", async () => {
    const result = await requestLoginCode(IDLE, form({ email: ` ${MEMBER.toUpperCase()}` }));
    expect(result).toMatchObject({ status: "code" });
    expect(signInWithOtp).toHaveBeenCalledWith({
      email: MEMBER,
      options: { shouldCreateUser: false },
    });
  });

  it("signs in with it", async () => {
    await requestLoginCode(IDLE, form({ email: MEMBER }));
    const result = await verifyLoginCode(IDLE, form({ email: MEMBER, code: "12345678" }));
    expect(result.status).toBe("ok");
    expect(mark()).toBeDefined();
  });

  it("does not wait for a code the owner asked for, nor the owner for theirs", async () => {
    for (const [email, from] of [
      [ADMIN, "203.0.113.1"],
      [MEMBER, "203.0.113.2"],
    ] as const) {
      jar = new Map();
      forwardedFor = from;
      await requestLoginCode(IDLE, form({ email }));
    }
    expect(signInWithOtp).toHaveBeenCalledTimes(2);
  });

  it("is told the same as a stranger on an install that prints the owner's address", async () => {
    vi.stubEnv("LOGIN_PREFILL_EMAIL", "1");
    await requestLoginCode(IDLE, form({ email: MEMBER }));
    jar = new Map();
    forwardedFor = "203.0.113.9";
    const again = await requestLoginCode(IDLE, form({ email: MEMBER }));
    jar = new Map();
    const stranger = await requestLoginCode(IDLE, form({ email: "someone@else.example" }));
    expect(again).toEqual(stranger);
  });

  it("cannot use up the mail limit the owner's code needs, however many are asked for", async () => {
    let sent = 0;
    for (let i = 0; i < 60; i += 1) {
      jar = new Map();
      forwardedFor = `198.51.100.${i}`;
      clock += 50_000;
      const who = PEOPLE[i % PEOPLE.length]!;
      await requestLoginCode(IDLE, form({ email: who }));
      sent = signInWithOtp.mock.calls.length;
    }
    expect(sent).toBeLessThanOrEqual(PEOPLE_SENDS_PER_HOUR);
    await requestLoginCode(IDLE, form({ email: ADMIN }));
    expect(signInWithOtp).toHaveBeenCalledTimes(sent + 1);
  });

  it("shares an office line with nine others", async () => {
    for (const email of PEOPLE) {
      jar = new Map();
      expect((await requestLoginCode(IDLE, form({ email }))).status).toBe("code");
    }
    expect(signInWithOtp).toHaveBeenCalledTimes(PEOPLE.length);
  });

  it("uses none of the shared codes when no mail went out", async () => {
    signInWithOtp.mockResolvedValue({
      error: { message: "x", code: "over_email_send_rate_limit" },
    });
    for (let i = 0; i < 2 * PEOPLE_SENDS_PER_HOUR; i += 1) {
      jar = new Map();
      forwardedFor = `198.51.100.${i}`;
      await requestLoginCode(IDLE, form({ email: PEOPLE[i % PEOPLE.length]! }));
    }
    signInWithOtp.mockReset().mockImplementation(accepted);
    await requestLoginCode(IDLE, form({ email: MEMBER }));
    expect(signInWithOtp).toHaveBeenCalledTimes(1);
  });

  it("counts a send that may have gone out, whatever the answer was", async () => {
    signInWithOtp.mockResolvedValue({ error: { message: "x", code: "unexpected_failure" } });
    for (let i = 0; i < 2 * PEOPLE_SENDS_PER_HOUR; i += 1) {
      jar = new Map();
      forwardedFor = `198.51.100.${i}`;
      await requestLoginCode(IDLE, form({ email: PEOPLE[i % PEOPLE.length]! }));
    }
    expect(signInWithOtp.mock.calls.length).toBeLessThanOrEqual(PEOPLE_SENDS_PER_HOUR);
  });

  it("always leaves a code that works, and codes for the others, however often one address is asked for", async () => {
    const sentAt: number[] = [];
    signInWithOtp.mockImplementation(async () => {
      sentAt.push(clock);
      return { error: null };
    });
    for (let minute = 0; minute < 180; minute += 1) {
      jar = new Map();
      forwardedFor = `198.51.100.${minute % 250}`;
      await requestLoginCode(IDLE, form({ email: PEOPLE[0]! }));
      clock += 60_000;
    }
    const gaps = sentAt.slice(1).map((at, i) => at - sentAt[i]!);
    expect(Math.max(...gaps)).toBeLessThan(10 * 60_000);
    const lastHour = sentAt.filter((at) => clock - at < 60 * 60_000).length;
    expect(lastHour).toBeLessThanOrEqual(8);
    await requestLoginCode(IDLE, form({ email: MEMBER }));
    expect(signInWithOtp).toHaveBeenLastCalledWith(expect.objectContaining({ email: MEMBER }));
  });

  it("gets a first code even when a stranger keeps asking for three others", async () => {
    for (let minute = 0; minute < 58; minute += 1) {
      for (const email of PEOPLE.slice(0, 3)) {
        jar = new Map();
        forwardedFor = `198.51.${email.length}.${minute}`;
        await requestLoginCode(IDLE, form({ email }));
      }
      clock += 60_000;
    }
    for (const email of PEOPLE.slice(3)) {
      jar = new Map();
      forwardedFor = "203.0.113.50";
      await requestLoginCode(IDLE, form({ email }));
      expect(signInWithOtp).toHaveBeenLastCalledWith(expect.objectContaining({ email }));
    }
  });

  it("gets a new code at once after a failed mail, and after using the last one", async () => {
    signInWithOtp.mockResolvedValue({ error: { message: "x", code: "unexpected_failure" } });
    for (let i = 0; i < 2; i += 1) await requestLoginCode(IDLE, form({ email: MEMBER }));
    signInWithOtp.mockReset().mockImplementation(accepted);
    for (let i = 0; i < 3; i += 1) {
      jar = new Map();
      forwardedFor = `198.51.100.${i}`;
      await requestLoginCode(IDLE, form({ email: MEMBER }));
      await verifyLoginCode(IDLE, form({ email: MEMBER, code: "12345678" }));
    }
    expect(signInWithOtp).toHaveBeenCalledTimes(3);
  });
});
