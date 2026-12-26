import { tr } from "@/i18n/common";
import type { Metadata } from "next";
import { Wordmark } from "@/components/shell/Wordmark";
import { DEMO_MODE } from "@/lib/demo/flag";
import { loginMailIsOff, loginPrefillEmail, missingLoginEnv } from "@/lib/supabase/env";
import { safeNextPath } from "@/lib/supabase/routing";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = {
  title: tr("Sign in"),
  robots: { index: false, follow: false },
};

// Auth pages read cookies and talk to Supabase; never prerender them.
export const dynamic = "force-dynamic";

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const next = safeNextPath(typeof params.next === "string" ? params.next : undefined);
  // Legacy magic links still land on /login?error=link while the old template lives in inboxes.
  const linkFailed = params.error === "link";

  // The proxy sends every page of an install without settings here, so this is the page that has
  // to say it: a form that can only answer "the newest code works" would hide the reason.
  const missing = DEMO_MODE ? [] : missingLoginEnv();
  if (missing.length > 0) return <NotSetUp missing={missing} />;

  const mailIsOff = loginMailIsOff();

  return (
    <>
      <h1>
        <Wordmark />
      </h1>
      <p className="text-text-muted mt-3 text-sm leading-relaxed">
        {mailIsOff
          ? tr(
              "Admin access only. This install does not send email: run npm run admin:code on the server and open the link it prints, or type the code here.",
            )
          : tr(
              "Admin access only. You get a code by email, no password. The session stays active for 7 days; then request a new code.",
            )}
      </p>

      {linkFailed ? (
        <p
          role="alert"
          className="rounded-control border-terracotta/40 text-terracotta bg-bg-elev mt-6 border px-4 py-3 text-sm leading-relaxed"
        >
          {tr("The link expired or was already used. Request a new code.")}
        </p>
      ) : null}

      <LoginForm defaultEmail={loginPrefillEmail()} next={next} byEmail={!mailIsOff} />
    </>
  );
}

/** Names of settings only, never a value: the page is public. */
function NotSetUp({ missing }: { readonly missing: readonly string[] }) {
  return (
    <>
      <h1>
        <Wordmark />
      </h1>
      <p role="alert" className="text-text mt-6 text-sm leading-relaxed">
        {tr("This install is not set up yet. Run npm run setup on the server.")}
      </p>
      <p className="text-text-muted mt-3 text-sm leading-relaxed">{tr("Missing settings:")}</p>
      <ul className="text-text-muted mt-2 font-mono text-sm">
        {missing.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      <p className="text-text-muted mt-3 text-sm leading-relaxed">
        {tr(
          "Settings that start with NEXT_PUBLIC_ are read by the build: build the app again after setup.",
        )}
      </p>
    </>
  );
}
