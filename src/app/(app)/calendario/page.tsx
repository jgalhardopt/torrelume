import { tr } from "@/i18n/calendar";
import { timeZone } from "@/i18n/config";
import type { Metadata } from "next";

import { listCalendarEvents } from "@/actions/calendar";
import { CalendarView, type ProjectOption, type TaskRef } from "@/components/calendar";
import { PageContainer } from "@/components/ui";
import { calendarMailConfig } from "@/lib/calendar/env";
import { reminderWarning } from "@/lib/calendar/remind";
import { localDate } from "@/lib/calendar/time";
import {
  monthOf,
  parseDate,
  parseMonth,
  parseVista,
  viewRange,
  weekStart,
} from "@/lib/calendar/view";
import { uuidSchema } from "@/lib/contracts/common";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";

export const metadata: Metadata = {
  title: tr("Calendar"),
  robots: { index: false, follow: false },
};

// Cookies decide what RLS returns, so this page is never static.
export const dynamic = "force-dynamic";

/**
 * ADR-0023: the owner's agenda. `(admin)/layout.tsx` already gated the route; the
 * reads go through the admin-gated action (events) and the cookie client (project names, task
 * titles). One read, the span of the view shown (`viewRange`), cancelled included (the
 * view's "Cancelados" chip filters): `?vista=semana` (default; `?semana=`, any date in it), `mes`
 * (`?mes=YYYY-MM`, the grid's whole weeks) or `7d` / `30d` / `90d` from today. An unknown view
 * is the week; an unknown `?semana=` / `?mes=` is today's.
 *
 * `?task=<id>` is "Marcar na agenda" from a task: the form opens prefilled with its title and its
 * project and task links.
 */
export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{
    vista?: string | string[];
    semana?: string | string[];
    mes?: string | string[];
    task?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const vista = parseVista(params.vista);
  const semana = parseDate(params.semana);
  const mes = parseMonth(params.mes);
  const taskParam = typeof params.task === "string" ? uuidSchema.safeParse(params.task) : null;
  const prefillId = taskParam?.success ? taskParam.data : null;

  const today = localDate(new Date(), timeZone());
  const start = weekStart(semana ?? today);
  const month = mes ?? monthOf(today);
  const range = viewRange(vista, { today, semana, mes });

  const supabase = await createClient();
  const [read, projectsRead] = await Promise.all([
    listCalendarEvents({ ...range, includeCancelled: true }),
    supabase.from("projects").select("id, name").neq("status", "archived").order("name"),
  ]);

  const events = read.ok ? read.events : [];
  const loadError = read.ok ? null : read.error.message;
  // The heartbeat needs the service role, and only the owner gets reminders.
  const owner = (await getAdminUser()) !== null;
  const remindWarning = owner ? await reminderWarning(createServiceClient(), new Date()) : null;

  const taskIds = new Set<string>();
  for (const event of events) {
    if (event.task_id !== null) taskIds.add(event.task_id);
  }
  if (prefillId !== null) taskIds.add(prefillId);
  let tasks: TaskRef[] = [];
  if (taskIds.size > 0) {
    const { data } = await supabase
      .from("tasks")
      .select("id, title, project_id")
      .in("id", [...taskIds]);
    tasks = data ?? [];
  }
  const projects: ProjectOption[] = projectsRead.data ?? [];
  const prefillTask = prefillId === null ? null : (tasks.find((t) => t.id === prefillId) ?? null);

  return (
    <PageContainer width="wide">
      <CalendarView
        vista={vista}
        weekStart={start}
        month={month}
        today={today}
        events={events}
        projects={projects}
        tasks={tasks}
        prefillTask={prefillTask}
        weekParam={semana}
        monthParam={mes}
        loadError={loadError}
        invites={owner && calendarMailConfig().ok}
        remindWarning={remindWarning}
      />
    </PageContainer>
  );
}
