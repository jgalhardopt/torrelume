import { tr } from "@/i18n/sentinel";
import type { Metadata } from "next";

import { getMailSentinela } from "@/actions/mail-access";
import { SentinelaView } from "@/components/sentinel/SentinelaView";

import { loadSentinelaPage } from "./data";
import { loadVoiceSentinela } from "./voice";

export const metadata: Metadata = {
  title: tr("Sentinel"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns (mandates, events), and the numbers are live: never static.
export const dynamic = "force-dynamic";

/**
 * ADR-0021 D4 — the Sentinela page. `(admin)/layout.tsx` gated the route; the loader
 * checks the admin again before its service-role read.
 */
export default async function SentinelaPage() {
  // Atlas's mail windows and calls, read beside the rest (a failure there is its own).
  // The calls with Atlas against their caps (ADR-0029 D6), likewise on their own.
  const [data, mail, voice] = await Promise.all([
    loadSentinelaPage(),
    getMailSentinela(),
    loadVoiceSentinela().catch(() => null),
  ]);
  return <SentinelaView data={data} mail={mail.ok ? mail.data : null} voice={voice} />;
}
