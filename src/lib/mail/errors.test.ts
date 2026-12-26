/**
 * Error mapping: a short code and a fixed PT-PT message, never the server's own text.
 */
import { describe, expect, it } from "vitest";

import { MAIL_ERROR_MESSAGES, MailError, toClientError, toMailError } from "./errors";

const err = (fields: Record<string, unknown>, message = "raw server text 10.0.0.5 pw=hunter2") =>
  Object.assign(new Error(message), fields);

describe("toMailError / toClientError", () => {
  it.each([
    [{ authenticationFailed: true }, "auth_failed"],
    [{ code: "EAUTH", responseCode: 535 }, "auth_failed"],
    [{ code: "AuthenticationFailure" }, "auth_failed"],
    [{ code: "ETLS" }, "tls_error"],
    [{ code: "ERR_TLS_CERT_ALTNAME_INVALID" }, "tls_error"],
    [{ code: "CERT_HAS_EXPIRED" }, "tls_error"],
    [{ code: "DEPTH_ZERO_SELF_SIGNED_CERT" }, "tls_error"],
    [{ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }, "tls_error"],
    [{ code: "ClosedAfterConnectTLS" }, "tls_error"],
    [{ code: "ETIMEDOUT" }, "timeout"],
    [{ code: "GREETING_TIMEOUT" }, "timeout"],
    [{ code: "ECONNREFUSED" }, "connect_failed"],
    [{ code: "ENOTFOUND" }, "connect_failed"],
    [{ code: "EHOSTUNREACH" }, "connect_failed"],
    [{ code: "EENVELOPE", responseCode: 550, responseText: "raw server text" }, "server_error"],
    [{}, "server_error"],
  ])("%j → %s, with the fixed message only", (fields, code) => {
    const e = toMailError(err(fields));
    expect(e.code).toBe(code);
    expect(e.message).toBe(MAIL_ERROR_MESSAGES[code as keyof typeof MAIL_ERROR_MESSAGES]);
    const client = toClientError(err(fields));
    expect(client).toEqual({ code, message: e.message });
    expect(JSON.stringify(client)).not.toMatch(/raw server text|10\.0\.0\.5|hunter2/);
  });

  it("keeps the original as cause for server logs", () => {
    const original = err({ code: "ECONNRESET" });
    expect(toMailError(original).cause).toBe(original);
  });

  it("passes a MailError through", () => {
    const e = new MailError("host_blocked", MAIL_ERROR_MESSAGES.host_blocked);
    expect(toMailError(e)).toBe(e);
    expect(toClientError(null)).toEqual({
      code: "server_error",
      message: MAIL_ERROR_MESSAGES.server_error,
    });
  });
});
