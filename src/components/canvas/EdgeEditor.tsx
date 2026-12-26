"use client";

/**
 * The panel that edits one connective line.
 *
 * A line may carry text or none, and its type and look can change, so the panel answers all
 * four: the text, whether it is drawn, the type, and the
 * appearance (traço / cor / espessura).
 *
 * It borrows `ProjectModal`'s contract (portal to `document.body`, `Esc` closes, brand-token
 * controls from `src/components/slide-over/controls.ts`) but is **not** a modal: it is a small
 * bottom-centre panel over the canvas, because the thing being edited is *on* the canvas and a
 * backdrop would hide the live preview. That is also why it takes no backdrop click — clicking
 * the pane is how you keep looking at your graph while the panel is open.
 *
 * Every change is previewed immediately through `onPreview`; `CanvasView` holds that as an
 * override on the derived edge until the Realtime `UPDATE` lands, so the line the owner is
 * looking at *is* the line they are describing. Cancel and `Esc` drop the preview, Save commits.
 *
 * A board spoke has no `kind` (a membership means exactly one thing), so that field is simply
 * absent for `family: "board"` rather than disabled.
 */
import { tr } from "@/i18n/canvas";
import { useCallback, useId, useRef, useState } from "react";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, FIELD, FIELD_LABEL } from "@/components/ui";
import type { EdgeKind } from "@/lib/contracts/common";
import {
  EDGE_COLOUR_LABEL,
  EDGE_COLOUR_VALUES,
  EDGE_DASH_LABEL,
  EDGE_DASH_VALUES,
  EDGE_KIND_HINT,
  EDGE_KIND_LABEL,
  EDGE_LABEL_MAX,
  EDGE_SWATCH,
  EDGE_WIDTH_VALUES,
  type EdgeColour,
  type EdgeDash,
  type EdgeStyle,
  type EdgeWidth,
} from "./edge-style";

/** Which table the line lives in — the only thing that changes about the form. */
export type EdgeFamilyKind = "project" | "board";

/** The line as it currently stands, which is what the form opens on. */
export type EdgeEditorTarget = {
  /** `project_edges.id`, or `board-edge:<boardId>:<projectId>` for a spoke. */
  readonly id: string;
  readonly family: EdgeFamilyKind;
  readonly kind: EdgeKind;
  /** The stored text, empty string for "no text". */
  readonly label: string;
  readonly style: EdgeStyle;
};

/** Exactly what the two actions take: kind is dropped for a board spoke by the caller. */
export type EdgeEditPatch = {
  readonly kind: EdgeKind;
  readonly label: string | null;
  readonly style: EdgeStyle;
};

export type EdgeEditorProps = {
  readonly target: EdgeEditorTarget;
  readonly pending?: boolean;
  readonly error?: string | null;
  /** Paint this state on the canvas now, without writing it. */
  readonly onPreview: (patch: EdgeEditPatch) => void;
  readonly onSave: (patch: EdgeEditPatch) => void;
  /** Cut the line — the same write the Delete key performs. */
  readonly onDelete: () => void;
  readonly onClose: () => void;
};

const KIND_VALUES: readonly EdgeKind[] = ["depends_on", "relates_to", "blocks"];

/** "Inherit the kind default" is a real choice, not the absence of one, so it gets a button. */
const INHERIT_LABEL = tr("Default");

const patchOf = (
  kind: EdgeKind,
  label: string,
  style: EdgeStyle,
  showLabel: boolean,
): EdgeEditPatch => {
  const text = label.trim();
  return {
    kind,
    label: text.length === 0 ? null : text,
    // `show_label: true` is the default, so it is left out: the column stays sparse and only ever
    // records what the owner actually said no to.
    style: showLabel ? style : { ...style, show_label: false },
  };
};

export function EdgeEditor({
  target,
  pending = false,
  error = null,
  onPreview,
  onSave,
  onDelete,
  onClose,
}: EdgeEditorProps) {
  const ids = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);

  const [kind, setKind] = useState<EdgeKind>(target.kind);
  const [label, setLabel] = useState(target.label);
  const [showLabel, setShowLabel] = useState(target.style.show_label !== false);
  const [dash, setDash] = useState<EdgeDash | undefined>(target.style.dash);
  const [colour, setColour] = useState<EdgeColour | undefined>(target.style.colour);
  const [width, setWidth] = useState<EdgeWidth | undefined>(target.style.width);

  /** The live draft, as the two actions want it. Recomputed rather than stored. */
  const draft = useCallback(
    (over: Partial<{ kind: EdgeKind; label: string; showLabel: boolean } & EdgeStyle> = {}) => {
      const style: EdgeStyle = {};
      const nextDash = "dash" in over ? over.dash : dash;
      const nextColour = "colour" in over ? over.colour : colour;
      const nextWidth = "width" in over ? over.width : width;
      if (nextDash !== undefined) style.dash = nextDash;
      if (nextColour !== undefined) style.colour = nextColour;
      if (nextWidth !== undefined) style.width = nextWidth;

      return patchOf(over.kind ?? kind, over.label ?? label, style, over.showLabel ?? showLabel);
    },
    [kind, label, showLabel, dash, colour, width],
  );

  /** One place that both updates a field and paints it, so a control can never do only one. */
  const preview = useCallback(
    (over: Parameters<typeof draft>[0]) => onPreview(draft(over)),
    [draft, onPreview],
  );

  // `Esc` closes from anywhere, exactly as it does for the slide-over and `ProjectModal`.
  // Through the shared overlay stack rather than a capture listener: the capture
  // version closed the editor even when a higher overlay (palette, slide-over) was on top,
  // dropping the unsaved draft. The canvas's focus-clear handler already bails on
  // `editingEdgeId`, so nothing else needs the capture phase.
  useEscapeOverlay(onClose);

  // Focus the text field on open: naming the line is what the owner came here for.
  // A callback ref, not an effect: `Portal` renders its children after its own mount
  // effect, so an effect here ran while the panel did not exist yet.
  const attachPanel = useCallback((node: HTMLDivElement | null): void => {
    panelRef.current = node;
    node?.querySelector<HTMLInputElement>("input[type=text]")?.focus();
  }, []);

  const shownStroke = colour === undefined ? undefined : EDGE_SWATCH[colour];

  return (
    <Portal>
      <div
        ref={attachPanel}
        role="dialog"
        aria-label={tr("Edit connection")}
        data-testid="edge-editor"
        className="torrelume-edge-editor glass border-border shadow-glass"
        onKeyDown={(event) => {
          // Enter anywhere but a control saves — the canvas opens this panel with Enter too.
          // Every form control is excluded (a radio/checkbox activation is an Enter),
          // not just buttons; saving mid-tweak used to close the panel over a half-made change.
          const target = event.target;
          if (event.key !== "Enter") return;
          if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) return;
          if (target instanceof HTMLTextAreaElement || target instanceof HTMLButtonElement) return;
          event.preventDefault();
          onSave(draft());
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-text text-xs font-semibold">{tr("Edit connection")}</h2>
          <span
            aria-hidden
            className="torrelume-edge-editor__swatch"
            style={shownStroke === undefined ? undefined : { background: shownStroke }}
          />
        </div>

        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-text`}>
            {tr("Text")}
          </label>
          <input
            id={`${ids}-text`}
            type="text"
            className={FIELD}
            value={label}
            maxLength={EDGE_LABEL_MAX}
            autoComplete="off"
            placeholder={tr("no text")}
            onChange={(event) => {
              setLabel(event.target.value);
              preview({ label: event.target.value });
            }}
          />
        </div>

        <label className="text-text-muted flex min-h-11 items-center gap-2 text-data sm:min-h-0">
          <input
            type="checkbox"
            className="accent-teal"
            checked={showLabel}
            onChange={(event) => {
              setShowLabel(event.target.checked);
              preview({ showLabel: event.target.checked });
            }}
          />
          {tr("Show text")}
        </label>

        {target.family === "board" ? null : (
          <fieldset>
            <legend className={FIELD_LABEL}>{tr("Type")}</legend>
            <div className="flex flex-col gap-1">
              {KIND_VALUES.map((value) => (
                <label
                  key={value}
                  className="text-text flex min-h-11 cursor-pointer items-start gap-2 py-1.5 text-data sm:min-h-0 sm:py-0"
                >
                  <input
                    type="radio"
                    name={`${ids}-kind`}
                    className="accent-teal mt-0.5"
                    checked={kind === value}
                    onChange={() => {
                      setKind(value);
                      preview({ kind: value });
                    }}
                  />
                  <span>
                    {EDGE_KIND_LABEL[value]}
                    <span className="text-text-muted block text-xs">{EDGE_KIND_HINT[value]}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <fieldset>
          <legend className={FIELD_LABEL}>{tr("Line style")}</legend>
          <div className="flex flex-wrap gap-1">
            <OptionButton
              active={dash === undefined}
              label={INHERIT_LABEL}
              onClick={() => {
                setDash(undefined);
                preview({ dash: undefined });
              }}
            />
            {EDGE_DASH_VALUES.map((value) => (
              <OptionButton
                key={value}
                active={dash === value}
                label={EDGE_DASH_LABEL[value]}
                onClick={() => {
                  setDash(value);
                  preview({ dash: value });
                }}
              />
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={FIELD_LABEL}>{tr("Color")}</legend>
          <div className="flex flex-wrap items-center gap-1">
            <OptionButton
              active={colour === undefined}
              label={INHERIT_LABEL}
              onClick={() => {
                setColour(undefined);
                preview({ colour: undefined });
              }}
            />
            {EDGE_COLOUR_VALUES.map((value) => (
              <button
                key={value}
                type="button"
                title={EDGE_COLOUR_LABEL[value]}
                aria-label={EDGE_COLOUR_LABEL[value]}
                aria-pressed={colour === value}
                className={`torrelume-edge-editor__colour${colour === value ? " is-active" : ""}`}
                style={{ background: EDGE_SWATCH[value] }}
                onClick={() => {
                  setColour(value);
                  preview({ colour: value });
                }}
              />
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={FIELD_LABEL}>{tr("Thickness")}</legend>
          <div className="flex flex-wrap gap-1">
            <OptionButton
              active={width === undefined}
              label={INHERIT_LABEL}
              onClick={() => {
                setWidth(undefined);
                preview({ width: undefined });
              }}
            />
            {EDGE_WIDTH_VALUES.map((value) => (
              <OptionButton
                key={value}
                active={width === value}
                label={String(value)}
                onClick={() => {
                  setWidth(value);
                  preview({ width: value });
                }}
              />
            ))}
          </div>
        </fieldset>

        {error === null ? null : (
          <p role="alert" className="text-terracotta text-xs">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            className={BUTTON_PRIMARY}
            disabled={pending}
            onClick={() => onSave(draft())}
          >
            {pending ? tr("Saving…") : tr("Save")}
          </button>
          <button type="button" className={BUTTON} onClick={onClose}>
            {tr("Cancel")}
          </button>
          <button type="button" className={`${BUTTON_DANGER} ml-auto`} onClick={onDelete}>
            {tr("Cut")}
          </button>
        </div>
      </div>
    </Portal>
  );
}

/** A small mono toggle, the shape the slide-over's `BUTTON` already has. */
function OptionButton({
  active,
  label,
  onClick,
}: {
  readonly active: boolean;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`${BUTTON} min-w-11 justify-center sm:min-w-0 ${active ? "border-teal/60 text-teal" : ""}`}
    >
      {label}
    </button>
  );
}
