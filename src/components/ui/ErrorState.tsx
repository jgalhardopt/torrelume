import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";
import type { StateTitleTag } from "./EmptyState";

/**
 * A data region that failed to load: what failed, what to do, and a slot
 * for the retry. Terracotta (urgency), `role="alert"`. A failed read is never shown as an empty
 * list. Unframed by default; `framed` for a region that stands on the page by itself.
 *
 *   <ErrorState
 *     title="Não foi possível ler a atividade."
 *     description="Recarrega a página. Se continuar, vê o estado do Supabase na Sentinela."
 *     action={<button className={BUTTON} onClick={retry}>Tentar de novo</button>}
 *   />
 */
export interface ErrorStateProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "title" | "className"
> {
  /** What failed. */
  readonly title: ReactNode;
  /** What to do about it. */
  readonly description?: ReactNode;
  /** The retry (a button, a link). */
  readonly action?: ReactNode;
  readonly framed?: boolean;
  readonly className?: string;
  /**
   * The title's element. A paragraph inside a region (the default); `h1` when the state *is* the
   * page (a not-found or error page has nothing else to head it), `h2`/`h3` under a page title.
   */
  readonly as?: StateTitleTag;
}

export function ErrorState({
  title,
  description,
  action,
  framed = false,
  className,
  as: Title = "p",
  ...rest
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      {...rest}
      data-state="error"
      className={cx(
        "flex flex-col items-center gap-1 px-4 py-8 text-center",
        framed && "rounded-panel border-terracotta/50 border border-dashed",
        className,
      )}
    >
      <Title className="text-terracotta text-sm font-medium">{title}</Title>
      {description ? <p className="text-text-muted max-w-prose text-sm">{description}</p> : null}
      {action ? <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}
