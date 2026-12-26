import { cx, PILL_TONE } from "@/components/ui";
import type { PillTone } from "@/lib/voice/calls-view";

/**
 * A status pill for the call pages (an open call, a confirmation's outcome, a hand-off's
 * status), drawn like the kit's `StatusPill` with its tones. Kinds and reasons stay plain text.
 */
export function CallPill({
  tone,
  children,
  testId,
}: {
  readonly tone: PillTone;
  readonly children: string;
  readonly testId?: string;
}) {
  return (
    <span
      data-tone={tone}
      data-testid={testId}
      className={cx(
        "inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap",
        PILL_TONE[tone],
      )}
    >
      {children}
    </span>
  );
}
