/**
 * ADR-0015 — the two-step email-OTP login state.
 *
 * `idle`   — the email form.
 * `code`   — the code was requested (or the email is well-formed); the six-digit form shows.
 * `error`  — rate limited / code refused / send failed.
 * `ok`     — the code verified; the client navigates to `next`.
 */
export type LoginState = {
  readonly status: "idle" | "code" | "error" | "ok";
  readonly message: string;
  readonly next?: string;
};

export const initialLoginState: LoginState = { status: "idle", message: "" };
