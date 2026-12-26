"use client";

/**
 * A full-screen viewer for a task's image attachments; several images open as a
 * gallery.
 *
 * Portals to `document.body` for the reason every other overlay on this canvas does
 * (`src/components/portal.tsx`): the pane underneath creates its own stacking context, and a
 * `fixed` panel mounted inside it ends up under React Flow.
 *
 * The image is always shown whole — `object-fit: contain`, the same rule `CoverUpload`,
 * `CloudNode` and the attachment grid follow — because a lightbox that crops the very image
 * someone clicked to inspect would defeat the point.
 *
 * Navigation is deliberately redundant: buttons for a mouse (≥ 44 px, the touch-target floor),
 * arrow keys for a keyboard, a horizontal swipe for touch. All three loop at the ends, and all
 * three drive one `index` the caller owns — that is what lets `AttachmentsPanel` reopen the
 * gallery at the image that was actually clicked instead of always at 0. A single image renders
 * with no arrows and no counter: `multiple` gates every piece of navigation chrome at once.
 */
import { tr } from "@/i18n/work";
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";

export type LightboxImage = {
  readonly id: string;
  /** The signed full-size URL (`signedAttachmentUrl`), never the thumb. */
  readonly url: string;
  /** Caption: the attachment's label, or its file name — `AttachmentsPanel` resolves which. */
  readonly label: string;
};

export type LightboxProps = {
  readonly images: readonly LightboxImage[];
  readonly index: number;
  readonly onClose: () => void;
  readonly onIndexChange: (index: number) => void;
};

/** A deliberate swipe, not an accidental drag — matches the drop-target grab box elsewhere. */
const SWIPE_THRESHOLD_PX = 40;

/** Always positive, always in range — wraps in both directions so prev/next simply loop. */
const wrap = (value: number, count: number): number => ((value % count) + count) % count;

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function Lightbox({ images, index, onClose, onIndexChange }: LightboxProps) {
  const count = images.length;
  const safeIndex = count === 0 ? 0 : wrap(index, count);
  const current = images[safeIndex] ?? null;
  const multiple = count > 1;

  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const goPrev = (): void => {
    if (count > 0) onIndexChange(wrap(safeIndex - 1, count));
  };
  const goNext = (): void => {
    if (count > 0) onIndexChange(wrap(safeIndex + 1, count));
  };

  // `Escape` closes only the top-most overlay (the panel behind stays open).
  useEscapeOverlay(onClose);

  // Arrows navigate; they stay on their own listener because they are not an overlay concern.
  useEffect(() => {
    const handle = (event: globalThis.KeyboardEvent): void => {
      if (multiple && event.key === "ArrowLeft") {
        goPrev();
      } else if (multiple && event.key === "ArrowRight") {
        goNext();
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- goPrev/goNext close over safeIndex
  }, [multiple, safeIndex, count]);

  // Move focus into the dialog on open, matching `BoardDialog`'s focus-management rule.
  // A callback ref rather than an effect: `Portal` only renders its children after
  // *its own* mount effect, so on this component's first commit the dialog does not exist yet.
  const attachDialog = (node: HTMLDivElement | null): void => {
    dialogRef.current = node;
    node?.focus();
  };

  // `aria-modal` promises a trap; without it Tab escaped into the page behind the
  // backdrop and a keyboard user could lose themselves while the modal was open.
  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const node = dialogRef.current;
    if (node === null) return;

    const focusable = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;

    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // Preload both neighbours so Next/Previous never shows a blank frame while the browser fetches.
  useEffect(() => {
    if (!multiple || typeof window === "undefined") return;
    const targets = [images[wrap(safeIndex + 1, count)], images[wrap(safeIndex - 1, count)]];
    const preloaded: HTMLImageElement[] = [];
    for (const target of targets) {
      if (target === undefined) continue;
      const preload = new window.Image();
      preload.src = target.url;
      preloaded.push(preload);
    }
    return () => {
      for (const preload of preloaded) preload.src = "";
    };
  }, [images, safeIndex, count, multiple]);

  // Lock the page scroll while the viewer is open, so wheel/swipe at the edges cannot
  // move the panel behind the backdrop. Restored on close.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  if (current === null) return null;

  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/90"
        data-testid="lightbox-backdrop"
        onClick={onClose}
      >
        <div
          ref={attachDialog}
          role="dialog"
          aria-modal="true"
          aria-label={current.label}
          tabIndex={-1}
          data-testid="lightbox"
          onKeyDown={handleKeyDown}
          className="relative flex max-h-full max-w-full flex-col items-center gap-3 outline-none"
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => {
            pointerStart.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerUp={(event) => {
            const start = pointerStart.current;
            pointerStart.current = null;
            if (start === null || !multiple) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (Math.abs(dx) < SWIPE_THRESHOLD_PX || Math.abs(dx) < Math.abs(dy)) return;
            if (dx > 0) goPrev();
            else goNext();
          }}
        >
          <button
            type="button"
            data-testid="lightbox-close"
            aria-label={tr("Close")}
            className="text-text hover:text-teal focus-visible:ring-teal absolute -top-3 -right-3 flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-xl leading-none outline-none focus-visible:ring-2"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>

          {/* Not `next/image`: a signed Supabase URL is not in `images.remotePatterns`, and this
              is a one-shot view, not a cached asset. `object-contain` — never cropped. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={current.id}
            src={current.url}
            alt={current.label}
            data-testid="lightbox-image"
            className="max-h-[78dvh] max-w-full object-contain select-none"
            draggable={false}
          />

          <div className="text-text-muted flex items-center gap-3 text-sm">
            <span data-testid="lightbox-caption" className="max-w-[60vw] truncate">
              {current.label}
            </span>
            {multiple ? (
              <span data-testid="lightbox-index" className="font-mono text-xs tabular-nums">
                {safeIndex + 1} / {count}
              </span>
            ) : null}
          </div>

          {multiple ? (
            <>
              <button
                type="button"
                data-testid="lightbox-prev"
                aria-label={tr("Previous image")}
                className="text-text hover:text-teal focus-visible:ring-teal absolute top-1/2 left-0 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-xl leading-none outline-none focus-visible:ring-2 sm:-left-14"
                onClick={goPrev}
              >
                <span aria-hidden="true">‹</span>
              </button>
              <button
                type="button"
                data-testid="lightbox-next"
                aria-label={tr("Next image")}
                className="text-text hover:text-teal focus-visible:ring-teal absolute top-1/2 right-0 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-xl leading-none outline-none focus-visible:ring-2 sm:-right-14"
                onClick={goNext}
              >
                <span aria-hidden="true">›</span>
              </button>
            </>
          ) : null}
        </div>
      </div>
    </Portal>
  );
}
