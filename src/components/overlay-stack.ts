"use client";

/**
 * A single Escape stack for layered overlays.
 *
 * Every dialog used to bind its own window-level `keydown` listener and close on
 * `Escape`. When one overlay opened on top of another (the share dialog or the
 * image lightbox inside the project panel), one keypress closed both, because
 * both listeners fired. This module keeps the overlays in mount order and only
 * lets the top-most one react to `Escape`, so a keypress closes one layer.
 *
 * Deliberately tiny: no context, no provider. Components call `useEscapeOverlay`
 * with their own close callback and the ordering falls out of mount order.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const stack: symbol[] = [];

function push(id: symbol): () => void {
  stack.push(id);
  return () => {
    const index = stack.lastIndexOf(id);
    if (index !== -1) stack.splice(index, 1);
  };
}

/** `true` when `id` is the most recently mounted overlay still open. */
export function isTopOverlay(id: symbol): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}

/**
 * `true` while *any* stacked overlay is open. Non-overlay Escape listeners (the
 * canvas's tag/board-focus clear, the top bar's overflow menu) consult this so one keypress
 * never fires both the overlay's close and their own action.
 */
export function hasOpenOverlay(): boolean {
  return stack.length > 0;
}

/** A keystroke aimed at a field is the user typing, not a hotkey. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Whether a window-level single-key shortcut (`v`, `?`, `0`, Enter on a selected
 * edge) must stay quiet for this keystroke: a modifier is held, the user is typing in a field, or
 * a modal overlay is open. Every `aria-modal` dialog registers through `useEscapeOverlay`, so an
 * open palette, help, inbox or project panel owns the keyboard: typing "serv" while the palette's
 * field had not taken focus yet used to fire `v` and switch the view behind it.
 */
export function isShortcutBlocked(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  if (isTypingTarget(event.target)) return true;
  return hasOpenOverlay();
}

/**
 * Registers `onClose` as this overlay's Escape handler. Only the top-most
 * registered overlay reacts; lower layers stay open. Registration happens once
 * on mount (the latest callback is read through a ref), so a re-render cannot
 * re-order the stack while a child overlay is open.
 */
export function useEscapeOverlay(onClose: () => void): void {
  const handlerRef = useRef(onClose);

  useEffect(() => {
    handlerRef.current = onClose;
  });

  // A layout effect, so the overlay leaves the stack in the commit that takes it off the page. As a
  // passive effect it left after the next paint, and a `v` pressed in between was dropped.
  const [id] = useState(() => Symbol("overlay"));
  useLayoutEffect(() => push(id), [id]);

  useEffect(() => {
    // Remember what had focus when this overlay opened, and return it there on close,
    // so a keyboard/screen-reader user is not dropped back to `<body>`.
    const previous =
      typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);

    const handle = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && isTopOverlay(id)) handlerRef.current();
    };
    window.addEventListener("keydown", handle);

    return () => {
      window.removeEventListener("keydown", handle);
      if (previous !== null && previous.isConnected) previous.focus();
    };
  }, [id]);
}
