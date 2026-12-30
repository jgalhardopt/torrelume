"use client";

/** The viewer, for the controls that only the owner, or only some people, may use (ADR-0032). */
import { createContext, useContext, type ReactNode } from "react";

import type { AccessLevels } from "@/lib/people/presets";
import { accessTo, OWNER, type Viewer } from "@/lib/people/viewer";

/** Without a provider (a test, a gallery) the viewer is the owner, as before there were others. */
const ViewerContext = createContext<Viewer>(OWNER);

export function ViewerProvider({
  value,
  children,
}: {
  readonly value: Viewer;
  readonly children: ReactNode;
}) {
  return <ViewerContext value={value}>{children}</ViewerContext>;
}

export const useViewer = (): Viewer => useContext(ViewerContext);
export const useIsOwner = (): boolean => useViewer().role === "owner";
export const useAccess = (projectId: string | null): AccessLevels =>
  accessTo(useViewer(), projectId);
