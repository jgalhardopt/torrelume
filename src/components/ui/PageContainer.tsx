import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";

/**
 * The one page-width recipe. Every secondary page (Atividade, Analítica,
 * Aprovações, Definições, Sentinela, Pesquisa, Sala) sits in `default` (70rem, the project
 * panel's 1120 px); long prose such as the Manual sits in `narrow` (45rem, a reading measure).
 * The gutter is `safe-x` (1 rem, 1.5 rem from 40rem, never under the notch); the bottom pads
 * past the iOS home indicator. Sections inside are spaced `gap-6`.
 *
 * On a phone the top pad is 1 rem (2 rem from 40rem), and where the tab bar is on the
 * page the bottom pad drops the home-indicator inset: the tab bar already pads by it, and the
 * page ends above the tab bar (`shell.css`, `.torrelume-page`). `wide` (ADR-0022 A1) is for the
 * dashboard-like pages (Sala, Correio, Agenda): 70rem like `default` up to a 100rem window, then
 * up to 100rem, so a 27" screen is not more than half margin.
 *
 *   <PageContainer>…</PageContainer>
 *   <PageContainer width="narrow" as="article">…</PageContainer>
 */
export interface PageContainerProps extends Omit<HTMLAttributes<HTMLElement>, "className"> {
  readonly width?: "default" | "narrow" | "wide";
  /** `(admin)/layout.tsx` already renders `<main>`, so the default is a `<div>`. */
  readonly as?: "div" | "main" | "section" | "article";
  readonly className?: string;
  readonly children: ReactNode;
}

export function PageContainer({
  width = "default",
  as: Tag = "div",
  className,
  children,
  ...rest
}: PageContainerProps) {
  return (
    <Tag
      {...rest}
      data-width={width}
      className={cx(
        "torrelume-page safe-x mx-auto flex w-full flex-col gap-6 pt-4 pb-[calc(2rem+env(safe-area-inset-bottom))] sm:pt-8",
        width === "narrow"
          ? "max-w-reading"
          : width === "wide"
            ? "max-w-page xwide:max-w-dash"
            : "max-w-page",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
