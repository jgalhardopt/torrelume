"use client";

/**
 * NodeStyleControls (docs/01 §9.11, docs/03 §3).
 *
 * Per-node paint controls, mounted twice: inside the project dashboard and inside `BoardDialog`.
 * They resize a project or a board, set the opacity of its image and mark it active or inactive.
 *
 * Three controls, and deliberately no fourth:
 *
 *   1. **Ativo / Inativo** (`status`, `PROJECT_STATUS_LABEL`). A paused node stays on the canvas, stays draggable and
 *      stays linkable; it simply reads quietly and stops pulsing (`CANVAS_PAUSED_CLASS`). This is
 *      not archiving — archiving removes a project from the canvas and records when, and is its
 *      own action.
 *   2. **Opacidade da capa** (`cover_opacity` / `image_opacity`), 10–100 %, only when the node
 *      actually has a cover. Previewed locally on every input event and written 250 ms after the
 *      thumb settles, so dragging it feels like a dimmer rather than a form field — the same
 *      bargain `RegionDialog` strikes with the region opacity.
 *   3. **Repor tamanho automático**, only when a manual size is stored. Resizing is a corner drag
 *      on the canvas (`CloudNode` / `BoardNode`), so there is no size *field* here; the one thing
 *      a panel can say that a drag cannot is "stop overriding" — `node_size = null`, and docs/03
 *      §3's workload-driven size comes back.
 *
 * Every write is optimistic and reconciled against the prop it came from: the draft is retired
 * the moment the server row agrees (the `BoardDialog` membership pattern), so a change made in
 * another tab shows up here instead of being pinned by a stale preview.
 */

import { tr } from "@/i18n/canvas";
import { useEffect, useId, useRef, useState } from "react";
import { updateBoardNodeStyle } from "@/actions/boards";
import { updateProjectNodeStyle } from "@/actions/projects";
import { PROJECT_STATUS_LABEL } from "@/lib/format";
import { safeAction } from "@/lib/safe-action";
import { BUTTON, BUTTON_PRIMARY, FIELD_LABEL } from "@/components/ui";

export type NodeStyleControlsProps = {
  readonly kind: "project" | "board";
  readonly id: string;
  /** `projects.status` / `boards.status`: `active` | `paused` (`archived` is read-only here). */
  readonly status: string;
  /** `projects.cover_opacity` / `boards.image_opacity`, 0.10–1.00. */
  readonly coverOpacity: number;
  /** True when a manual size override is stored (`node_size` / `node_width`+`node_height`). */
  readonly hasSizeOverride: boolean;
  /** Whether the node has a cover/image at all; the slider is hidden otherwise. */
  readonly hasCover: boolean;
};

type NodeStatus = "active" | "paused";

/** The slider's range, as percentages of the `numeric(3,2)` column's 0.10–1.00. */
const OPACITY_MIN_PERCENT = 10;
const OPACITY_MAX_PERCENT = 100;

/** Long enough that a dragged thumb is one write, short enough to feel immediate. */
const OPACITY_SAVE_MS = 250;

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

const percentOf = (opacity: number): number =>
  clamp(
    Math.round((Number.isFinite(opacity) ? opacity : 0.35) * 100),
    OPACITY_MIN_PERCENT,
    OPACITY_MAX_PERCENT,
  );

/**
 * `archived` is not one of the two live values, so it reads as `active` here: the toggle is
 * "quiet or not", and an archived project is not on the canvas to be either.
 */
const liveStatus = (status: string): NodeStatus => (status === "paused" ? "paused" : "active");

const STATUS_LABEL: Record<NodeStatus, string> = {
  active: PROJECT_STATUS_LABEL.active,
  paused: PROJECT_STATUS_LABEL.paused,
};

export function NodeStyleControls({
  kind,
  id,
  status,
  coverOpacity,
  hasSizeOverride,
  hasCover,
}: NodeStyleControlsProps) {
  const ids = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const rowStatus = liveStatus(status);
  const rowPercent = percentOf(coverOpacity);

  // `null` means "no unsaved preview — show the row". Both drafts retire during render the
  // moment the row catches up, so a change made elsewhere is never overruled by a stale preview.
  const [statusDraft, setStatusDraft] = useState<NodeStatus | null>(null);
  const [percentDraft, setPercentDraft] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (statusDraft !== null && statusDraft === rowStatus) setStatusDraft(null);
  if (percentDraft !== null && percentDraft === rowPercent) setPercentDraft(null);

  const shownStatus = statusDraft ?? rowStatus;
  const shownPercent = percentDraft ?? rowPercent;

  // A pending slider write must not outlive the panel: flushing on unmount would be a write the
  // owner cannot see the result of, so the timer is dropped and the last committed value stands.
  // Every *settled* drag has already written 250 ms after it stopped.
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const write = (patch: {
    readonly status?: NodeStatus;
    readonly opacity?: number;
    readonly resetSize?: true;
  }): void => {
    setError(null);

    const result =
      kind === "project"
        ? safeAction(() =>
            updateProjectNodeStyle(id, {
              ...(patch.status === undefined ? {} : { status: patch.status }),
              ...(patch.opacity === undefined ? {} : { cover_opacity: patch.opacity }),
              ...(patch.resetSize === undefined ? {} : { node_size: null }),
            }),
          )
        : safeAction(() =>
            updateBoardNodeStyle(id, {
              ...(patch.status === undefined ? {} : { status: patch.status }),
              ...(patch.opacity === undefined ? {} : { image_opacity: patch.opacity }),
              ...(patch.resetSize === undefined ? {} : { node_width: null, node_height: null }),
            }),
          );

    void result.then((outcome) => {
      if (outcome.ok) return;
      // The preview goes with the write that failed; the control snaps back to the row.
      if (patch.status !== undefined) setStatusDraft(null);
      if (patch.opacity !== undefined) setPercentDraft(null);
      setError(outcome.error.message);
    });
  };

  const handleStatus = (next: NodeStatus): void => {
    if (next === shownStatus) return;
    setStatusDraft(next);
    write({ status: next });
  };

  const handleOpacity = (percent: number): void => {
    const next = clamp(Math.round(percent), OPACITY_MIN_PERCENT, OPACITY_MAX_PERCENT);
    setPercentDraft(next);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => write({ opacity: next / 100 }), OPACITY_SAVE_MS);
  };

  const handleResetSize = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    write({ resetSize: true });
  };

  return (
    <section className="flex flex-col gap-2" data-testid="node-style-controls" data-kind={kind}>
      <div>
        <p className={FIELD_LABEL} id={`${ids}-status`}>
          {tr("Node status")}
        </p>
        {/* Two buttons rather than a checkbox: the choice has two names, and a segmented pair
            says which one is in force without the reader having to know what "checked" means. */}
        <div role="group" aria-labelledby={`${ids}-status`} className="flex flex-wrap gap-2">
          {(["active", "paused"] as const).map((option) => (
            <button
              key={option}
              type="button"
              className={option === shownStatus ? BUTTON_PRIMARY : BUTTON}
              aria-pressed={option === shownStatus}
              data-testid={`node-style-status-${option}`}
              onClick={() => handleStatus(option)}
            >
              {STATUS_LABEL[option]}
            </button>
          ))}
        </div>
      </div>

      {hasCover ? (
        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-opacity`}>
            {tr("Cover opacity {shownPercent}%", { shownPercent })}
          </label>
          <input
            id={`${ids}-opacity`}
            type="range"
            className="accent-teal w-full"
            min={OPACITY_MIN_PERCENT}
            max={OPACITY_MAX_PERCENT}
            step={1}
            value={shownPercent}
            data-testid="node-style-opacity"
            onChange={(event) => handleOpacity(Number(event.target.value))}
          />
        </div>
      ) : null}

      {hasSizeOverride ? (
        <div>
          <button
            type="button"
            className={BUTTON}
            data-testid="node-style-reset-size"
            onClick={handleResetSize}
          >
            {tr("Reset to automatic size")}
          </button>
        </div>
      ) : null}

      {error === null ? null : (
        <p role="alert" className="text-terracotta text-xs" data-testid="node-style-error">
          {error}
        </p>
      )}
    </section>
  );
}
