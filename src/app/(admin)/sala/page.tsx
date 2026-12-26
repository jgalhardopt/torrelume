import { tr } from "@/i18n/pages";
import type { Metadata } from "next";

import {
  ActivityBlock,
  MineBlock,
  ProjectsBlock,
  SalaLive,
  TodayBlock,
  WaitingBlock,
} from "@/components/sala";
import { FirstSteps } from "@/components/shell/FirstSteps";
import { PageContainer, PageHeader } from "@/components/ui";
import { salaSummary, tallyWaiting } from "@/lib/sala/model";
import { loadFirstSteps } from "@/lib/sala/first-steps";
import { loadSala } from "@/lib/sala/queries";
import { loadToday } from "@/lib/sala/today";

export const metadata: Metadata = {
  title: tr("Control room"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns, so this page is never static.
export const dynamic = "force-dynamic";

/**
 * The Sala de controlo, the start page after sign-in (ADR-0020 decision 8).
 * `(admin)/layout.tsx` has already gated the route. The blocks that read data torrelume already has:
 * Esperam por mim, Para mim, Projetos, Atividade; "Hoje" (agenda + unread mail) above them. Conversa and Equipas need tables
 * that do not exist yet and are not drawn at all (nothing empty is rendered).
 *
 * From 60rem two columns (what waits on the owner and their tasks on the left; projects and activity on
 * the right); below, one column in that order. (ADR-0022 A1) from 100rem (a 27" screen)
 * the page widens to 100rem and the left column splits in two: Esperam por mim · Para mim ·
 * Projetos and Atividade. Each block loads, fails and empties on its own.
 */
export default async function SalaPage() {
  const now = new Date();
  // "Hoje" reads the agenda alongside the other blocks, never after them.
  const [data, today, firstSteps] = await Promise.all([
    loadSala(now),
    loadToday(now),
    loadFirstSteps(),
  ]);
  const iso = now.toISOString();

  const summary = salaSummary(
    now,
    data.waiting.ok ? tallyWaiting(data.waiting.data) : null,
    data.mine.ok ? data.mine.data.length : null,
  );

  return (
    <PageContainer width="wide">
      <PageHeader title={tr("Control room")} description={summary} />
      <SalaLive />
      {firstSteps === null ? null : <FirstSteps done={firstSteps} home={false} />}
      {/* The day first: agenda and unread mail, full width above the columns. */}
      <TodayBlock result={today} now={iso} />
      <div
        data-testid="sala-grid"
        className="wide:grid-cols-2 xwide:grid-cols-3 grid items-start gap-6"
      >
        {/* `xwide:contents` — from 100rem its two blocks are columns of their own. */}
        <div className="xwide:contents flex min-w-0 flex-col gap-6">
          <WaitingBlock result={data.waiting} now={iso} />
          <MineBlock result={data.mine} now={iso} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <ProjectsBlock result={data.projects} now={iso} />
          <ActivityBlock result={data.activity} now={iso} />
        </div>
      </div>
    </PageContainer>
  );
}
