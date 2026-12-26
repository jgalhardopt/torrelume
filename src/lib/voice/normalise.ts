/** Accents off, lower case, every run of characters that are not letters or digits to one space. */
export function normaliseTurn(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
