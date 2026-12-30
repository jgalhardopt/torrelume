/**
 * What Atlas may not write once it has been told amounts (ADR-0032 D5a). Used by the Agent API
 * (`runAgentRoute`) and by ingest, so it depends on neither.
 */
import type { VerifiedApiKey } from "@/lib/auth/api-keys";
import { ApiError } from "@/lib/auth/errors";

import { namesShownAmount } from "./amounts";

/**
 * Could this key have been given an amount? Not "does it hold `money:read` now": the owner may have
 * switched that off a minute ago, and Atlas still remembers. The scope is only ever on the key of an
 * agent (a trigger on `api_keys`), so a key without one was never told anything.
 */
export const mayKnowAmounts = (key: VerifiedApiKey): boolean => key.agentId !== null;

export interface ShownAmounts {
  /** The amounts this key's agent was given in the last day, through whichever key. */
  recent(keyId: string): Promise<readonly number[]>;
}

/** What a write is told when it repeats an amount. */
export const amountRefused = (): ApiError =>
  ApiError.forbidden(
    'This text contains an amount from Money, and people without that right may read it. Leave the figure out, or file a project note under Money ({ "money": true })',
    { reason: "amount_outside_money" },
  );

/**
 * Throws when the raw JSON body of a write names an amount this key was given. A failed lookup throws too: the write does not go through
 * unchecked.
 */
export async function refuseShownAmounts(
  money: ShownAmounts | undefined,
  key: VerifiedApiKey,
  raw: string,
): Promise<void> {
  if (money === undefined || raw === "" || !mayKnowAmounts(key)) return;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return; // the route itself answers 400 to that
  }
  if (namesShownAmount(body, await money.recent(key.id))) throw amountRefused();
}
