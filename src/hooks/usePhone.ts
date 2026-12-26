"use client";

import { useSyncExternalStore } from "react";

/** Below Tailwind's `sm`: the width at which the shell stops being a desktop layout. */
export const PHONE_QUERY = "(max-width: 639px)";

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const mql = window.matchMedia(PHONE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

const getSnapshot = (): boolean =>
  typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
/** The server (and the hydration pass) renders the desktop shape; a phone flips right after. */
const getServerSnapshot = (): boolean => false;

/** True on a phone-width viewport. */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
