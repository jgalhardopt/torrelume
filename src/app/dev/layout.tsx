import type { ReactNode } from "react";
import { notFound } from "next/navigation";

/**
 * The component galleries are a tool for whoever works on the code. A production build answers 404
 * unless `DEV_GALLERY=1`, which the e2e run sets.
 */
export const dynamic = "force-dynamic";

export default function DevLayout({ children }: Readonly<{ children: ReactNode }>) {
  if (process.env.NODE_ENV === "production" && process.env.DEV_GALLERY !== "1") notFound();
  return children;
}
