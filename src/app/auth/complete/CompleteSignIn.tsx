"use client";

import { tr } from "@/i18n/common";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { parseAuthFragment } from "@/lib/supabase/fragment";
import { safeNextPath } from "@/lib/supabase/routing";

export function CompleteSignIn() {
  const router = useRouter();
  const params = useSearchParams();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const fragment = parseAuthFragment(window.location.hash);
    // Strip any tokens from the address bar before anything else runs.
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    // Async on purpose: the lint rule forbids a synchronous setState inside an effect.
    Promise.resolve(fragment)
      .then(async (f) => {
        if (f.kind !== "session") throw new Error("no session in fragment");
        const { auth } = createClient();
        // A link never replaces somebody who is signed in: it may lead to another person's account.
        if ((await auth.getSession()).data.session !== null) return { error: null };
        return auth.setSession({
          access_token: f.accessToken,
          refresh_token: f.refreshToken,
        });
      })
      .then(({ error }) => {
        if (error) {
          setFailed(true);
          return;
        }
        router.replace(safeNextPath(params.get("next")));
        router.refresh();
      })
      .catch(() => setFailed(true));
  }, [params, router]);

  if (failed) {
    return (
      <div className="rounded-panel border-border bg-bg-elev max-w-sm border p-6 text-sm">
        <p className="text-terracotta text-base font-medium">{tr("Invalid link")}</p>
        <p className="text-text-muted mt-3">
          {tr("The link expired or was already used. Request a new one at")}{" "}
          <a className="text-teal underline" href="/login">
            /login
          </a>
          .
        </p>
      </div>
    );
  }
  return <p className="text-text-muted text-sm">{tr("Signing in…")}</p>;
}
