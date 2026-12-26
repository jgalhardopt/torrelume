/**
 * The block renderer shared by the full manual (`/manual`) and the help dialog. Text takes the
 * inline marks of `inline.tsx`, and each kind of block has its own shape (paragraph, list, steps,
 * cards, callout, flow, legend, lifecycle, table, keys, code, map).
 *
 * `prefix` only makes the React keys stable and unique per surface.
 */
import type { ReactNode } from "react";

import type { ManualBlock } from "@/lib/manual/types";

import { renderInline } from "./inline";
import { ManualMap } from "./ManualMap";

export { Inline, renderInline } from "./inline";

function Block({ block, id }: { block: ManualBlock; id: string }): ReactNode {
  switch (block.kind) {
    case "text":
      return <p className="manual__text">{renderInline(block.text, id)}</p>;

    case "bullets":
      return (
        <ul className="manual__bullets">
          {block.items.map((item, index) => (
            <li key={`${id}-li${index}`}>{renderInline(item, `${id}-li${index}`)}</li>
          ))}
        </ul>
      );

    case "steps":
      return (
        <ol className="manual__steps">
          {block.items.map((item, index) => (
            <li key={`${id}-step${index}`} className="manual-step">
              <span className="manual-step__number" aria-hidden="true">
                {index + 1}
              </span>
              <div>
                <h3 className="manual-step__title">
                  {renderInline(item.title, `${id}-st${index}`)}
                </h3>
                <p className="manual-step__text">{renderInline(item.text, `${id}-sx${index}`)}</p>
              </div>
            </li>
          ))}
        </ol>
      );

    case "cards":
      return (
        <div className="manual__cards">
          {block.items.map((item, index) => (
            <article key={`${id}-card${index}`} className="manual-card">
              {item.badge === undefined ? null : (
                <span className="manual-card__badge">{item.badge}</span>
              )}
              <h3 className="manual-card__title">{renderInline(item.title, `${id}-ct${index}`)}</h3>
              <p className="manual-card__text">{renderInline(item.text, `${id}-cx${index}`)}</p>
            </article>
          ))}
        </div>
      );

    case "callout":
      return (
        <aside className={`manual-callout manual-callout--${block.tone}`}>
          <h3 className="manual-callout__title">{renderInline(block.title, `${id}-callout`)}</h3>
          <p className="manual-callout__text">{renderInline(block.text, `${id}-callout-text`)}</p>
        </aside>
      );

    case "flow":
      return (
        <figure className="manual-flow">
          <figcaption className="manual-flow__title">{block.title}</figcaption>
          <ol className="manual-flow__track">
            {block.steps.map((step, index) => (
              <li key={`${id}-flow${index}`} className="manual-flow__node">
                <span className="manual-flow__label">
                  {renderInline(step.label, `${id}-fl${index}`)}
                </span>
                <span className="manual-flow__text">
                  {renderInline(step.text, `${id}-ft${index}`)}
                </span>
              </li>
            ))}
          </ol>
          {block.note === undefined ? null : (
            <p className="manual-flow__note">{renderInline(block.note, `${id}-fn`)}</p>
          )}
        </figure>
      );

    case "legend":
      return (
        <ul className="manual__legend">
          {block.items.map((item, index) => (
            <li key={`${id}-lg${index}`} className="manual-legend__item">
              <span
                className={`manual-legend__swatch manual-tone--${item.tone}`}
                aria-hidden="true"
              />
              <div>
                <strong className="manual-legend__name">{item.name}</strong>
                <p className="manual-legend__text">{renderInline(item.text, `${id}-lt${index}`)}</p>
              </div>
            </li>
          ))}
        </ul>
      );

    case "lifecycle":
      return (
        <figure className="manual-lifecycle">
          <figcaption className="manual-flow__title">{block.title}</figcaption>
          <ol className="manual-lifecycle__track">
            {block.states.map((state, index) => (
              <li
                key={`${id}-lc${index}`}
                className={`manual-lifecycle__state manual-tone--${state.tone}`}
              >
                <span className="manual-lifecycle__name">{state.name}</span>
                <span className="manual-lifecycle__text">
                  {renderInline(state.text, `${id}-lx${index}`)}
                </span>
              </li>
            ))}
          </ol>
        </figure>
      );

    case "table":
      return (
        <div className="manual-table-wrap">
          <table className="manual-table">
            <thead>
              <tr>
                {block.head.map((cell, index) => (
                  <th key={`${id}-th${index}`}>{renderInline(cell, `${id}-th${index}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${id}-tr${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td key={`${id}-td${rowIndex}-${cellIndex}`}>
                      {renderInline(cell, `${id}-td${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case "keys":
      return (
        <table className="manual-table manual-table--keys">
          <tbody>
            {block.rows.map((row, index) => (
              <tr key={`${id}-key${index}`}>
                <td className="manual-table__keys">
                  {row.keys.map((key, keyIndex) => (
                    <kbd key={`${id}-k${index}-${keyIndex}`} className="manual__kbd">
                      {key}
                    </kbd>
                  ))}
                </td>
                <td>{renderInline(row.does, `${id}-kd${index}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );

    case "code":
      return (
        <figure className="manual-code">
          <figcaption className="manual-code__label">{block.label}</figcaption>
          <pre className="manual-code__pre">
            <code>{block.text}</code>
          </pre>
        </figure>
      );

    case "map":
      return <ManualMap block={block} id={id} />;
  }
}

export interface ManualBlocksProps {
  readonly blocks: readonly ManualBlock[];
  readonly prefix: string;
}

export function ManualBlocks({ blocks, prefix }: ManualBlocksProps) {
  return (
    <>
      {blocks.map((block, index) => (
        <Block key={`${prefix}-b${index}`} block={block} id={`${prefix}-b${index}`} />
      ))}
    </>
  );
}
