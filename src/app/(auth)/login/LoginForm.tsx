"use client";

import { tr } from "@/i18n/common";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BUTTON_PRIMARY, FIELD, FIELD_LABEL, FOCUS_RING, cx } from "@/components/ui";
import { requestLoginCode, verifyLoginCode } from "./actions";
import { initialLoginState, type LoginState } from "./login-state";

/** The sign-in fields sit on the panel, so they are the kit field a touch taller. */
const EMAIL_FIELD = cx(FIELD, "py-2.5");

// Deliberately no `pattern` and no letter-spacing: the 0.5em tracking made the
// caret drift on iOS (typed digits appeared in the wrong place), and a "000000" placeholder
// read as six pre-typed digits. The server re-validates the shape either way. A code is a
// figure, so it is the one place a field is mono.
const CODE_FIELD = cx(FIELD, "py-2.5 text-center font-mono text-2xl");

const SUBMIT = cx(BUTTON_PRIMARY, "mt-2 w-full");

/** The quiet button under the main one. */
const SECONDARY = cx(
  "control text-text-muted hover:text-teal mx-auto px-2 text-sm underline-offset-4 hover:underline disabled:opacity-50",
  FOCUS_RING,
);

export interface LoginFormProps {
  /** The admin's address, only on an install that opted in (`LOGIN_PREFILL_EMAIL`). */
  readonly defaultEmail?: string;
  /** The `?next=` deep link the proxy added; honoured on success, sanitised server-side. */
  readonly next?: string;
  /** False on an install that sends no mail: only the code step, for a code from the server. */
  readonly byEmail?: boolean;
}

export function LoginForm({ defaultEmail, next, byEmail = true }: LoginFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState(defaultEmail ?? "");
  const [emailState, emailAction, emailPending] = useActionState(
    requestLoginCode,
    initialLoginState,
  );
  const [codeState, codeAction, codePending] = useActionState(verifyLoginCode, initialLoginState);

  /**
   * The code step without asking for an email first: the first sign-in of an install without SMTP
   * (`npm run admin:code` prints one on the server), or a code that is already in the inbox.
   */
  const [haveCode, setHaveCode] = useState(!byEmail);

  /**
   * Supabase refuses a second code within 60 s of the last one, and retrying fast was
   * indistinguishable from a broken sender. The buttons count the window down instead of firing
   * doomed requests.
   */
  const [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  useEffect(() => {
    if (codeState.status !== "ok") return;
    router.replace(codeState.next ?? "/");
    router.refresh();
  }, [codeState, router]);

  const codeRequested = emailState.status === "code";
  const sendDisabled = emailPending || codePending || cooldown > 0;

  if (!codeRequested && !haveCode) {
    return (
      <form
        action={emailAction}
        onSubmit={() => setCooldown(60)}
        className="mt-8 flex flex-col gap-4"
        noValidate
      >
        <EmailField value={email} onChange={setEmail} described={emailState.status !== "idle"} />
        <button type="submit" disabled={sendDisabled} className={SUBMIT}>
          {emailPending
            ? tr("Sending…")
            : cooldown > 0
              ? tr("Send code ({cooldown}s)", { cooldown })
              : tr("Send code")}
        </button>
        <button type="button" onClick={() => setHaveCode(true)} className={SECONDARY}>
          {tr("I already have a code")}
        </button>
        <Status state={emailState} />
      </form>
    );
  }

  return (
    <form action={codeAction} className="mt-8 flex flex-col gap-4" noValidate>
      {/* The email stays with the code: the server re-checks it against ADMIN_EMAIL. */}
      {codeRequested ? (
        <input type="hidden" name="email" value={email} />
      ) : (
        <EmailField value={email} onChange={setEmail} described={codeState.status !== "idle"} />
      )}
      <label htmlFor="code" className={FIELD_LABEL}>
        {codeRequested ? tr("Code from the email") : tr("Code")}
      </label>
      <input
        id="code"
        name="code"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        maxLength={10}
        placeholder={tr("Code")}
        autoFocus={codeRequested || email !== ""}
        aria-describedby={codeState.status === "idle" ? undefined : "login-status"}
        className={CODE_FIELD}
      />
      {next === undefined ? null : <input type="hidden" name="next" value={next} />}

      <button type="submit" disabled={codePending} className={SUBMIT}>
        {codePending ? tr("Verifying…") : tr("Sign in")}
      </button>

      {codeRequested ? (
        <button
          type="submit"
          formAction={emailAction}
          onClick={() => setCooldown(60)}
          disabled={sendDisabled}
          className={SECONDARY}
        >
          {cooldown > 0 ? tr("Resend code ({cooldown}s)", { cooldown }) : tr("Resend code")}
        </button>
      ) : byEmail ? (
        <button type="button" onClick={() => setHaveCode(false)} className={SECONDARY}>
          {tr("Get a code by email")}
        </button>
      ) : null}
      {/* Until a code was checked, what the request for one answered. */}
      <Status state={codeState.status === "idle" ? emailState : codeState} />
    </form>
  );
}

function EmailField({
  value,
  onChange,
  described,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** Whether the status line has something to say about this field. */
  readonly described: boolean;
}) {
  return (
    <>
      <label htmlFor="email" className={FIELD_LABEL}>
        Email
      </label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="email"
        required
        // Uncontrolled: React resets a form after its action, and a controlled field would fight
        // the browser's own autofill. The state only carries the address over to the code step.
        defaultValue={value}
        placeholder={tr("admin@example.com")}
        aria-describedby={described ? "login-status" : undefined}
        className={EMAIL_FIELD}
        onChange={(event) => onChange(event.target.value)}
      />
    </>
  );
}

function Status({ state }: { readonly state: LoginState }) {
  return (
    <p
      id="login-status"
      role="status"
      aria-live="polite"
      className={cx(
        "mt-2 text-sm leading-relaxed",
        state.status === "error" ? "text-terracotta" : "text-text-muted",
      )}
    >
      {state.message}
    </p>
  );
}
