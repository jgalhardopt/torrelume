import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { isShortcutBlocked, isTypingTarget, useEscapeOverlay } from "./overlay-stack";

/**
 * One Escape stack. The bug it fixes: a dialog opened from the project panel and the
 * panel itself both bound a window listener, so a single Escape closed both.
 */
function pressEscape(): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
}

describe("useEscapeOverlay", () => {
  it("lets only the top-most overlay react, then the one below once it unmounts", () => {
    const lower = vi.fn();
    const upper = vi.fn();

    const lowerHook = renderHook(() => useEscapeOverlay(lower));
    pressEscape();
    expect(lower).toHaveBeenCalledTimes(1);

    const upperHook = renderHook(() => useEscapeOverlay(upper));
    pressEscape();
    expect(upper).toHaveBeenCalledTimes(1);
    expect(lower).toHaveBeenCalledTimes(1); // the lower overlay did NOT also close

    upperHook.unmount();
    pressEscape();
    expect(lower).toHaveBeenCalledTimes(2); // with the top gone, the lower handles it again

    lowerHook.unmount();
  });

  it("ignores keys other than Escape", () => {
    const onClose = vi.fn();
    renderHook(() => useEscapeOverlay(onClose));

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });

    expect(onClose).not.toHaveBeenCalled();
  });

  it("returns focus to the trigger when the overlay unmounts", () => {
    const trigger = document.createElement("button");
    const overlay = document.createElement("button");
    document.body.append(trigger, overlay);
    trigger.focus();

    const hook = renderHook(() => useEscapeOverlay(() => {}));
    overlay.focus();
    expect(document.activeElement).toBe(overlay);

    hook.unmount();

    expect(document.activeElement).toBe(trigger);
    trigger.remove();
    overlay.remove();
  });
});

// The one rule every window-level single-key shortcut asks.
describe("isShortcutBlocked", () => {
  const key = (init: KeyboardEventInit, target?: EventTarget): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", init);
    if (target !== undefined) Object.defineProperty(event, "target", { value: target });
    return event;
  };

  it("lets a bare key through when nothing is open and nobody is typing", () => {
    expect(isShortcutBlocked(key({ key: "v" }, document.body))).toBe(false);
  });

  it("blocks a key with a modifier, and a key aimed at a field", () => {
    expect(isShortcutBlocked(key({ key: "v", metaKey: true }))).toBe(true);
    expect(isShortcutBlocked(key({ key: "v", ctrlKey: true }))).toBe(true);
    expect(isShortcutBlocked(key({ key: "v", altKey: true }))).toBe(true);
    for (const tag of ["input", "textarea", "select"]) {
      const field = document.createElement(tag);
      expect(isTypingTarget(field)).toBe(true);
      expect(isShortcutBlocked(key({ key: "v" }, field))).toBe(true);
    }
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    // jsdom does not compute isContentEditable from the attribute.
    Object.defineProperty(editable, "isContentEditable", { value: true });
    expect(isShortcutBlocked(key({ key: "v" }, editable))).toBe(true);
  });

  it("blocks every key while any overlay is open, wherever the focus is", () => {
    const button = document.createElement("button");
    const { unmount } = renderHook(() => useEscapeOverlay(() => undefined));
    expect(isShortcutBlocked(key({ key: "v" }, button))).toBe(true);
    expect(isShortcutBlocked(key({ key: "?" }, document.body))).toBe(true);
    unmount();
    expect(isShortcutBlocked(key({ key: "v" }, button))).toBe(false);
  });
});
