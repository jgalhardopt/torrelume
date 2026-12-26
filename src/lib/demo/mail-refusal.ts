import { MailError } from "../mail/errors";
import { demoRefusalMessage } from "./refusal";
import { markRefused } from "./refused-cookie";

/** Nothing is ever sent from the demo: what the mail code throws instead of opening a connection. */
export async function mailRefusal(): Promise<MailError> {
  await markRefused();
  return new MailError("invalid", demoRefusalMessage());
}
