import type { Metadata } from "next";

import { AtlasChat } from "@/components/atlas";
import { atlasSetup } from "@/lib/atlas/configured";

export const metadata: Metadata = {
  title: "Atlas",
  robots: { index: false, follow: false },
};

// Admin-only, like the rest of `(admin)`; nothing here may be cached.
export const dynamic = "force-dynamic";

/**
 * Chat with Atlas (ADR-0025). `(admin)/layout.tsx` already gated the page, and every
 * `/api/atlas/*` route gates itself again. The page is a shell: the client reads the
 * conversations after paint, so an offline Atlas never delays the page.
 * An install without Atlas or without a voice key gets a page that says what to set, not an error.
 * The header's "Ligar" opens the call view (ADR-0029); ⌘K lands here with `?ligar=1`.
 */
export default function AtlasPage() {
  return <AtlasChat setup={atlasSetup()} />;
}
