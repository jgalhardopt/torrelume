"use client";

/**
 * The shell's two menus ("Novo" and "Mais") share this popover.
 *
 * It keeps three behaviours of the old "⋯" overflow (Mobile pass 2):
 * - Portalled to `document.body`: the top bar is `overflow-hidden` (that is what stops a control
 *   from widening the document) and would clip the menu.
 * - Mounted while closed and hidden with the `hidden` attribute: an item that opens a dialog
 *   (Novo projeto, Ajuda…) owns that dialog, so unmounting the item on close destroyed the dialog
 *   before it was seen, and the `?` hotkey of Ajuda needs its listener alive.
 * - Esc closes the menu only when no dialog is stacked above it (`hasOpenOverlay`).
 *
 * New: the menu is placed against the control that opened it (under the top-bar trigger, or
 * above the phone tab bar), focus moves into it on open, the arrow keys move between items, and
 * Esc gives the focus back to the trigger.
 *
 * Two keyboard fixes. Choosing an item gives the focus back to the trigger before the menu
 * hides: a dialog the item opens remembers what had focus, and a button inside a hidden
 * menu cannot take it back, so closing Novo projeto or Ajuda dropped the focus on `<body>`. And
 * the menu sits in the tab order right after its trigger: it is portalled to the end of
 * `<body>`, so Tab past its last item (or Shift+Tab before its first) closes it and goes on from
 * the trigger, not from the end of the document.
 *
 * It is a disclosure (a button with `aria-expanded` / `aria-controls` and a group of links and
 * buttons), not an ARIA `menu`: the items are ordinary links and buttons owned by other
 * components, and a `role="menu"` would promise menu-item semantics they do not have.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Portal } from "@/components/portal";
import { hasOpenOverlay } from "@/components/overlay-stack";
import { cx } from "@/components/ui";

/** A row of a shell menu: 36 px (44 px under a finger), sentence case, never wrapping. */
export const MENU_ITEM = cx(
  "control flex w-full min-w-0 items-center gap-2.5 whitespace-nowrap rounded-control px-3 text-left text-sm text-text transition-colors hover:bg-surface",
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal",
);
/** The row of the page the user is on. */
export const MENU_ITEM_CURRENT = "bg-teal/10 text-teal hover:bg-teal/15";

export type MenuPlacement = "below-start" | "below-end" | "above-end";
/** Which control opened the menu, so only that one reports `aria-expanded`. */
export type MenuSource = "top" | "tabs";

const FOCUSABLE = "a[href],button:not([disabled])";

/** Everything Tab can stop on, in document order (what the browser walks). */
const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]",
].join(",");

function isTabbable(element: HTMLElement): boolean {
  return (
    element.tabIndex >= 0 &&
    element.closest("[inert],[hidden]") === null &&
    // `offsetParent` is null for a fixed element; a box that renders has client rects.
    (element.getClientRects().length > 0 || element.offsetParent !== null)
  );
}

/**
 * Tab from the menu's last item: on to whatever follows the trigger in the page, skipping the
 * menu itself (it lives at the end of `<body>`). The trigger when nothing follows it.
 */
function focusAfter(anchor: HTMLElement, panel: HTMLElement): void {
  const stops = [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) => !panel.contains(element) && (element === anchor || isTabbable(element)),
  );
  const at = stops.indexOf(anchor);
  const next = at === -1 ? undefined : stops[at + 1];
  (next ?? anchor).focus();
}

/** The items on screen: a row hidden at this width (Canvas is a phone-only row) is skipped. */
function visibleItems(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (item) => item.offsetParent !== null || item === document.activeElement,
  );
}

const GAP = 4;
const EDGE = 8;
/** `.tb-menu` width in `shell.css` (14rem); used to keep a left-aligned menu on screen. */
const MENU_WIDTH = 224;

function placeAgainst(anchor: HTMLElement, placement: MenuPlacement): CSSProperties {
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (placement === "above-end") {
    return {
      bottom: vh - rect.top + GAP,
      right: Math.max(EDGE, vw - rect.right),
      maxHeight: Math.max(160, rect.top - GAP - EDGE),
    };
  }

  const vertical = {
    top: rect.bottom + GAP,
    maxHeight: Math.max(160, vh - rect.bottom - GAP - EDGE),
  };
  if (placement === "below-end") return { ...vertical, right: Math.max(EDGE, vw - rect.right) };
  return {
    ...vertical,
    left: Math.min(Math.max(EDGE, rect.left), Math.max(EDGE, vw - MENU_WIDTH - EDGE)),
  };
}

interface MenuState {
  readonly open: boolean;
  readonly source: MenuSource | null;
  readonly anchor: HTMLElement | null;
  readonly style: CSSProperties;
}

const CLOSED: MenuState = { open: false, source: null, anchor: null, style: {} };

export interface MenuControl extends MenuState {
  /** Opens against `anchor`, or closes when the same source has it open already. */
  readonly toggle: (anchor: HTMLElement, placement: MenuPlacement, source?: MenuSource) => void;
  readonly close: () => void;
}

export function useMenu(): MenuControl {
  const [state, setState] = useState<MenuState>(CLOSED);

  const toggle = useCallback(
    (anchor: HTMLElement, placement: MenuPlacement, source: MenuSource = "top"): void => {
      setState((current) =>
        current.open && current.source === source
          ? { ...current, open: false }
          : { open: true, source, anchor, style: placeAgainst(anchor, placement) },
      );
    },
    [],
  );
  const close = useCallback((): void => setState((current) => ({ ...current, open: false })), []);

  return { ...state, toggle, close };
}

export interface MenuPopoverProps {
  readonly id: string;
  readonly menu: MenuControl;
  /** Accessible name of the group (the trigger's name is a good default). */
  readonly label: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

export function MenuPopover({ id, menu, label, testId, children }: MenuPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { open, anchor, close } = menu;

  useEffect(() => {
    if (!open) return;

    const onKey = (event: globalThis.KeyboardEvent): void => {
      // A dialog opened from the menu is a stacked overlay above it; its Esc must not
      // also close the menu, or one keypress would close both.
      if (event.key !== "Escape" || hasOpenOverlay()) return;
      close();
      anchor?.focus();
    };
    const onPointer = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return;
      // The menu is portalled, so "outside" is neither the trigger nor the menu.
      if (anchor?.contains(event.target) === true) return;
      if (panelRef.current?.contains(event.target) === true) return;
      close();
    };
    // The menu is placed against its trigger once, when it opens; a resize would leave it
    // floating somewhere else, so it closes instead.
    const onResize = (): void => close();

    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("resize", onResize);

    // Focus the first item so the keyboard can carry on from the trigger. On the next frame:
    // the `hidden` attribute is only lifted by this render's commit.
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel !== null) visibleItems(panel)[0]?.focus();
    });

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor, close, open]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const panel = panelRef.current;
    if (panel === null) return;

    if (event.key === "Tab") {
      const items = visibleItems(panel);
      const active = document.activeElement;
      const leavingBack = event.shiftKey && active === items[0];
      const leavingOn = !event.shiftKey && active === items[items.length - 1];
      if (anchor === null || (!leavingBack && !leavingOn)) return;
      event.preventDefault();
      close();
      if (leavingBack) anchor.focus();
      else focusAfter(anchor, panel);
      return;
    }

    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(event.key)) return;

    const items = visibleItems(panel);
    if (items.length === 0) return;
    event.preventDefault();

    const at = items.indexOf(document.activeElement as HTMLElement);
    const last = items.length - 1;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : event.key === "ArrowDown"
            ? (at + 1) % items.length
            : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  function handleClick(event: MouseEvent<HTMLDivElement>): void {
    // A chosen item closes the menu; a click on the padding between items does not.
    if (!(event.target instanceof Element) || event.target.closest(FOCUSABLE) === null) return;
    // Focus the trigger first, in this same event: a dialog the item opens records the
    // focused element when it mounts and returns there on close. Left on the item, that is a
    // button in a menu about to be hidden, where `.focus()` does nothing, and the focus fell to
    // `<body>`.
    anchor?.focus();
    close();
  }

  return (
    <Portal>
      <div
        ref={panelRef}
        id={id}
        role="group"
        aria-label={label}
        hidden={!open}
        data-open={open}
        data-testid={testId}
        style={menu.style}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        className="tb-menu panel rounded-panel flex flex-col gap-0.5 p-1.5"
      >
        {children}
      </div>
    </Portal>
  );
}
