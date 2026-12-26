"use client";

/**
 * Which of the two home views is on screen, and how to switch it.
 *
 * The active view is URL state, not component state: `?view=list` is the list, `?view=canvas`
 * the canvas, and no param is the device default. That makes the view shareable, survives a
 * refresh and keeps the Back button honest — the same rule `?project=` / `?task=` follow in the
 * slide-over. Writes use `replaceUrl()` (history.replaceState, no server refetch), so switching
 * does not pile up history entries or jump the scroll position of the list.
 *
 * Moved out of `TopBar.tsx` because three places now switch the view: the top bar's
 * Lista / Canvas links, the phone tab bar and the `v` hotkey.
 */
import { useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { homeUrl, replaceUrl } from "@/lib/url/replace-url";
import { usePhone } from "@/hooks/usePhone";

export const VIEW_PARAM = "view";
export const LIST_VIEW = "list";
export const CANVAS_VIEW = "canvas";

export type ShellView = "canvas" | "list";

/** `useSearchParams()` returns a read-only superset of `URLSearchParams`. */
type ReadableParams = { get(name: string): string | null; toString(): string };

/**
 * The view `params` asks for. On a desktop anything but `view=list` is the canvas. On a phone the
 * default is the list instead: a graph fitted into 430 px is a few tiny nodes in a sea of black,
 * while the list carries the same tasks at a readable size. `view=canvas` still opens the canvas.
 */
export function viewFromParams(params: ReadableParams, phone = false): ShellView {
  const asked = params.get(VIEW_PARAM);
  if (asked === LIST_VIEW) return "list";
  if (asked === CANVAS_VIEW) return "canvas";
  return phone ? "list" : "canvas";
}

/** The current home view and a setter that keeps every other param (`?project=`, `?task=`…). */
export function useShellView(): {
  readonly view: ShellView;
  readonly setView: (next: ShellView) => void;
} {
  const searchParams = useSearchParams();
  const phone = usePhone();
  const view = viewFromParams(searchParams, phone);

  const setView = useCallback(
    (next: ShellView): void => {
      const params = new URLSearchParams(searchParams.toString());
      if (next === "list") params.set(VIEW_PARAM, LIST_VIEW);
      // On a phone the canvas is the non-default view, so it has to be asked for by name.
      else if (phone) params.set(VIEW_PARAM, CANVAS_VIEW);
      else params.delete(VIEW_PARAM);

      replaceUrl(homeUrl(params.toString()));
    },
    [searchParams, phone],
  );

  return { view, setView };
}
