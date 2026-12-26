"use client";

/**
 * Everything you can do to one region, in one panel: name it, colour it, set how loud
 * it is, stack it against the other regions, remove it.
 *
 * Opened by "Nova região" the moment a box is drawn, by the ✎ glyph on the region, and by
 * double-clicking the region's frame. It portals to `document.body` for the reason
 * `src/components/portal.tsx` documents: the canvas pane makes its own stacking context and a
 * `fixed z-50` panel mounted inside it ends up *under* React Flow.
 *
 * Every control **previews before it writes** (`onPreview`): the node array is derived from the
 * snapshot on every render, so the preview cannot live in React Flow's state — it goes up to
 * `CanvasView`'s `regionOverrides`, which paints it immediately and retires it when the Realtime
 * `UPDATE` lands. That is what makes dragging the opacity slider feel like a dimmer rather than
 * a form: the canvas changes under the cursor while exactly one write is sent, 300 ms after the
 * last movement.
 *
 * Layout: bottom-centre glass, like `EdgeEditor` and for the same reason — the owner is
 * describing a box they are looking at, so a centred modal would hide the thing being edited.
 */
import { tr } from "@/i18n/canvas";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { updateRegion } from "@/actions/regions";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { BUTTON, BUTTON_PRIMARY, FIELD, FIELD_LABEL } from "@/components/ui";
import {
  TAG_COLOURS,
  TAG_COLOUR_LABEL,
  TAG_SWATCH,
  tagColour,
  type TagColour,
} from "@/components/tags/tag-colour";
import type { RegionRow } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import type { RegionOverride, RegionOverrides } from "@/components/canvas/graph-to-flow";

export type RegionDialogProps = {
  readonly regionId: string;
  /** The live rows; the panel reads the region out of them rather than copying it on open. */
  readonly regions: readonly RegionRow[];
  /** What `CanvasView` is already previewing, so re-opening the panel shows the draft. */
  readonly overrides?: RegionOverrides;
  /** Paint a draft on the canvas. Called on every control, before anything is written. */
  readonly onPreview: (regionId: string, patch: RegionOverride) => void;
  /** Delegated so one code path ("Anular" included) removes a region, wherever it was asked. */
  readonly onDelete: (regionId: string) => void;
  readonly onClose: () => void;
  readonly onError?: (message: string) => void;
};

/** docs/01 §9.9 — `check (opacity >= 0.02 and opacity <= 0.6)`, expressed as the slider's %. */
const OPACITY_MIN_PERCENT = 2;
const OPACITY_MAX_PERCENT = 60;

/** Long enough that a slider drag is one write, short enough that the row is never stale. */
const OPACITY_SAVE_MS = 300;

const TITLE_MAX = 80;

/** "Trazer para a frente" / "enviar para trás" are ±1 on `z_index`; the canvas sorts on it. */
const Z_STEP = 1;

const percentOf = (opacity: number): number => Math.round(opacity * 100);

export function RegionDialog({
  regionId,
  regions,
  overrides,
  onPreview,
  onDelete,
  onClose,
  onError,
}: RegionDialogProps) {
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const opacityTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const region = useMemo(
    () => regions.find((candidate) => candidate.id === regionId) ?? null,
    [regions, regionId],
  );

  const override = overrides?.get(regionId);

  // The draft the owner sees: the preview if there is one, the row otherwise. A region renamed
  // in another tab while this panel sits open therefore shows up rather than being overwritten.
  const title = override?.title ?? region?.title ?? "";
  const colour = tagColour(override?.colour ?? region?.colour ?? "teal");
  const opacityPercent = percentOf(override?.opacity ?? region?.opacity ?? 0.12);
  const zIndex = override?.z_index ?? region?.z_index ?? 0;

  const [error, setError] = useState<string | null>(null);

  const report = useCallback(
    (message: string) => {
      setError(message);
      onError?.(message);
    },
    [onError],
  );

  // Only the top-most overlay reacts to `Escape`.
  useEscapeOverlay(onClose);

  // Move focus into the panel on open, so Tab cycles here and not through the canvas behind it.
  // A callback ref, not an effect: `Portal` renders its children after its own
  // mount effect, so an effect here ran while the panel did not exist yet and focused nothing.
  const attachDialog = useCallback((node: HTMLDivElement | null): void => {
    dialogRef.current = node;
    if (node === null) return;
    const first = node.querySelector<HTMLElement>("input,button");
    (first ?? node).focus();
  }, []);

  // A pending slider write must not outlive the panel: flush-on-unmount would be a write the
  // owner cannot see the result of, so the timer is simply cleared and the last committed value
  // stands. Every *settled* drag has already written 300 ms after it stopped.
  useEffect(
    () => () => {
      if (opacityTimer.current !== null) clearTimeout(opacityTimer.current);
    },
    [],
  );

  const write = useCallback(
    (patch: Parameters<typeof updateRegion>[1]) => {
      setError(null);
      void safeAction(() => updateRegion(regionId, patch)).then((result) => {
        if (!result.ok) report(result.error.message);
      });
    },
    [regionId, report],
  );

  const handleTitle = (next: string): void => {
    onPreview(regionId, { title: next.slice(0, TITLE_MAX) });
  };

  const commitTitle = (): void => {
    if (region === null) return;
    const next = title.trim().slice(0, TITLE_MAX);
    if (next === region.title) return;
    write({ title: next });
  };

  const handleColour = (next: TagColour): void => {
    onPreview(regionId, { colour: next });
    write({ colour: next });
  };

  const handleOpacity = (percent: number): void => {
    const opacity = Math.round(percent) / 100;
    onPreview(regionId, { opacity });
    if (opacityTimer.current !== null) clearTimeout(opacityTimer.current);
    opacityTimer.current = setTimeout(() => write({ opacity }), OPACITY_SAVE_MS);
  };

  const handleZ = (delta: number): void => {
    const next = zIndex + delta;
    onPreview(regionId, { z_index: next });
    write({ z_index: next });
  };

  return (
    <Portal>
      <div
        ref={attachDialog}
        role="dialog"
        aria-modal="false"
        aria-label={tr("Region")}
        tabIndex={-1}
        data-testid="region-dialog"
        className="glass border-border shadow-glass torrelume-region-dialog"
      >
        {region === null ? (
          <p className="text-text-muted text-xs">{tr("Region not found.")}</p>
        ) : (
          <>
            <h2 className="text-text text-xs font-semibold">{tr("Region")}</h2>

            <div>
              <label className={FIELD_LABEL} htmlFor={`${ids}-title`}>
                {tr("Title")}
              </label>
              <input
                id={`${ids}-title`}
                className={FIELD}
                value={title}
                maxLength={TITLE_MAX}
                autoComplete="off"
                data-testid="region-dialog-title"
                onChange={(event) => handleTitle(event.target.value)}
                onBlur={commitTitle}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  commitTitle();
                }}
              />
            </div>

            <div>
              <p className={FIELD_LABEL} id={`${ids}-colour`}>
                {tr("Color")}
              </p>
              {/* Swatches rather than a select: the choice is a colour, and four dots read
                  faster than four words in a language the palette does not speak. */}
              <div role="group" aria-labelledby={`${ids}-colour`} className="flex gap-2">
                {TAG_COLOURS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-label={TAG_COLOUR_LABEL[option]}
                    aria-pressed={option === colour}
                    data-testid={`region-colour-${option}`}
                    className={`torrelume-region-dialog__colour${option === colour ? " is-active" : ""}`}
                    style={{ backgroundColor: TAG_SWATCH[option] }}
                    onClick={() => handleColour(option)}
                  />
                ))}
              </div>
            </div>

            <div>
              <label className={FIELD_LABEL} htmlFor={`${ids}-opacity`}>
                {tr("Opacity {opacityPercent}%", { opacityPercent })}
              </label>
              <input
                id={`${ids}-opacity`}
                type="range"
                className="accent-teal w-full"
                min={OPACITY_MIN_PERCENT}
                max={OPACITY_MAX_PERCENT}
                step={1}
                value={opacityPercent}
                data-testid="region-dialog-opacity"
                onChange={(event) => handleOpacity(Number(event.target.value))}
              />
            </div>

            <div>
              <p className={FIELD_LABEL}>{tr("Order")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={BUTTON}
                  data-testid="region-dialog-forward"
                  onClick={() => handleZ(Z_STEP)}
                >
                  {tr("bring to front")}
                </button>
                <button
                  type="button"
                  className={BUTTON}
                  data-testid="region-dialog-back"
                  onClick={() => handleZ(-Z_STEP)}
                >
                  {tr("send to back")}
                </button>
              </div>
            </div>

            {error === null ? null : (
              <p role="alert" className="text-terracotta text-xs">
                {error}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="button" className={BUTTON_PRIMARY} onClick={onClose}>
                {tr("Close")}
              </button>
              {/* No confirmation: a region owns nothing, and the canvas offers six seconds of
                  "Anular" the moment it goes (`CanvasView`). */}
              <button
                type="button"
                className={BUTTON}
                data-testid="region-dialog-delete"
                aria-label={tr("Delete region")}
                onClick={() => onDelete(regionId)}
              >
                {tr("delete")}
              </button>
            </div>
          </>
        )}
      </div>
    </Portal>
  );
}
