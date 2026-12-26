/**
 * The one place JavaScript gets a brand colour from.
 *
 * CSS reads the tokens in `src/app/globals.css` (`--color-*`, `--gradient-heat`). A few surfaces
 * cannot: React Flow's edge and connection-line styles, the minimap's `nodeColor` / `maskColor`
 * (they become SVG presentation attributes, where `var()` does not resolve), the canvas
 * blend maths, the viewport's `themeColor` meta tag and the image optimiser's backdrop. They
 * import from here instead of writing a hex of their own.
 *
 * Every value below is a copy of a CSS token, and `tokens.test.ts` parses `globals.css` and fails
 * the build when one drifts. To change a colour, change the token in `globals.css` first, then
 * here; the test tells you if you missed one.
 */

/** The brand colours, lower-case hex, exactly as the `--color-*` tokens in `globals.css`. */
export const COLOR = {
  bg: "#000000",
  bgElev: "#0a0a0a",
  text: "#e6f7f5",
  textMuted: "#8fa3a0",
  teal: "#07e7cc",
  tealDim: "#059e8c",
  terracotta: "#e2725b",
  orange: "#ff8c42",
  ember: "#b54a32",
  danger: "#ff4d4d",
} as const;

export type ColorToken = keyof typeof COLOR;

/** The CSS custom property each `COLOR` entry copies. */
export const COLOR_CSS_VAR: Readonly<Record<ColorToken, string>> = {
  bg: "--color-bg",
  bgElev: "--color-bg-elev",
  text: "--color-text",
  textMuted: "--color-text-muted",
  teal: "--color-teal",
  tealDim: "--color-teal-dim",
  terracotta: "--color-terracotta",
  orange: "--color-orange",
  ember: "--color-ember",
  danger: "--color-danger",
};

/**
 * The colour under `--color-border` / `--color-surface` (white, drawn at 10 % and 4 %): the
 * canvas uses it for the faint `relates_to` line, at its own opacity.
 */
export const BORDER_BASE = "#ffffff";

/** `--gradient-heat`: urgency, from orange through terracotta to ember. */
export const HEAT_GRADIENT = `linear-gradient(135deg, ${COLOR.orange} 0%, ${COLOR.terracotta} 55%, ${COLOR.ember} 100%)`;

/** `[r, g, b]` of a `#rrggbb` token. */
export function rgbChannels(hex: string): readonly [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (match === null) throw new Error(`theme tokens: not a #rrggbb colour: ${hex}`);
  return [
    Number.parseInt(match[1] as string, 16),
    Number.parseInt(match[2] as string, 16),
    Number.parseInt(match[3] as string, 16),
  ];
}

/** A token at an opacity, as the CSS colour `rgb(r g b / a)`. */
export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = rgbChannels(hex);
  return `rgb(${r} ${g} ${b} / ${alpha})`;
}
