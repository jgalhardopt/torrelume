import { tr } from "@/i18n/pages";
import type { Metadata } from "next";

import Link from "next/link";

import { BUTTON, ErrorState, PageContainer, PageHeader } from "@/components/ui";
import { AgentsPanel } from "@/components/settings/AgentsPanel";
import { ApiKeysPanel } from "@/components/settings/ApiKeysPanel";
import { DecisionLogPanel } from "@/components/settings/DecisionLogPanel";
import { MailDigestPanel } from "@/components/settings/MailDigestPanel";
import { ModelsPanel } from "@/components/settings/ModelsPanel";
import { QuietHoursPanel } from "@/components/settings/QuietHoursPanel";
import { TagManager } from "@/components/tags";
import { BoardManager } from "@/components/boards";

import { attempt } from "./attempt";
import {
  loadAgents,
  loadApiKeys,
  loadBoards,
  loadDecisionLog,
  loadLlmSettings,
  loadMailDigest,
  loadTags,
} from "./data";

/** A section whose read failed: its own error and retry, the other sections stay. */
function SectionError({ title }: { readonly title: string }) {
  return (
    <section className="panel rounded-panel p-4 sm:p-6" data-testid="settings-section-error">
      <h2 className="text-text text-base font-semibold">{title}</h2>
      <ErrorState
        title={tr("Could not read this section.")}
        description={tr("Reload the page. If it continues, check the Supabase status in Sentinel.")}
        action={
          <Link href="/settings" className={BUTTON}>
            {tr("Try again")}
          </Link>
        }
      />
    </section>
  );
}

export const metadata: Metadata = {
  title: tr("Settings"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns (api_keys, atlas_decisions), so this page is never static.
export const dynamic = "force-dynamic";

/**
 * `(admin)/layout.tsx` already gated this route (env check, `getAdminUser()`), so this
 * page can go straight to reading. Panels: agents, API keys, the triage model
 * chain (`app_settings`, ADR-0010), Atlas quiet hours (read-only — still env-only), tags, boards
 * and the decision log.
 */
export default async function SettingsPage() {
  const [agents, apiKeys, decisionLog, tagData, boardData, llm, mailDigest] = await Promise.all([
    attempt("agents", loadAgents),
    attempt("api_keys", loadApiKeys),
    attempt("atlas_decisions", loadDecisionLog),
    attempt("tags", loadTags),
    attempt("boards", loadBoards),
    attempt("llm_settings", loadLlmSettings),
    attempt("mail_digest", loadMailDigest),
  ]);

  return (
    <PageContainer>
      <PageHeader
        title={tr("Settings")}
        description={tr(
          "Agents, keys, Atlas models, mail digest, tags, boards and the decision log.",
        )}
      />

      <section className="panel rounded-panel flex flex-wrap items-center gap-3 p-4 sm:p-6">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-text text-base font-semibold">{tr("People")}</h2>
          <p className="text-text-muted mt-1 text-sm">
            {tr(
              "Let other people in, and choose the projects and the parts each of them may open.",
            )}
          </p>
        </div>
        <Link href="/settings/people" className={BUTTON} data-testid="settings-people">
          {tr("Open People")}
        </Link>
      </section>
      {agents.ok ? <AgentsPanel agents={agents.value} /> : <SectionError title={tr("Agents")} />}
      {apiKeys.ok ? (
        <ApiKeysPanel apiKeys={apiKeys.value} />
      ) : (
        <SectionError title={tr("API keys")} />
      )}
      {llm.ok ? (
        <ModelsPanel
          settings={llm.value.settings}
          providersConfigured={llm.value.providersConfigured}
          lastDecision={llm.value.lastDecision}
        />
      ) : (
        <SectionError title={tr("Atlas triage models")} />
      )}
      <QuietHoursPanel />
      {mailDigest.ok ? (
        <MailDigestPanel
          settings={mailDigest.value.settings}
          accounts={mailDigest.value.accounts}
          runs={mailDigest.value.runs}
        />
      ) : (
        <SectionError title={tr("Mail · Scheduled digest")} />
      )}
      {tagData.ok ? (
        <TagManager tags={tagData.value.tags} projectTags={tagData.value.projectTags} />
      ) : (
        <SectionError title={tr("Tags")} />
      )}
      {boardData.ok ? (
        <BoardManager
          boards={boardData.value.boards}
          boardProjects={boardData.value.boardProjects}
        />
      ) : (
        <SectionError title={tr("Boards")} />
      )}
      {decisionLog.ok ? (
        <DecisionLogPanel
          decisions={decisionLog.value.decisions}
          rollup={decisionLog.value.rollup}
        />
      ) : (
        <SectionError title={tr("Decision log")} />
      )}
    </PageContainer>
  );
}
