/**
 * Hermes generic webhook HMAC **V2** — docs/02 §1.4.
 *
 *   X-Webhook-Timestamp: <unix seconds>
 *   X-Webhook-Signature-V2: <hex HMAC-SHA256 over "<timestamp>.<raw body>">
 *
 * Signed over the *raw* body bytes, never a re-serialised object. The legacy
 * body-only `X-Webhook-Signature` header is replayable and is never sent.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const HERMES_TIMESTAMP_HEADER = "X-Webhook-Timestamp";
export const HERMES_SIGNATURE_HEADER = "X-Webhook-Signature-V2";
/** Hermes rejects timestamps outside ±300 s. */
export const HERMES_TIMESTAMP_TOLERANCE_SECONDS = 300;

export interface SignedWebhook {
  timestamp: string;
  signature: string;
  headers: Record<string, string>;
}

function hmacHex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

function signingPayload(timestamp: string, rawBody: string): string {
  return `${timestamp}.${rawBody}`;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Signs a raw JSON body for an outbound Hermes route.
 * `timestampSeconds` is injectable for tests; production uses the clock.
 */
export function signHermesWebhook(
  rawBody: string,
  secret: string,
  timestampSeconds: number = nowSeconds(),
): SignedWebhook {
  if (secret.length === 0) {
    throw new Error("hermes webhook secret is empty");
  }
  const timestamp = String(Math.floor(timestampSeconds));
  const signature = hmacHex(secret, signingPayload(timestamp, rawBody));
  return {
    timestamp,
    signature,
    headers: {
      "Content-Type": "application/json",
      [HERMES_TIMESTAMP_HEADER]: timestamp,
      [HERMES_SIGNATURE_HEADER]: signature,
    },
  };
}

export type HmacFailureReason =
  | "missing_timestamp"
  | "missing_signature"
  | "malformed_timestamp"
  | "timestamp_out_of_tolerance"
  | "signature_mismatch";

export type HmacVerification = { valid: true } | { valid: false; reason: HmacFailureReason };

export interface VerifyHermesWebhookOptions {
  rawBody: string;
  secret: string;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  nowSeconds?: number;
  toleranceSeconds?: number;
}

/**
 * Mirror of the Hermes verifier, used for inbound calls signed with the same
 * scheme and to prove the signer in tests. Constant-time digest comparison,
 * ±tolerance replay window.
 */
export function verifyHermesWebhook({
  rawBody,
  secret,
  timestamp,
  signature,
  nowSeconds: now = nowSeconds(),
  toleranceSeconds = HERMES_TIMESTAMP_TOLERANCE_SECONDS,
}: VerifyHermesWebhookOptions): HmacVerification {
  if (!timestamp) return { valid: false, reason: "missing_timestamp" };
  if (!signature) return { valid: false, reason: "missing_signature" };

  if (!/^\d{1,15}$/.test(timestamp)) {
    return { valid: false, reason: "malformed_timestamp" };
  }
  const sent = Number(timestamp);
  if (!Number.isFinite(sent)) {
    return { valid: false, reason: "malformed_timestamp" };
  }
  if (Math.abs(now - sent) > toleranceSeconds) {
    return { valid: false, reason: "timestamp_out_of_tolerance" };
  }

  const expected = hmacHex(secret, signingPayload(timestamp, rawBody));
  if (!constantTimeHexEqual(expected, signature)) {
    return { valid: false, reason: "signature_mismatch" };
  }
  return { valid: true };
}

function constantTimeHexEqual(expected: string, provided: string): boolean {
  if (!/^[0-9a-fA-F]+$/.test(provided)) return false;
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(provided.toLowerCase(), "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}
