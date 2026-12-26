/**
 * A deliberately tiny Markdown renderer for the slide-over
 * (`projects.context_md`, `projects.goals_md`, `tasks.description_md`).
 *
 * Why not a library: it would be one more dependency, and — more to the
 * point — every one of these fields is written by an agent or an ingest payload, i.e. by
 * untrusted-ish input. This renderer never produces HTML strings and never touches
 * `dangerouslySetInnerHTML`; it emits React elements, so anything it does not recognise is
 * escaped text by construction. A `<script>` in a description renders as the literal
 * characters `<script>`.
 *
 * Supported, and nothing else:
 *   #, ##, ### headings · `-`/`*` bullet lists · blank-line separated paragraphs
 *   **bold** · *italic* · `code` · [text](https://…)
 *   reports are long agent write-ups — ``` fenced code blocks (shown verbatim, as text) ·
 *   `1.` numbered lists · `| a | b |` pipe tables with a `|---|` separator row · `---` rules
 *
 * Link hrefs are restricted to http/https; any other scheme (`javascript:`, `data:`) is
 * rendered as plain text rather than linked.
 */
import type { JSX, ReactNode } from "react";

/**
 * Every part ends its scan at the character that could start it again, so the whole pattern is
 * linear in the length of the line: the text comes from guests and agents, and a note of 20,000 `[`
 * used to take seconds on the event loop. For the link that means the label holds no `[` and the
 * address holds one only as a closed pair (`?ids[]=1`) that does not open a new link.
 */
const INLINE_PATTERN =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^[\]\n]+\]\((?:[^)\s[]|\[[^\]\s()[]{0,64}\](?!\())+\))/g;

const SAFE_HREF = /^https?:\/\//i;

/** The host a link goes to, when its text does not already say it. */
function hiddenHost(label: string, href: string): string | null {
  try {
    const { host } = new URL(href);
    return label.toLowerCase().includes(host.toLowerCase()) ? null : host;
  } catch {
    return null;
  }
}

const LINK_PARTS = /^\[([^\]]+)\]\(([^)\s]+)\)$/;

export interface InlineOptions {
  /** Write a link's host after its text, for text a third party may have steered (Atlas's chat). */
  readonly linkHosts?: boolean;
}

/** Split one line into text / bold / italic / code / link nodes. */
export function renderInline(
  text: string,
  keyPrefix: string,
  { linkHosts = false }: InlineOptions = {},
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let index = 0;

  INLINE_PATTERN.lastIndex = 0;
  let match = INLINE_PATTERN.exec(text);

  while (match !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));

    const token = match[0];
    const key = `${keyPrefix}-${index}`;
    index += 1;

    if (token.startsWith("`")) {
      nodes.push(
        <code key={key} className="bg-surface text-teal rounded px-1 font-mono text-[0.85em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong key={key} className="text-text font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const parts = LINK_PARTS.exec(token);
      const label = parts?.[1] ?? token;
      const href = parts?.[2] ?? "";
      if (SAFE_HREF.test(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-teal underline underline-offset-2"
          >
            {label}
          </a>,
        );
        const host = linkHosts ? hiddenHost(label, href) : null;
        if (host !== null) {
          nodes.push(
            <span key={`${key}-host`} className="text-text-muted text-[0.85em]">
              {` (${host})`}
            </span>,
          );
        }
      } else {
        // Unsafe or relative scheme: keep the source text, never make it clickable.
        nodes.push(token);
      }
    }

    cursor = match.index + token.length;
    match = INLINE_PATTERN.exec(text);
  }

  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

type Block =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: "list"; readonly items: readonly string[] }
  | { readonly kind: "olist"; readonly items: readonly string[] }
  | { readonly kind: "code"; readonly lines: readonly string[] }
  | {
      readonly kind: "table";
      readonly head: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | { readonly kind: "rule" }
  | { readonly kind: "paragraph"; readonly lines: readonly string[] };

// `s`: the last group always matches to the end, so the `\s+` before it never has to backtrack.
const HEADING = /^(#{1,3})\s+(.*)$/s;
const BULLET = /^\s*[-*]\s+(.*)$/s;
const NUMBERED = /^\s*\d{1,3}[.)]\s+(.*)$/s;
const FENCE = /^\s*```/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR_CELL = /^:?-{3,}:?$/;
/** A table wider than this is not a table anyone wrote by hand: shown as text. */
const TABLE_MAX_COLUMNS = 20;

/** `| a | b |` → ["a", "b"] (outer pipes optional, cells trimmed). */
function tableCells(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  return body.split("|").map((cell) => cell.trim());
}

/** `|---|:--:|` under a table's head. Cell by cell: one pattern over the line was quadratic. */
const isTableSeparator = (line: string): boolean =>
  tableCells(line).every((cell) => TABLE_SEPARATOR_CELL.test(cell));

/** Group the source into heading / list / paragraph blocks. Exported for the unit tests. */
export function parseBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let olist: string[] = [];
  /** Lines of an open ``` fence, or null outside one. */
  let code: string[] | null = null;

  const flushParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", lines: paragraph });
      paragraph = [];
    }
  };
  const flushList = (): void => {
    if (list.length > 0) {
      blocks.push({ kind: "list", items: list });
      list = [];
    }
    if (olist.length > 0) {
      blocks.push({ kind: "olist", items: olist });
      olist = [];
    }
  };
  const flushAll = (): void => {
    flushParagraph();
    flushList();
  };

  const lines = source.replace(/\r\n/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trimEnd();

    // Inside a fence every line is literal text, blank lines included, until the closing ```.
    if (code !== null) {
      if (FENCE.test(line)) {
        blocks.push({ kind: "code", lines: code });
        code = null;
      } else {
        code.push(line);
      }
      continue;
    }

    if (line.trim().length === 0) {
      flushAll();
      continue;
    }

    if (FENCE.test(line)) {
      flushAll();
      code = [];
      continue;
    }

    // A pipe table needs its separator row right under the head; anything else is a paragraph.
    const next = lines[index + 1] ?? "";
    if (TABLE_ROW.test(line) && isTableSeparator(next)) {
      const head = tableCells(line);
      if (head.length <= TABLE_MAX_COLUMNS) {
        flushAll();
        const rows: string[][] = [];
        index += 2;
        while (index < lines.length && TABLE_ROW.test(lines[index] ?? "")) {
          const cells = tableCells(lines[index] ?? "").slice(0, head.length);
          while (cells.length < head.length) cells.push("");
          rows.push(cells);
          index += 1;
        }
        index -= 1;
        blocks.push({ kind: "table", head, rows });
        continue;
      }
    }

    if (RULE.test(line)) {
      flushAll();
      blocks.push({ kind: "rule" });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flushAll();
      const hashes = heading[1] ?? "#";
      blocks.push({
        kind: "heading",
        level: hashes.length as 1 | 2 | 3,
        text: heading[2] ?? "",
      });
      continue;
    }

    const bullet = BULLET.exec(line);
    if (bullet) {
      flushParagraph();
      if (olist.length > 0) flushList();
      list.push(bullet[1] ?? "");
      continue;
    }

    const numbered = NUMBERED.exec(line);
    if (numbered) {
      flushParagraph();
      if (list.length > 0) flushList();
      olist.push(numbered[1] ?? "");
      continue;
    }

    flushList();
    paragraph.push(line);
  }

  // An unclosed fence still shows what it holds, as text.
  if (code !== null) blocks.push({ kind: "code", lines: code });
  flushAll();
  return blocks;
}

const HEADING_CLASS: Record<1 | 2 | 3, string> = {
  1: "text-text text-sm font-semibold",
  2: "text-text text-xs font-semibold tracking-wide uppercase",
  3: "text-text-muted text-xs font-semibold",
};

export interface MarkdownProps extends InlineOptions {
  source: string;
  className?: string;
  /** Rendered when `source` is empty or whitespace only. */
  empty?: ReactNode;
}

/** Render `source` as React elements. Never emits raw HTML. */
export function Markdown({
  source,
  className,
  empty = null,
  linkHosts = false,
}: MarkdownProps): JSX.Element | null {
  const blocks = parseBlocks(source);
  const inline = (text: string, key: string): ReactNode[] => renderInline(text, key, { linkHosts });
  if (blocks.length === 0) return empty === null ? null : <>{empty}</>;

  return (
    <div
      data-testid="markdown"
      className={["text-text-muted space-y-2 text-sm leading-relaxed", className]
        .filter(Boolean)
        .join(" ")}
    >
      {blocks.map((block, blockIndex) => {
        const key = `b${blockIndex}`;

        if (block.kind === "heading") {
          const Tag = (["h3", "h4", "h5"] as const)[block.level - 1] ?? "h5";
          return (
            <Tag key={key} className={HEADING_CLASS[block.level]}>
              {inline(block.text, key)}
            </Tag>
          );
        }

        if (block.kind === "code") {
          // Verbatim text in a <code> node: React escapes it, so markup in a fence stays markup.
          return (
            <pre
              key={key}
              data-testid="markdown-code"
              className="border-border text-text overflow-x-auto rounded-[var(--radius-control)] border bg-black/40 p-3 font-mono text-[12px] leading-relaxed whitespace-pre"
            >
              <code>{block.lines.join("\n")}</code>
            </pre>
          );
        }

        if (block.kind === "rule") {
          return <hr key={key} className="border-border" />;
        }

        if (block.kind === "olist") {
          return (
            <ol key={key} className="border-border ml-2 list-decimal space-y-1 border-l pl-5">
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>{inline(item, `${key}-${itemIndex}`)}</li>
              ))}
            </ol>
          );
        }

        if (block.kind === "table") {
          return (
            <div key={key} className="overflow-x-auto" data-testid="markdown-table">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr>
                    {block.head.map((cell, cellIndex) => (
                      <th
                        key={`${key}-h${cellIndex}`}
                        className="border-border text-text border-b px-2 py-1.5 font-mono text-[10px] tracking-wide whitespace-nowrap uppercase"
                      >
                        {inline(cell, `${key}-h${cellIndex}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={`${key}-r${rowIndex}`} className="border-border/60 border-b">
                      {row.map((cell, cellIndex) => (
                        <td
                          key={`${key}-r${rowIndex}-${cellIndex}`}
                          className="px-2 py-1.5 align-top"
                        >
                          {inline(cell, `${key}-r${rowIndex}-${cellIndex}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.kind === "list") {
          return (
            <ul key={key} className="border-border ml-2 list-disc space-y-1 border-l pl-5">
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>{inline(item, `${key}-${itemIndex}`)}</li>
              ))}
            </ul>
          );
        }

        return (
          <p key={key}>
            {block.lines.map((line, lineIndex) => (
              <span key={`${key}-${lineIndex}`}>
                {lineIndex > 0 ? <br /> : null}
                {inline(line, `${key}-${lineIndex}`)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
