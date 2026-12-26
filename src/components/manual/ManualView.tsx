/**
 * The full manual (`/manual`).
 *
 * No state and no client code: the page loads the text in the instance's language and this
 * renders each block with `ManualBlocks`, the same renderer the help dialog uses for the excerpt.
 * The infographic blocks (`legend`, `flow`, `lifecycle`, `cards`) are CSS diagrams from
 * `manual.css`, drawn for paper: no images, no animation, page breaks under control.
 */
import { tr } from "@/i18n/manual";
import { formatDate } from "@/lib/format";
import type { Manual } from "@/lib/manual/types";

import { Inline, ManualBlocks } from "./ManualBlocks";
import { PrintButton } from "./PrintButton";
import "./manual.css";

export interface ManualViewProps {
  readonly manual: Manual;
  /** This install's address, for the footer (a printed copy says where it came from). */
  readonly site: string;
  /** ISO date of the last revision. */
  readonly updatedAt: string;
}

export function ManualView({ manual, site, updatedAt }: ManualViewProps) {
  const { sections } = manual;
  return (
    <article className="manual" data-testid="manual">
      <header className="manual__hero">
        <h1 className="manual__title">{manual.title}</h1>
        <p className="manual__subtitle">{manual.subtitle}</p>
        <p className="manual__meta">
          {/* The revision date in the app's date format ("14 nov 2026"), not ISO. */}
          <span>
            {tr("Updated")} <time dateTime={updatedAt}>{formatDate(updatedAt)}</time>
          </span>
          <span>{tr("{count} sections", { count: sections.length })}</span>
        </p>
        <div className="manual__actions manual__no-print">
          <PrintButton />
        </div>
      </header>

      <nav className="manual__toc manual__no-print" aria-label={tr("Manual contents")}>
        <h2 className="manual__toc-title">{tr("Contents")}</h2>
        <ol className="manual__toc-list">
          {sections.map((section, index) => (
            <li key={section.id}>
              {/* `control-sm`: 32 px on a desktop, 44 px under a finger (docs/03 §8.5). */}
              <a href={`#${section.id}`} className="manual__toc-link control-sm">
                <span className="manual__toc-number">{String(index + 1).padStart(2, "0")}</span>
                {section.label}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {sections.map((section, index) => (
        <section
          key={section.id}
          id={section.id}
          data-testid={`manual-section-${section.id}`}
          className="manual-section"
        >
          <div className="manual-section__head">
            <span className="manual-section__number" aria-hidden="true">
              {String(index + 1).padStart(2, "0")}
            </span>
            <div>
              <h2 className="manual-section__title">{section.title}</h2>
              <p className="manual-section__intro">
                <Inline text={section.intro} prefix={`${section.id}-intro`} />
              </p>
            </div>
          </div>
          <div className="manual-section__body">
            <ManualBlocks blocks={section.blocks} prefix={section.id} />
          </div>
        </section>
      ))}

      <footer className="manual__footer">
        <p>
          {tr("{app}, at")} <code className="manual__code">{site}</code>
        </p>
        <div className="manual__no-print">
          <PrintButton />
        </div>
      </footer>
    </article>
  );
}
