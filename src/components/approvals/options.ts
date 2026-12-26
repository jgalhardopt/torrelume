/**
 * How the options of an approval request are offered.
 *
 * An agent asks with `options` (`approvals.options`, free strings). The usual pair is
 * `["approve", "reject"]`: the card then shows its own Approve and Reject buttons. Any other list is
 * a choice the agent needs made ("calm", "lively", "deep"), so each option becomes a button that
 * answers with that option, and a bare "approved" would tell the agent nothing.
 */
import { tr } from "@/i18n/work";

type Verdict = "approved" | "rejected" | "answered";

/** Option words that mean one of the three decisions, in the two languages agents write. */
const VERDICT: Readonly<Record<string, Verdict>> = {
  approve: "approved",
  approved: "approved",
  aprovar: "approved",
  yes: "approved",
  sim: "approved",
  reject: "rejected",
  rejected: "rejected",
  rejeitar: "rejected",
  no: "rejected",
  não: "rejected",
  answer: "answered",
  answered: "answered",
  responder: "answered",
};

const verdictOf = (option: string): Verdict | undefined => VERDICT[option.toLowerCase()];

/** One button of a request with options of its own. */
export interface ApprovalChoice {
  /** The option as the agent wrote it: the key of the button and, when answered, the answer. */
  readonly option: string;
  readonly label: string;
  readonly decision: "approved" | "answered";
}

/**
 * The buttons of a request whose options are its own, or `null` when Approve, Reject and Reply
 * already say all of them. A word for "reject" in such a list is left to the Reject button, and one
 * for "reply" to the text field, which are always there.
 */
export function approvalChoices(options: readonly string[]): readonly ApprovalChoice[] | null {
  const own = [...new Set(options.map((option) => option.trim()))].filter(
    (option) => option.length > 0,
  );
  if (own.every((option) => verdictOf(option) !== undefined)) return null;
  return own.flatMap((option): ApprovalChoice[] => {
    const verdict = verdictOf(option);
    if (verdict === undefined) return [{ option, label: option, decision: "answered" }];
    return verdict === "approved" ? [{ option, label: tr("Approve"), decision: "approved" }] : [];
  });
}

/** True when "approved" with no text says which option was chosen. */
export function bareApprovalIsClear(options: readonly string[]): boolean {
  const choices = approvalChoices(options);
  return choices === null || choices.some((choice) => choice.decision === "approved");
}

/** What the agent reads: the option, and under it whatever the owner added. */
export function choiceAnswer(option: string, note: string): string {
  const extra = note.trim();
  return extra === "" ? option : `${option}\n\n${extra}`;
}
