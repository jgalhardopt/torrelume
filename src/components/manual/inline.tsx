/**
 * The manual's inline text: **bold**, `code` and [links](#section), with no HTML and no real
 * Markdown. Apart from `ManualBlocks.tsx` so `ManualMap.tsx` can use it without an import cycle.
 */
import Link from "next/link";
import type { ReactNode } from "react";

/** What a `backticked` span holds: a key to press, a piece of code, or a label of the app. */
export type TickKind = "key" | "code" | "ui";

const KEY =
  /^(⌘K|⌘V|Ctrl\+K|Ctrl\+Enter|⌘Enter|Esc|Enter|Tab|Shift\+Tab|Delete|Backspace|↑ ↓|[a-z0-9?])$/;
/** Characters only code has: paths, params, identifiers, placeholders in braces, quotes. */
const CODE_CHARS = /[/_={}#@$\\[\]"'|]/;
const CODE_START =
  /^(-|~|!|https?:|(GET|POST|PATCH|DELETE|sudo|ssh|torrelume|claude|npm)\s|\d{3}(\s|$))/;
/** A lower-case ASCII identifier, a host or a scope (`critical`, `agent:read`, `gsk_…`). */
const IDENTIFIER = /^[a-z0-9][a-z0-9:.+-]*…?$/;
/** An env name (`TORRELUME_KEY`) or an HTTP header (`X-Agent-Name`, `Referer`). */
const ENV_OR_HEADER =
  /^([A-Z][A-Z0-9]*_[A-Z0-9_]+|[A-Z][a-z]*(-[A-Z][a-z]+)+|Referer|Authorization)$/;
/** A time, a range of times or a ratio (`23:00–08:00`, `2/3`): figures. */
const FIGURES = /^[\d:.,–\-/ ]+$/;

/**
 * Mono only for keys, code and figures. The manual quotes both
 * in backticks: `Novo projeto` (a label of the app) and `?tag=` (code). A label is drawn in the
 * sans face with the same quiet background; a key or a piece of code keeps the mono face.
 */
export function tickKind(text: string): TickKind {
  if (KEY.test(text)) return "key";
  if (
    CODE_CHARS.test(text) ||
    CODE_START.test(text) ||
    IDENTIFIER.test(text) ||
    ENV_OR_HEADER.test(text) ||
    FIGURES.test(text)
  ) {
    return "code";
  }
  return "ui";
}

/**
 * `#section` is a section of the manual, wherever the text is shown (the help dialog opens over any
 * page); anything else is a page of the app.
 */
const linkHref = (target: string): string => (target.startsWith("#") ? `/manual${target}` : target);

/** Splits text with **bold**, `code` and [links](/page) into React nodes. */
export function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([#/][^)\s]*\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith("**")) {
      parts.push(<strong key={`${keyPrefix}-b${index}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("[")) {
      const split = token.lastIndexOf("](");
      parts.push(
        <Link
          key={`${keyPrefix}-a${index}`}
          href={linkHref(token.slice(split + 2, -1))}
          prefetch={false}
          className="manual__link"
        >
          {token.slice(1, split)}
        </Link>,
      );
    } else {
      const inner = token.slice(1, -1);
      parts.push(
        tickKind(inner) === "ui" ? (
          <span key={`${keyPrefix}-c${index}`} className="manual__ui">
            {inner}
          </span>
        ) : (
          <code key={`${keyPrefix}-c${index}`} className="manual__code">
            {inner}
          </code>
        ),
      );
    }
    last = match.index + token.length;
    index += 1;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function Inline({ text, prefix }: { text: string; prefix: string }): ReactNode {
  return <>{renderInline(text, prefix)}</>;
}
