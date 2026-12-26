/**
 * Third-party mail text inside a Markdown fence it cannot close ("Criar tarefa a partir
 * deste email" and the Agent API mail routes, ADR-0026 D4).
 *
 * An email is written by whoever sent it. Wherever its text reaches something that reads Markdown
 * or instructions (a task description an agent may read later, Atlas's model), it goes inside a
 * fenced block with an info string that says "untrusted", and the text itself is made unable to end
 * that block early.
 */

/** The info string of the fence: "email, not trusted". Also what Atlas's skill looks for. */
export const UNTRUSTED_FENCE_INFO = "email-nao-confiavel";
const FENCE = "```";

/**
 * Body text for the fenced block: CRLF normalised, other control characters dropped, and every run
 * of three or more backticks (or tildes, the other fence character) broken with zero-width spaces,
 * so nothing in the email can close the block early.
 */
export function fenceSafe(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
    .replace(/([`~])(?=\1\1)/g, "$1​");
}

/** The whole block: opening fence with the info string, the made-safe text, closing fence. */
export function fenceUntrusted(text: string): string {
  return [`${FENCE}${UNTRUSTED_FENCE_INFO}`, fenceSafe(text), FENCE].join("\n");
}
