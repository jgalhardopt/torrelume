"use client";

/**
 * The Sentinela page in the component gallery (`/dev/components/sentinela`): the real
 * `SentinelaView` over fixture data (`src/components/sentinel/fixtures.ts`) with stub levers that
 * answer like the real Server Actions and write nothing. Admin-gated like the rest of `/dev`.
 * No Supabase access, so it renders with no environment configured.
 */
import { FIXTURE_ACTIONS, FIXTURE_PAGE } from "@/components/sentinel/fixtures";
import { SentinelaView } from "@/components/sentinel/SentinelaView";

export default function SentinelaGalleryPage() {
  return (
    <main className="bg-bg min-h-dvh">
      <p className="text-text-muted safe-x max-w-page mx-auto pt-4 text-xs">
        Gallery: Sentinel with sample data; the actions write nothing.
      </p>
      <SentinelaView data={FIXTURE_PAGE} actions={FIXTURE_ACTIONS} />
    </main>
  );
}
