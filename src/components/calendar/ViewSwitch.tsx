/**
 * The view switch of `/calendario`: Semana, Mês, 7 dias, 30 dias, 3 meses. Each is a
 * link (the view lives in the URL, `?vista=`), drawn as the kit's URL filter (`Chip` with `href`,
 * docs/03 §8.4): the current one filled Teal with a check and `aria-current="page"`. Each view
 * opens on today (its own week or month); the arrows move inside it. Wraps on a phone; a chip is
 * 44 px high under a finger, and `touch-hit` keeps the hit area at least 44 × 44.
 */
import { tr } from "@/i18n/calendar";
import { Chip } from "@/components/ui";
import { CALENDAR_VISTAS, calendarHref, type CalendarVista } from "@/lib/calendar/view";

export function ViewSwitch({ current }: { readonly current: CalendarVista }) {
  return (
    <div
      role="group"
      aria-label={tr("View", undefined, "noun")}
      data-testid="calendar-views"
      className="flex flex-wrap gap-2"
    >
      {CALENDAR_VISTAS.map(({ vista, label }) => (
        <Chip
          key={vista}
          selected={vista === current}
          href={calendarHref({ vista })}
          scroll={false}
          className="touch-hit"
        >
          {label}
        </Chip>
      ))}
    </div>
  );
}
