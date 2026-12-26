import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";

/** The element a state's title is drawn as (`as`): a paragraph, or a heading of that level. */
export type StateTitleTag = "p" | "h1" | "h2" | "h3";

/**
 * The empty state of a data region: what will appear here, and how to
 * add the first one. Not "Nenhuma tarefa pendente." alone. Unframed by default so it can sit
 * inside a panel without becoming a card in a card; `framed` draws the dashed outline for a
 * region that stands on the page by itself.
 *
 *   <EmptyState
 *     title="Ainda não há tarefas neste projeto"
 *     description="As tarefas que criares aqui, ou que um agente abrir, aparecem nesta lista."
 *     action={<button className={BUTTON_PRIMARY}>Nova tarefa</button>}
 *   />
 */
export interface EmptyStateProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "title" | "className"
> {
  /** What will appear here. */
  readonly title: ReactNode;
  /** How the first one gets here. */
  readonly description?: ReactNode;
  /** The action that adds the first one, when there is one. */
  readonly action?: ReactNode;
  readonly framed?: boolean;
  readonly className?: string;
  /**
   * The title's element. A paragraph inside a region (the default); `h1` when the state *is* the
   * page (a not-found or error page has nothing else to head it), `h2`/`h3` under a page title.
   */
  readonly as?: StateTitleTag;
}

export function EmptyState({
  title,
  description,
  action,
  framed = false,
  className,
  as: Title = "p",
  ...rest
}: EmptyStateProps) {
  return (
    <div
      {...rest}
      data-state="empty"
      className={cx(
        "flex flex-col items-center gap-1 px-4 py-8 text-center",
        framed && "rounded-panel border-border border border-dashed",
        className,
      )}
    >
      <Title className="text-text text-sm font-medium">{title}</Title>
      {description ? <p className="text-text-muted max-w-prose text-sm">{description}</p> : null}
      {action ? <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}
