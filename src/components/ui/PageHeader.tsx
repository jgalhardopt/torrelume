import type { ReactNode } from "react";

import { cx } from "./cx";

/**
 * A page's title, an optional one-line description and an optional slot
 * for actions. No eyebrow: the title is the label ("FROTA", "FLUXO", "HITL" above the title
 * are gone). 20 px on a phone, 24 px from 40rem. Actions wrap under the title when there is no
 * room beside it, never squeezing it.
 *
 *   <PageHeader title="Atividade" description="O que mudou, do mais recente para o mais antigo." />
 *   <PageHeader title="Sentinela" actions={<button className={BUTTON_DANGER}>Parar tudo</button>} />
 */
export interface PageHeaderProps {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  /** For `aria-labelledby` on the page region. */
  readonly titleId?: string;
  readonly className?: string;
}

export function PageHeader({ title, description, actions, titleId, className }: PageHeaderProps) {
  return (
    <header className={cx("flex flex-wrap items-end justify-between gap-x-6 gap-y-3", className)}>
      <div className="min-w-0 flex-[1_1_16rem]">
        <h1 id={titleId} className="text-text text-xl font-semibold tracking-tight sm:text-2xl">
          {title}
        </h1>
        {description ? (
          <p className="text-text-muted mt-1 max-w-prose text-sm">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
