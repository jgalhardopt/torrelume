/** The words of a markdown text on one line, without its marks: for an excerpt or a result list. */
export function markdownToText(source: string): string {
  return source
    .replace(/^\s*(```|~~~).*$/gm, "")
    .replace(/^[ \t|:-]*-[ \t|:-]*$/gm, "") // table and horizontal rules
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\w*])[*_](?=\S)([^*_\n]+?)(?<=\S)[*_](?![\w*])/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^\s*\|(.*)\|\s*$/gm, "$1")
    .replace(/\s\|\s/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}
