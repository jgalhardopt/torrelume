import { tr } from "@/i18n/atlas";
import Link from "next/link";

import { EmptyState, FOCUS_RING, cx } from "@/components/ui";
import { formatDateTime, formatMoney } from "@/lib/format";
import { durationText, endReasonLabel, type CallListItem } from "@/lib/voice/calls-view";

import { CallPill } from "./CallPill";

/**
 * ADR-0029 D5 — "Chamadas": every call with Atlas, newest first. Each row: when it
 * started, how long it lasted, why it ended, what it cost, how many tools it used and the
 * start of its summary. An open call says so in orange (work in flight) and has no cost yet.
 */
export function CallsList({
  calls,
  truncated = false,
  voiceSetUp = true,
}: {
  readonly calls: readonly CallListItem[];
  readonly truncated?: boolean;
  /** False: this server has no voice key, so there is no "Call" button to point at. */
  readonly voiceSetUp?: boolean;
}) {
  if (calls.length === 0) {
    return (
      <EmptyState
        framed
        title={tr("No calls yet.")}
        description={
          voiceSetUp
            ? tr(
                "Use “Call” in Atlas to talk to it. Each call appears here with its summary, transcript and cost.",
              )
            : tr(
                "Voice calls are optional and not set up on this server. To turn them on, set GEMINI_VOICE_API_KEY and restart {app}.",
              )
        }
        data-testid="calls-empty"
      />
    );
  }

  return (
    <div className="space-y-2">
      <ul className="space-y-2" data-testid="calls-list" aria-label={tr("Calls with Atlas")}>
        {calls.map((call) => (
          <li key={call.id}>
            <Link
              href={`/atlas/chamadas/${call.id}`}
              data-testid="call-row"
              className={cx(
                "panel rounded-panel hover:border-teal/50 block border border-transparent p-3 transition-colors sm:p-4",
                FOCUS_RING,
              )}
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-text text-sm font-medium" data-testid="call-started">
                  {formatDateTime(call.startedAt)}
                </span>
                {call.endedAt === null ? (
                  <CallPill tone="orange" testId="call-open">
                    {tr("In progress")}
                  </CallPill>
                ) : (
                  <span className="text-text-muted text-xs" data-testid="call-end-reason">
                    {endReasonLabel(call.endReason)}
                  </span>
                )}
                <span className="text-text-muted ml-auto flex flex-wrap gap-x-3 text-xs tabular-nums">
                  <span data-testid="call-length">{durationText(call.seconds)}</span>
                  <span data-testid="call-cost">
                    {call.costEur === null ? "—" : formatMoney(call.costEur)}
                    {call.costEstimated && call.costEur !== null ? tr(" (estimated)") : ""}
                  </span>
                  <span data-testid="call-tools">
                    {call.toolCount === 1
                      ? tr("1 tool")
                      : tr("{toolCount} tools", { toolCount: call.toolCount })}
                  </span>
                </span>
              </div>
              <p className="text-text-muted mt-1.5 line-clamp-2 text-sm" data-testid="call-excerpt">
                {call.excerpt ??
                  (call.endedAt === null
                    ? tr("The call is still in progress.")
                    : tr("No summary."))}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      {truncated ? (
        <p className="text-text-muted text-xs" data-testid="calls-truncated">
          {tr("Showing the 100 most recent calls.")}
        </p>
      ) : null}
    </div>
  );
}
