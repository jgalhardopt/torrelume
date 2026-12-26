import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  HERMES_SIGNATURE_HEADER,
  HERMES_TIMESTAMP_HEADER,
  HERMES_TIMESTAMP_TOLERANCE_SECONDS,
  signHermesWebhook,
  verifyHermesWebhook,
} from "./hmac";

const SECRET = "test-secret-not-a-real-one";
const BODY = JSON.stringify({ action: "create", task_id: "abc" });
const NOW = 1_800_000_000;

describe("signHermesWebhook", () => {
  it("signs '<timestamp>.<raw body>' with hex HMAC-SHA256", () => {
    const signed = signHermesWebhook(BODY, SECRET, NOW);
    const expected = createHmac("sha256", SECRET).update(`${NOW}.${BODY}`).digest("hex");

    expect(signed.signature).toBe(expected);
    expect(signed.timestamp).toBe(String(NOW));
  });

  it("emits the V2 headers and never the legacy one", () => {
    const { headers } = signHermesWebhook(BODY, SECRET, NOW);

    expect(headers[HERMES_TIMESTAMP_HEADER]).toBe(String(NOW));
    expect(headers[HERMES_SIGNATURE_HEADER]).toMatch(/^[0-9a-f]{64}$/);
    expect(headers).not.toHaveProperty("X-Webhook-Signature");
  });

  it("rejects an empty secret", () => {
    expect(() => signHermesWebhook(BODY, "", NOW)).toThrow(/secret is empty/);
  });
});

describe("verifyHermesWebhook", () => {
  const sign = (body = BODY, ts = NOW) => signHermesWebhook(body, SECRET, ts);

  it("accepts a freshly signed body", () => {
    const signed = sign();
    expect(
      verifyHermesWebhook({
        rawBody: BODY,
        secret: SECRET,
        timestamp: signed.timestamp,
        signature: signed.signature,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: true });
  });

  it("rejects a tampered body", () => {
    const signed = sign();
    expect(
      verifyHermesWebhook({
        rawBody: `${BODY} `,
        secret: SECRET,
        timestamp: signed.timestamp,
        signature: signed.signature,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: "signature_mismatch" });
  });

  it("rejects a signature made with another secret", () => {
    const signed = signHermesWebhook(BODY, "other-secret", NOW);
    expect(
      verifyHermesWebhook({
        rawBody: BODY,
        secret: SECRET,
        timestamp: signed.timestamp,
        signature: signed.signature,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: "signature_mismatch" });
  });

  it("rejects a replay outside the ±300 s window", () => {
    const signed = sign();
    const late = NOW + HERMES_TIMESTAMP_TOLERANCE_SECONDS + 1;

    expect(
      verifyHermesWebhook({
        rawBody: BODY,
        secret: SECRET,
        timestamp: signed.timestamp,
        signature: signed.signature,
        nowSeconds: late,
      }),
    ).toEqual({ valid: false, reason: "timestamp_out_of_tolerance" });
  });

  it("accepts the edges of the tolerance window", () => {
    const signed = sign();
    for (const now of [
      NOW - HERMES_TIMESTAMP_TOLERANCE_SECONDS,
      NOW + HERMES_TIMESTAMP_TOLERANCE_SECONDS,
    ]) {
      expect(
        verifyHermesWebhook({
          rawBody: BODY,
          secret: SECRET,
          timestamp: signed.timestamp,
          signature: signed.signature,
          nowSeconds: now,
        }).valid,
      ).toBe(true);
    }
  });

  it("rejects a future timestamp beyond the window", () => {
    const signed = sign(BODY, NOW + 10_000);
    expect(
      verifyHermesWebhook({
        rawBody: BODY,
        secret: SECRET,
        timestamp: signed.timestamp,
        signature: signed.signature,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: "timestamp_out_of_tolerance" });
  });

  it("rejects a timestamp swapped after signing", () => {
    const signed = sign();
    expect(
      verifyHermesWebhook({
        rawBody: BODY,
        secret: SECRET,
        timestamp: String(NOW + 1),
        signature: signed.signature,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason: "signature_mismatch" });
  });

  it.each([
    [{ timestamp: null, signature: "deadbeef" }, "missing_timestamp"],
    [{ timestamp: String(NOW), signature: null }, "missing_signature"],
    [{ timestamp: "not-a-number", signature: "deadbeef" }, "malformed_timestamp"],
  ] as const)("rejects malformed headers (%#)", (headers, reason) => {
    expect(
      verifyHermesWebhook({
        rawBody: BODY,
        secret: SECRET,
        timestamp: headers.timestamp,
        signature: headers.signature,
        nowSeconds: NOW,
      }),
    ).toEqual({ valid: false, reason });
  });

  it("rejects a non-hex or truncated signature", () => {
    const signed = sign();
    for (const signature of ["zzzz", signed.signature.slice(0, 40), ""]) {
      const result = verifyHermesWebhook({
        rawBody: BODY,
        secret: SECRET,
        timestamp: signed.timestamp,
        signature,
        nowSeconds: NOW,
      });
      expect(result.valid).toBe(false);
    }
  });
});
