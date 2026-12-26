import { tr } from "@/i18n/common";
import type { Metadata } from "next";
import { CompleteSignIn } from "./CompleteSignIn";

export const metadata: Metadata = { title: tr("Signing in"), robots: { index: false } };
export const dynamic = "force-dynamic";

/** Landing for implicit-flow magic links: the session lives in the URL fragment. */
export default function AuthCompletePage() {
  return (
    <main className="text-text flex min-h-dvh items-center justify-center px-4">
      <CompleteSignIn />
    </main>
  );
}
