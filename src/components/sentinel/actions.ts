/**
 * The Server Actions the Sentinela page calls, as one injectable bundle: the page passes
 * nothing (the real actions), the `/dev/components` gallery and the tests pass stubs. Every one of
 * them checks `getAdminUser()` on the server; nothing here is a permission.
 */
import {
  createMandateFromTemplate,
  extendMandate,
  mintKey,
  pauseMandate,
  resolveSentinelEvent,
  resumeMacSessions,
  resumeMandate,
  revokeMandate,
  setMandateBudget,
} from "@/actions/mandates";
import { killSwitch, resumeGlobalKeys } from "@/actions/sentinel";

export interface SentinelaActions {
  readonly createMandate: typeof createMandateFromTemplate;
  readonly mintKey: typeof mintKey;
  readonly pause: typeof pauseMandate;
  readonly resume: typeof resumeMandate;
  readonly resumeMac: typeof resumeMacSessions;
  /** "Reativar chaves globais". */
  readonly resumeGlobalKeys: typeof resumeGlobalKeys;
  readonly revoke: typeof revokeMandate;
  readonly extend: typeof extendMandate;
  /** "Editar orçamento" on an api mandate. */
  readonly setBudget: typeof setMandateBudget;
  readonly resolveEvent: typeof resolveSentinelEvent;
  readonly killSwitch: typeof killSwitch;
}

export const SENTINELA_ACTIONS: SentinelaActions = {
  createMandate: createMandateFromTemplate,
  mintKey,
  pause: pauseMandate,
  resume: resumeMandate,
  resumeMac: resumeMacSessions,
  resumeGlobalKeys,
  revoke: revokeMandate,
  extend: extendMandate,
  setBudget: setMandateBudget,
  resolveEvent: resolveSentinelEvent,
  killSwitch,
};
