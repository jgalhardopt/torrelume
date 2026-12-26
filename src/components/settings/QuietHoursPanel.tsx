import { tr } from "@/i18n/pages";
import { StatusPill } from "@/components/ui";
import { timeZone } from "@/i18n/config";
import { DEFAULT_QUIET_HOURS, isQuietHours } from "@/lib/atlas/quiet-hours";

/**
 * Read-only: docs/01 has no `settings` table, so `ATLAS_QUIET_HOURS` stays env-only (the hosting panel).
 * This panel only reflects what the running deployment has
 * configured.
 *
 * The provider/model is not shown here: the triage chain is now data in `app_settings`
 * and editable in `ModelsPanel` (ADR-0010), so showing the legacy env vars next to the real
 * setting would be two answers to one question.
 */
export function QuietHoursPanel() {
  const rawWindow = process.env.ATLAS_QUIET_HOURS;
  const windowSpec = rawWindow && rawWindow.trim().length > 0 ? rawWindow : DEFAULT_QUIET_HOURS;
  const isDefault = rawWindow === undefined || rawWindow.trim().length === 0;

  const quietNow = isQuietHours(new Date(), rawWindow);

  return (
    <section className="panel rounded-panel p-4 sm:p-6">
      <h2 className="text-text text-base font-semibold">{tr("Atlas quiet hours")}</h2>
      {/* pt-PT only on the admin surfaces. */}
      <p className="text-text-muted mt-1 text-sm leading-relaxed">
        {tr("Set in the server environment, not editable here.")}
      </p>

      <dl className="mt-4">
        <div>
          <dt className="label">
            {tr("Quiet ({ATLAS_TIME_ZONE})", { ATLAS_TIME_ZONE: timeZone() })}
          </dt>
          <dd className="text-text text-data mt-1">
            <span className="font-mono">{windowSpec}</span>
            {isDefault ? <span className="text-text-muted"> {tr("(default)")}</span> : null}
          </dd>
          <dd className="mt-1">
            <StatusPill
              kind="project"
              status={quietNow ? "active" : "paused"}
              label={quietNow ? tr("Active now") : tr("Not active now")}
            />
          </dd>
        </div>
      </dl>
    </section>
  );
}
