"use client";

/**
 * The top bar's "Nova região" control.
 *
 * Deliberately *not* a form. A board is named before it exists (its slug is derived from the
 * title, so there is nothing to create without one); a region is a **box**, and the first thing
 * to see is the box on screen where they are looking. So one click draws a 480×320
 * rectangle at the viewport centre and hands it straight to `RegionDialog` — naming, colour and
 * opacity are then edited with the region visible underneath the panel, which is the only way to
 * choose an opacity honestly.
 *
 * The centre comes from `@/components/projects/viewport-center`, published by `CanvasView` on
 * every pan/zoom — the same indirection `NewProjectButton` and `NewBoardButton` use, so this
 * file never imports from `src/components/canvas/**`.
 *
 * Which region the dialog opens on is *not* held here: it is written to `?region=<id>`, which
 * `CanvasView` already watches for the ✎ glyph and the double-click. One opener, one place that
 * knows a panel is open, and the panel survives the refresh below.
 */
import { tr } from "@/i18n/canvas";
import { useCallback, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createRegion } from "@/actions/regions";
import { BUTTON } from "@/components/ui";
import { getViewportCenter } from "@/components/projects/viewport-center";
import { safeAction } from "@/lib/safe-action";

export interface NewRegionButtonProps {
  className?: string;
}

/**
 * The box a fresh region starts as: wide enough to hold three or four clouds, which is what a
 * region is *for*. It is drawn centred on the viewport centre, not with its corner there, so the
 * rectangle appears around what the owner is already looking at.
 */
const DEFAULT_WIDTH = 480;
const DEFAULT_HEIGHT = 320;

/** The query param that says which region's panel is open. */
const REGION_PARAM = "region";

export function NewRegionButton({ className }: NewRegionButtonProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClick = useCallback((): void => {
    setError(null);
    setPending(true);

    const center = getViewportCenter();

    void safeAction(() =>
      createRegion({
        x: center.x - DEFAULT_WIDTH / 2,
        y: center.y - DEFAULT_HEIGHT / 2,
        width: DEFAULT_WIDTH,
        height: DEFAULT_HEIGHT,
      }),
    ).then((result) => {
      setPending(false);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }

      const params = new URLSearchParams(searchParams.toString());
      params.set(REGION_PARAM, result.id);
      router.replace(`/?${params.toString()}`, { scroll: false });
      // The box is already on screen over Realtime; this re-runs the loader so the snapshot this
      // render reads has it too (the same reason `NewBoardButton` refreshes).
      router.refresh();
    });
  }, [router, searchParams]);

  return (
    <>
      <button
        type="button"
        className={
          className ?? `${BUTTON} min-w-11 shrink-0 justify-center max-sm:hidden sm:min-w-0`
        }
        onClick={handleClick}
        disabled={pending}
        aria-label={tr("New region")}
        data-testid="new-region-button"
      >
        {/* Hidden below 40rem (`max-sm:hidden`): drawing a board or a region is a
            desktop gesture, and the phone canvas is for reading. */}
        <span aria-hidden="true" className="tb-glyph text-base leading-none">
          ▭
        </span>
        <span aria-hidden="true" className="tb-label">
          {pending ? tr("Creating…") : tr("New region")}
        </span>
      </button>

      {error === null ? null : (
        <p role="alert" className="text-terracotta text-xs">
          {error}
        </p>
      )}
    </>
  );
}
