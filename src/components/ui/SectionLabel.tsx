import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";

/**
 * The label over a group: "Executores", "Subtarefas", "Mandatos".
 * Sentence case, sans, 12 px, medium, muted (the `label` utility). Not spaced capitals, not
 * mono. A heading by default so the page outline stays real.
 *
 *   <SectionLabel>Executores</SectionLabel>
 *   <SectionLabel as="h3" id="subtasks-label">Subtarefas</SectionLabel>
 */
export interface SectionLabelProps extends Omit<HTMLAttributes<HTMLElement>, "className"> {
  readonly as?: "h2" | "h3" | "h4" | "p" | "span" | "div" | "legend";
  readonly className?: string;
  readonly children: ReactNode;
}

export function SectionLabel({ as: Tag = "h2", className, children, ...rest }: SectionLabelProps) {
  return (
    <Tag {...rest} className={cx("label", className)}>
      {children}
    </Tag>
  );
}
