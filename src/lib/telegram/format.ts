/**
 * The pt-PT text of the direct Telegram fallback.
 *
 * docs/02 §3 fixes the body as `[CRÍTICO] <summary>\n→ <action>\n<url>`. This
 * keeps those lines and adds one `<i>project · title</i>` context line before
 * the link, because the fallback fires exactly when Atlas is down and the owner has
 * no other context. HTML parse mode, so every interpolated value is escaped.
 */
import { tr } from "@/i18n/atlas";
import type { AtlasVerdict, TaskPriority } from "@/lib/contracts/common";

import { escapeHtml } from "./client";

export interface AlertTask {
  title: string;
  project: string | null;
  priority: TaskPriority;
  is_ai_blocker: boolean;
  url: string;
}

export interface AlertDecision {
  verdict: AtlasVerdict;
  summary: string;
  action: string | null;
}

/** `critical` shouts, anything else that reaches Telegram is a HITL nudge. */
function label(decision: AlertDecision, task: AlertTask): string {
  if (decision.verdict === "critical") return tr("[CRITICAL]");
  return task.is_ai_blocker ? tr("[AGENT BLOCKED]") : tr("[ATTENTION]");
}

export function formatAlert(task: AlertTask, decision: AlertDecision): string {
  const context = [task.project, task.title].filter((part): part is string => Boolean(part));

  const lines = [`<b>${escapeHtml(label(decision, task))}</b> ${escapeHtml(decision.summary)}`];
  if (decision.action) lines.push(`→ ${escapeHtml(decision.action)}`);
  if (context.length > 0) lines.push(`<i>${escapeHtml(context.join(" · "))}</i>`);
  lines.push(escapeHtml(task.url));

  return lines.join("\n");
}
