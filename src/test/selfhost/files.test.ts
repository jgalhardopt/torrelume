/**
 * @vitest-environment node
 *
 * What only a person would notice otherwise: the settings, the Docker stack and the login code have to
 * agree on a few numbers and names, and none of them may point to somebody's server.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NONCE_TTL_MS } from "@/app/(auth)/login/login-guard";
import { parseEnv } from "../../../scripts/setup.mjs";

const read = (file: string): string => readFileSync(join(process.cwd(), file), "utf8");
const example = read(".env.example");
const compose = read("docker-compose.yml");
const config = read("supabase/config.toml");

/** Values that `.env.example` shows, in comments too. */
const shown = [...example.matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=(.*)$/gm)].map(
  ([, name = "", value = ""]) => [name, value] as const,
);

describe(".env.example", () => {
  it("starts with the five settings a person has to give, and sets nothing by itself", () => {
    const names = Object.keys(parseEnv(example));
    expect(names.slice(0, 5)).toEqual([
      "NEXT_PUBLIC_SITE_URL",
      "ADMIN_EMAIL",
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "SUPABASE_SERVICE_ROLE_KEY",
    ]);
    expect(names.slice(5)).toEqual([
      "SUPABASE_WEBHOOK_SECRET",
      "CRON_SECRET",
      "SHARE_TOKEN_PEPPER",
    ]);
    expect(Object.values(parseEnv(example)).join("")).toBe("");
  });

  it("names every variable once, with no real host, address or key", () => {
    const names = shown.map(([name]) => name);
    expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([]);
    for (const [name, value] of shown) {
      const hosts = value.match(/(?:https?:\/\/|@)([\w.-]+)|^([\w-]+(?:\.[\w-]+)+)$/);
      const host = hosts?.[1] ?? hosts?.[2];
      if (host !== undefined && !/^[\d.]+$/.test(host) && !value.startsWith("gemini-")) {
        expect(host, name).toMatch(/(^|\.)example\.com$|^gateway$/);
      }
      if (/SECRET|TOKEN|PASS|_KEY$|PEPPER/.test(name)) expect(value, name).toBe("");
    }
  });

  it("covers every setting the server code reads", () => {
    const INTERNAL = new Set([
      "NODE_ENV",
      "NEXT_RUNTIME",
      "NEXT_OUTPUT_STANDALONE",
      "NEXT_DIST_DIR",
      "NEXT_PUBLIC_BUILD_ID", // the build's own mark
      "NEXT_PUBLIC_DEMO_MODE", // the demo image only
      "DEMO_PROXY_HOPS",
      "PORT", // the platform's; the demo reads it to allow only its own port
      "LOGIN_MAIL_HOST", // the Docker stack derives it from SMTP_HOST
    ]);
    const used = new Set<string>();
    for (const entry of readdirSync(join(process.cwd(), "src"), { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$/.test(entry) || entry.startsWith("test/"))
        continue;
      for (const [, name = ""] of read(join("src", entry)).matchAll(
        /process\.env\.([A-Z][A-Z0-9_]+)/g,
      )) {
        used.add(name);
      }
    }
    const known = new Set(shown.map(([name]) => name));
    expect([...used].filter((name) => !known.has(name) && !INTERNAL.has(name)).sort()).toEqual([]);
  });
});

describe("the sign-in settings agree", () => {
  const minutes = NONCE_TTL_MS / 60_000;

  it("a code lives as long as the login guard counts on, and has 8 digits", () => {
    expect(compose).toContain(`GOTRUE_MAILER_OTP_EXP: "${minutes * 60}"`);
    expect(config).toMatch(new RegExp(`^otp_expiry = ${minutes * 60}$`, "m"));
    expect(read("supabase/templates/sign-in-code.html")).toContain(`expires in ${minutes} minutes`);
    expect(compose).toContain('GOTRUE_MAILER_OTP_LENGTH: "8"');
    expect(compose).toContain('LOGIN_CODE_LENGTH: "8"');
    expect(config).toMatch(/^otp_length = 8$/m);
  });

  it("nobody can register an account", () => {
    expect(compose).toContain('GOTRUE_DISABLE_SIGNUP: "true"');
    expect(config).toMatch(/^\[auth\]\n(?:(?!\n\[)[\s\S])*?^enable_signup = false$/m);
  });

  it("the auth server counts callers by a header that the gateway always overwrites", () => {
    const header = /GOTRUE_RATE_LIMIT_HEADER: (\S+)/.exec(compose)?.[1];
    expect(header).toBe("X-Client-IP");
    expect(compose).toMatch(/GOTRUE_RATE_LIMIT_VERIFY: "\d+"/);
    const gateway = read("docker/Caddyfile");
    expect(gateway).toContain(`header_up ${header} {client_ip}`);
    const proxies = gateway.match(/reverse_proxy .*\{[\s\S]*?\}/g) ?? [];
    expect(proxies.length).toBeGreaterThan(4);
    for (const block of proxies) expect(block).toContain("import client");
  });

  it("no gateway serves the planner's estimate, which counts rows a person may not read", () => {
    const rule = /header_up Prefer (\S+) count=exact/.exec(read("docker/Caddyfile"))?.[1] ?? "";
    const find = new RegExp(rule.replace("(?i)", ""), "gi");
    for (const prefer of [
      "count=planned",
      "return=minimal, Count=Estimated",
      'count = "planned"',
    ]) {
      expect(prefer.replace(find, "count=exact"), prefer).not.toMatch(/planned|estimated/i);
    }
    expect("return=representation, count=exact".replace(find, "x")).toBe(
      "return=representation, count=exact",
    );
  });
});

describe("the Docker stack", () => {
  it("pins every image and publishes one port, on this machine only", () => {
    const images = [...compose.matchAll(/^\s+image: (\S+)$/gm)].map((match) => match[1] ?? "");
    expect(images.length).toBeGreaterThan(6);
    for (const image of images) expect(image).toMatch(/:v?\d+\.\d+(\.\d+)*/);
    expect(compose.match(/^\s+ports:$/gm)).toHaveLength(1);
    expect(compose).toContain('"${BIND_ADDRESS:-127.0.0.1}:${HTTP_PORT:-3000}:3000"');
  });

  it("passes every public build setting that the Dockerfile takes", () => {
    const args = [...read("Dockerfile").matchAll(/^ARG (NEXT_PUBLIC_\w+)/gm)].map(
      (match) => match[1],
    );
    expect(args.length).toBeGreaterThan(3);
    for (const name of args) expect(compose, name).toMatch(new RegExp(`^ {8}${name}: `, "m"));
  });

  it("keeps Supabase's own files as they are at self-hosted/v0.8.4", () => {
    const sums = {
      "jwt.sql": "c1d3f5c01e44646c2e533c5a1c111821cc49cb5a4c2534e08cddad61d8fb0339",
      "realtime.sql": "7e9e442e7fc4dae05544c07b67bede37a00d84644304dfce4d937134cb4c8f88",
      "roles.sql": "3ad717b225daa38aa982da26750f35641eb404e1eb5e69a763c22236ab96c1b2",
      "webhooks.sql": "05a61316b899374253891cbba66ce073d9273f33983c3f47961eda3aa26c2823",
    };
    for (const [name, sum] of Object.entries(sums)) {
      const actual = createHash("sha256").update(
        readFileSync(join(process.cwd(), "docker/supabase", name)),
      );
      expect(actual.digest("hex"), name).toBe(sum);
    }
  });
});
