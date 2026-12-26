/**
 * Third-party text as one printable line, for a place that is read as ours: an alert, a prompt
 * field. Control characters and line breaks become a space, so the text cannot start a line of its
 * own; zero-width and bidirectional controls go, so it reads the way it is stored.
 */
const LINE_BREAKING = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export function oneLine(text: string, max: number): string {
  const flat = text.replace(INVISIBLE, "").replace(LINE_BREAKING, " ").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
