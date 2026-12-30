/**
 * The demo's data: an invented studio run by one person, with four colleagues and a small fleet of agents. No name,
 * company, address or number belongs to anybody. Every date is relative to `anchor`.
 */
import { locale, timeZone, type Locale } from "@/i18n/config";
import type { Baseline } from "../store/sandbox";
import type { Json, Row } from "../store/types";
import { seedContext } from "./context";
import {
  apiKeyRows,
  callRows,
  heartbeatRows,
  mailAgentAccountRows,
  mailGrantRows,
  mailUseRows,
  mandateOf,
  mandateRows,
  pricedModelRows,
  profileRows,
  sentinelEventRows,
  sessionRows,
  settingRows,
  templateRows,
  usageRows,
} from "./fleet";
import { mailAccountRows, mailMessageTagRows, mailRuleRows, mailTagRows } from "./mailboxes";
import {
  calendarContactRows,
  calendarRows,
  contactEmailRows,
  contactRows,
  interactionContactRows,
  interactionRows,
  organizationDomainRows,
  organizationRows,
  projectContactRows,
  transcriptRows,
} from "./people";
import {
  agentRows,
  boardProjectRows,
  boardRows,
  edgeRows,
  phaseHistoryRows,
  projectRows,
  projectTagRows,
  regionRows,
  tagRows,
} from "./studio";
import {
  grantRows,
  memberProfileRows,
  moneyLineRows,
  moneyRows,
  teamMemberRows,
  teamNoteRows,
  teamRows,
  teamTaskEventRows,
  teamTaskRows,
} from "./team";
import {
  approvalRows,
  decisionRows,
  linkRows,
  noteRows,
  reportRows,
  taskEventRows,
  taskRows,
} from "./work";

/** Shared by every visitor, so nothing may ever change it, nested values included. */
function freeze(value: Json | readonly Row[] | Row): void {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const inner of Object.values(value)) freeze(inner as Json);
}

export function createBaseline(anchor: number, language: Locale = locale()): Baseline {
  const context = seedContext(anchor, language);
  // In foreign-key order, so the rows can also be loaded into a real database.
  const tables: Record<string, readonly Row[]> = {
    profiles: [...profileRows(context), ...memberProfileRows(context)],
    teams: teamRows(context),
    team_members: teamMemberRows(context),
    agents: agentRows(context),
    projects: projectRows(context),
    access_grants: grantRows(context),
    project_money: moneyRows(context),
    project_money_lines: moneyLineRows(context),
    project_phase_history: phaseHistoryRows(context),
    tags: tagRows(context),
    project_tags: projectTagRows(context),
    boards: boardRows(context),
    board_projects: boardProjectRows(context),
    regions: regionRows(context),
    project_edges: edgeRows(context),
    tasks: [...taskRows(context), ...teamTaskRows(context)],
    task_events: [...taskEventRows(context), ...teamTaskEventRows(context)],
    approvals: approvalRows(context),
    atlas_decisions: decisionRows(context),
    project_notes: [...noteRows(context), ...teamNoteRows(context)],
    project_links: linkRows(context),
    mandate_templates: templateRows(context),
    mandates: mandateRows(context),
    api_keys: apiKeyRows(context),
    reports: reportRows(context, mandateOf),
    gateway_priced_models: pricedModelRows(context),
    usage_ledger: usageRows(context),
    sentinel_events: sentinelEventRows(context),
    service_heartbeats: heartbeatRows(context),
    agent_sessions: sessionRows(context),
    atlas_calls: callRows(context),
    mail_accounts: mailAccountRows(context),
    mail_agent_accounts: mailAgentAccountRows(context),
    mail_grants: mailGrantRows(context),
    mail_grant_uses: mailUseRows(context),
    mail_tags: mailTagRows(context),
    mail_message_tags: mailMessageTagRows(context),
    mail_rules: mailRuleRows(context),
    organizations: organizationRows(context),
    organization_domains: organizationDomainRows(context),
    contacts: contactRows(context),
    contact_emails: contactEmailRows(context),
    project_contacts: projectContactRows(context),
    calendar_events: calendarRows(context, timeZone()),
    calendar_event_contacts: calendarContactRows(context),
    interactions: interactionRows(context),
    interaction_contacts: interactionContactRows(),
    interaction_transcripts: transcriptRows(context),
    app_settings: settingRows(context),
  };
  for (const rows of Object.values(tables)) freeze(rows);
  return { anchor, tables };
}
