"use client";

import { tr } from "@/i18n/pages";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { BUTTON } from "@/components/ui";

/**
 * A failed block's retry: the server reads the page again (`router.refresh`), so every
 * block re-tries and the ones that loaded keep their place meanwhile.
 */
export function RetryButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      className={BUTTON}
      disabled={pending}
      aria-busy={pending}
      onClick={() => startTransition(() => router.refresh())}
    >
      {pending ? tr("Trying…") : tr("Try again")}
    </button>
  );
}
