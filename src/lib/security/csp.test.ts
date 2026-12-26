import { describe, expect, it } from "vitest";
import { buildCsp, supabaseSources } from "./csp";

const header = (supabase: string, dev = false) =>
  `default-src 'self'; script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}; connect-src 'self'${supabase && ` https://${supabase} wss://${supabase}`} wss://generativelanguage.googleapis.com${dev ? " ws://localhost:* ws://127.0.0.1:*" : ""}; img-src 'self' data: blob:${supabase && ` https://${supabase}`}; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`;

describe("buildCsp", () => {
  it("names a hosted project exactly, never *.supabase.co", () => {
    expect(buildCsp({ isDev: false, supabaseUrl: "https://abc.supabase.co" })).toBe(
      header("abc.supabase.co"),
    );
  });

  it("allows no Supabase source when the URL is missing, empty or not a URL", () => {
    for (const supabaseUrl of [undefined, "", "not a url"]) {
      expect(buildCsp({ isDev: false, supabaseUrl })).toBe(header(""));
    }
  });

  it("keeps the dev additions", () => {
    expect(buildCsp({ isDev: true, supabaseUrl: "https://abc.supabase.co" })).toBe(
      header("abc.supabase.co", true),
    );
  });

  it("allows exactly the self-hosted gateway origin over https and wss", () => {
    const csp = buildCsp({ isDev: false, supabaseUrl: "https://control-api.example.ts.net" });
    expect(csp).toContain(
      "connect-src 'self' https://control-api.example.ts.net wss://control-api.example.ts.net wss://generativelanguage.googleapis.com;",
    );
    expect(csp).toContain("img-src 'self' data: blob: https://control-api.example.ts.net;");
    expect(csp).not.toContain("supabase.co");
  });

  it("drops path and keeps an explicit port", () => {
    expect(supabaseSources("https://gw.example.net:8443/some/path")).toEqual({
      http: "https://gw.example.net:8443",
      ws: "wss://gw.example.net:8443",
    });
  });

  it("allows a plain-http install over ws, and no other scheme", () => {
    expect(supabaseSources("http://127.0.0.1:54321")).toEqual({
      http: "http://127.0.0.1:54321",
      ws: "ws://127.0.0.1:54321",
    });
    expect(supabaseSources("javascript:alert(1)")).toBeNull();
  });

  it("needs no frame-src for the mail frame: frames fall back to default-src 'self'", () => {
    const csp = buildCsp({ isDev: false, supabaseUrl: undefined });
    expect(csp).not.toContain("frame-src");
    expect(csp.startsWith("default-src 'self';")).toBe(true);
    // The srcdoc frame inherits this policy: inline styles and data: images, nothing remote.
    expect(csp).toContain("img-src 'self' data: blob:;");
    expect(csp).toContain("style-src 'self' 'unsafe-inline';");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("ADR-0029 D3 — connect-src adds the Gemini Live socket host and nothing else", () => {
    for (const isDev of [false, true]) {
      const csp = buildCsp({ isDev, supabaseUrl: "https://control-api.example.ts.net" });
      const connect = csp.split("; ").find((d) => d.startsWith("connect-src "))!;
      expect(connect).toContain(" wss://generativelanguage.googleapis.com");
      expect(connect).not.toContain("https://generativelanguage.googleapis.com");
      expect(connect.split(" ").filter((s) => s.includes("googleapis"))).toEqual([
        "wss://generativelanguage.googleapis.com",
      ]);
      // Only connect-src: no other directive gains the host.
      expect(csp.split("googleapis").length - 1).toBe(1);
    }
  });
});
