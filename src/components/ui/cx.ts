/**
 * Joins class names, dropping the falsy ones — the `[...].filter(Boolean).join(" ")` every
 * component in `src/components` already writes inline, under one name. It does not merge
 * conflicting Tailwind utilities: pass a class the component does not already set.
 */
export function cx(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
