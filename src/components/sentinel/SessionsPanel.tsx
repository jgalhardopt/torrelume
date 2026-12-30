/**
 * The "Sessões" list: Claude Code sessions registered by the torrelume pack
 * (`agent_sessions`), the latest per mandate (`loadAgentSessions()` in
 * `src/app/(app)/(admin)/sentinela/data.ts`): agent, project, the working directory's basename, model,
 * when it started, its last event, and whether it ended. `sessions === null` means the read failed:
 * the panel says so instead of pretending there are none.
 */
import { tr } from "@/i18n/sentinel";
import { PANEL, PANEL_TITLE, relative } from "./format";
import type { AgentSessionView } from "./types";

export interface SessionsPanelProps {
  sessions: readonly AgentSessionView[] | null;
  now: Date;
}

export function SessionsPanel({ sessions, now }: SessionsPanelProps) {
  return (
    <section className={PANEL} aria-labelledby="sentinela-sessions" data-testid="sessions-panel">
      <h2 id="sentinela-sessions" className={`${PANEL_TITLE}`}>
        {tr("Sessions")}
      </h2>
      {sessions === null ? (
        <p
          className="text-text-muted mt-3 text-sm leading-relaxed"
          data-testid="sessions-unavailable"
        >
          {tr(
            "Could not read the sessions. Sessions from the {app} Claude Code package show up here, one per mandate.",
          )}
        </p>
      ) : sessions.length === 0 ? (
        <p className="text-text-muted mt-3 text-sm">{tr("No sessions recorded.")}</p>
      ) : (
        <ul className="mt-3 space-y-1.5">
          {sessions.map((session) => (
            <li
              key={session.id}
              className="text-text-muted flex flex-wrap items-baseline gap-x-2 text-xs"
              data-testid="session-row"
              data-ended={session.endedAt === null ? "false" : "true"}
            >
              <span
                className={session.endedAt === null ? "text-teal" : "text-text-muted"}
                aria-label={
                  session.endedAt === null ? tr("in progress") : tr("ended", undefined, "state")
                }
              >
                {session.endedAt === null ? "●" : "○"}
              </span>
              <span className="text-text font-mono">{session.agentSlug}</span>
              {session.projectName ? <span>{session.projectName}</span> : null}
              {session.cwdName ? <span>{session.cwdName}</span> : null}
              {session.model ? <span className="font-mono">{session.model}</span> : null}
              {session.startedAt ? (
                <span>
                  {tr("started {startedAt}", { startedAt: relative(session.startedAt, now) })}
                </span>
              ) : null}
              {session.lastEventAt ? (
                <span>
                  {tr("last signal {lastEventAt}", {
                    lastEventAt: relative(session.lastEventAt, now),
                  })}
                </span>
              ) : null}
              {session.endedAt ? (
                <span>
                  {tr("ended {endedAt}", { endedAt: relative(session.endedAt, now) }, "event")}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
