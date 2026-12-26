"use client";

/**
 * ADR-0021 D4, D5 — the Sentinela page: who may do what, what it costs, what is alive,
 * and the button that stops everything.
 *
 * Order is by urgency: the kill switch and the heartbeats first (is the machinery alive, can I stop
 * it), then the two meters (API money, subscription windows), then the mandates (the levers), the
 * events and the sessions. Every number is read on the server (`data.ts`); every lever is a Server
 * Action behind `getAdminUser()`. After a lever the page refreshes its server data.
 *
 * `actions` is injectable for the `/dev/components` gallery and the tests; the page passes nothing.
 */
import { tr } from "@/i18n/sentinel";
import { useMemo } from "react";
import { useRouter } from "next/navigation";

import { closeMailWindow, type MailSentinela } from "@/actions/mail-access";
import { PageContainer, PageHeader } from "@/components/ui";
import { SENTINELA_ACTIONS, type SentinelaActions } from "./actions";
import { EventsPanel } from "./EventsPanel";
import { PANEL, PANEL_TITLE } from "./format";
import { HealthPanel } from "./HealthPanel";
import { KillSwitch } from "./KillSwitch";
import { MailAccessPanel } from "./MailAccessPanel";
import { MandatesPanel } from "./MandatesPanel";
import { SessionsPanel } from "./SessionsPanel";
import { SpendPanel } from "./SpendPanel";
import { SubscriptionMeter } from "./SubscriptionMeter";
import type { SentinelaPageData, VoiceView } from "./types";
import { VoicePanel } from "./VoicePanel";
import { isWatched } from "@/lib/sentinel/overview";

export interface SentinelaViewProps {
  data: SentinelaPageData;
  actions?: SentinelaActions;
  /**
   * Atlas's mail windows and calls (`getMailSentinela`); null = the read failed;
   * absent = the panel is not shown (the gallery, older tests).
   */
  mail?: MailSentinela | null;
  closeMail?: typeof closeMailWindow;
  /**
   * The calls with Atlas against their caps (`loadVoiceSentinela`); null = the read
   * failed; absent = the panel is not shown (the gallery, older tests).
   */
  voice?: VoiceView | null;
}

export function SentinelaView({
  data,
  actions = SENTINELA_ACTIONS,
  mail,
  closeMail = closeMailWindow,
  voice,
}: SentinelaViewProps) {
  const router = useRouter();
  const now = useMemo(() => new Date(data.now), [data.now]);
  const refresh = (): void => router.refresh();

  const activeCount = data.mandates.filter((m) => m.status === "active").length;
  const pausedMacCount = data.mandates.filter(
    (m) => m.role === "mac_sessions" && m.status === "paused",
  ).length;

  const agentBudgets = useMemo(() => {
    const budgets = new Map<string, number>();
    for (const m of data.mandates) {
      if (m.meter !== "api" || m.eurPerMonth === null) continue;
      if (m.status !== "active" && m.status !== "paused") continue;
      budgets.set(m.agentId, (budgets.get(m.agentId) ?? 0) + m.eurPerMonth);
    }
    return budgets;
  }, [data.mandates]);

  const heartbeats = data.overview?.heartbeats ?? null;
  // The sentinel is optional. When the read failed nothing is known, so the page keeps its usual words.
  const watched = heartbeats === null || isWatched(heartbeats);

  return (
    <PageContainer>
      <PageHeader
        title={tr("Sentinel")}
        description={tr(
          "Who can do what, what it costs and what is running. The sentinel pauses and revokes; only you grant access.",
        )}
        actions={
          <KillSwitch
            activeCount={activeCount}
            pausedMacCount={pausedMacCount}
            globalKeys={data.globalKeys}
            actions={actions}
            killCommand={data.killCommand ?? null}
            gatewayConfigured={data.gatewayConfigured}
            watched={watched}
            onDone={refresh}
          />
        }
      />

      {data.errors.length === 0 ? null : (
        <div
          role="alert"
          className="border-terracotta/50 bg-terracotta/10 rounded-control border p-3"
          data-testid="sentinela-errors"
        >
          {data.errors.map((message) => (
            <p key={message} className="text-terracotta text-xs">
              {message}
            </p>
          ))}
        </div>
      )}

      <HealthPanel heartbeats={heartbeats} gatewayConfigured={data.gatewayConfigured} now={now} />

      <div className="grid gap-6 wide:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {data.overview === null ? (
          <section className={PANEL}>
            <h2 className={PANEL_TITLE}>{tr("Spent")}</h2>
            <p className="text-text-muted mt-3 text-sm">{tr("No spend data (the read failed).")}</p>
          </section>
        ) : (
          <SpendPanel
            overview={data.overview}
            agentBudgets={agentBudgets}
            metered={watched || data.gatewayConfigured}
          />
        )}
        <SubscriptionMeter
          sample={data.overview?.subscription ?? null}
          limits={data.overview?.subscriptionLimits ?? { fiveHourPct: 70, sevenDayPct: 80 }}
          now={now}
        />
      </div>

      {voice === undefined ? null : <VoicePanel data={voice} />}

      <MandatesPanel
        mandates={data.mandates}
        templates={data.templates}
        agents={data.agents}
        projects={data.projects}
        pricedModels={data.pricedModels}
        gatewayConfigured={data.gatewayConfigured}
        now={now}
        actions={actions}
        onChanged={refresh}
        failed={data.failed?.mandates ?? false}
        agentsFailed={data.failed?.agents ?? false}
      />

      <EventsPanel
        open={data.openEvents}
        resolved={data.resolvedEvents}
        mandates={data.mandates}
        now={now}
        resolveEvent={actions.resolveEvent}
        watched={watched}
        onChanged={refresh}
        failed={data.failed?.events ?? false}
      />

      {mail === undefined ? null : (
        <MailAccessPanel data={mail} now={now} close={closeMail} onChanged={refresh} />
      )}

      <SessionsPanel sessions={data.sessions} now={now} />
    </PageContainer>
  );
}
