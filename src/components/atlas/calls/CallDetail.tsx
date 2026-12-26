import { tr } from "@/i18n/atlas";
import Link from "next/link";
import type { ReactNode } from "react";

import { BUTTON_QUIET, PageHeader, SectionLabel, cx } from "@/components/ui";
import { formatDateTime, formatMoney, formatNumber, formatTime } from "@/lib/format";
import { Markdown } from "@/lib/markdown/inline";
import {
  HANDOFF_KIND_LABEL,
  TOOL_OUTCOME_LABEL,
  confirmOutcome,
  durationText,
  endReasonLabel,
  handoffStatus,
  type CallConfirmView,
  type CallDetailView,
  type CallHandoffView,
} from "@/lib/voice/calls-view";
import { shownMarker } from "@/lib/voice/redact";

import { CallPill } from "./CallPill";
import { DeleteCall } from "./DeleteCall";

/**
 * ADR-0029 D5, A1 (1), A1 (4): one call: the stored summary, the transcript in
 * order (the owner's and Atlas's turns), the tools it used with their confirmations and hand-offs,
 * tokens, cost and the limits in force when it started. Everything is shown as stored: a turn in
 * which Atlas read mail is the server's marker and nothing else (its fixed words in the instance's
 * language), and a `ler_correio` result is that marker too. Transcript and results are plain text (never Markdown); only the summary is.
 */
export function CallDetail({
  call,
  deleteAction,
}: {
  readonly call: CallDetailView;
  /** Injectable for the tests; the page passes nothing. */
  readonly deleteAction?: Parameters<typeof DeleteCall>[0]["remove"];
}) {
  const open = call.endedAt === null;
  return (
    <div className="space-y-6" data-testid="call-detail">
      <PageHeader
        title={tr("Call on {startedAt}", { startedAt: formatDateTime(call.startedAt) })}
        description={
          open
            ? tr("The call is still in progress.")
            : `${durationText(call.seconds)} · ${endReasonLabel(call.endReason)}`
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/atlas/chamadas" className={BUTTON_QUIET}>
              {tr("Calls")}
            </Link>
            <DeleteCall
              callId={call.id}
              endedAt={call.endedAt}
              {...(deleteAction === undefined ? {} : { remove: deleteAction })}
            />
          </div>
        }
      />

      <Section title={tr("Figures")} testId="call-facts">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Fact label={tr("Start")}>{formatDateTime(call.startedAt)}</Fact>
          <Fact label={tr("End")}>
            {open ? (
              <CallPill tone="orange">{tr("In progress")}</CallPill>
            ) : (
              formatDateTime(call.endedAt)
            )}
          </Fact>
          <Fact label={tr("Duration")}>
            {durationText(call.seconds)}
            <span className="text-text-muted">
              {" "}
              {tr("(max {maxSeconds})", { maxSeconds: durationText(call.maxSeconds) })}
            </span>
          </Fact>
          <Fact label={tr("End reason")}>{endReasonLabel(call.endReason)}</Fact>
          <Fact label={tr("Cost")} testId="call-cost">
            {call.costEur === null ? "—" : formatMoney(call.costEur)}
            {call.costEstimated && call.costEur !== null ? (
              <span className="text-text-muted"> {tr("(estimated from the maximum)")}</span>
            ) : null}
          </Fact>
          <Fact label="Tokens" testId="call-tokens">
            {tr("{inputTokens} in · {outputTokens} out", {
              inputTokens: formatNumber(call.inputTokens),
              outputTokens: formatNumber(call.outputTokens),
            })}
          </Fact>
          <Fact label={tr("Model")}>
            <span className="font-mono text-xs">{call.model}</span>
          </Fact>
        </dl>
      </Section>

      <Section title={tr("Limits at the time")} testId="call-limits">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Fact label={tr("Per call")}>{minutes(call.limits.call_minutes)}</Fact>
          <Fact label={tr("Per day")}>{minutes(call.limits.day_minutes)}</Fact>
          <Fact label={tr("Per month")}>
            {call.limits.month_eur === undefined ? "—" : formatMoney(call.limits.month_eur)}
          </Fact>
          <Fact label={tr("Left today")}>
            {call.limits.day_seconds_left === undefined
              ? "—"
              : durationText(call.limits.day_seconds_left)}
          </Fact>
          <Fact label={tr("Left this month")}>
            {call.limits.month_eur_left === undefined
              ? "—"
              : formatMoney(call.limits.month_eur_left)}
          </Fact>
          <Fact label={tr("Tap decisions")}>
            {call.limits.require_tap === undefined
              ? "—"
              : call.limits.require_tap
                ? tr("yes")
                : tr("no")}
          </Fact>
        </dl>
      </Section>

      <Section title={tr("Summary")} testId="call-summary">
        {call.summaryMd === null ? (
          <p className="text-text-muted text-sm">
            {open ? tr("The summary arrives when the call ends.") : tr("This call has no summary.")}
          </p>
        ) : (
          <Markdown source={call.summaryMd} className="text-text text-sm leading-relaxed" />
        )}
      </Section>

      <Section title={tr("Transcript")} testId="call-transcript">
        {call.transcript.length === 0 ? (
          <p className="text-text-muted text-sm">{tr("No speech saved.")}</p>
        ) : (
          <ol className="space-y-2">
            {call.transcript.map((turn) => (
              <li
                key={turn.seq}
                data-testid="call-turn"
                data-role={turn.role}
                data-redacted={turn.redacted === true ? "1" : undefined}
                className="grid gap-x-3 sm:grid-cols-[4.5rem_minmax(0,1fr)]"
              >
                <span className="text-text text-xs font-medium">
                  {turn.role === "user" ? tr("{Owner}") : "Atlas"}
                  <span className="text-text-muted ml-1 font-normal tabular-nums">
                    {formatTime(turn.at)}
                  </span>
                </span>
                <p
                  data-testid="call-turn-text"
                  className={cx(
                    "text-sm leading-relaxed whitespace-pre-wrap",
                    turn.redacted === true ? "text-text-muted italic" : "text-text",
                  )}
                >
                  {turn.redacted === true ? shownMarker(turn.text) : turn.text}
                </p>
              </li>
            ))}
          </ol>
        )}
        {call.transcriptTruncated ? (
          <p className="text-text-muted mt-2 text-xs">
            {tr("The transcript reached the maximum size; later speech was not saved.")}
          </p>
        ) : null}
      </Section>

      <Section title={tr("Tools")} testId="call-tools">
        {call.tools.length === 0 ? (
          <p className="text-text-muted text-sm">{tr("No tools used.")}</p>
        ) : (
          <ol className="space-y-1.5 text-sm">
            {call.tools.map((entry, index) => (
              <li
                key={`${entry.at}-${index}`}
                data-testid="call-tool"
                className="flex flex-wrap items-baseline gap-x-2"
              >
                <span className="text-text-muted text-xs tabular-nums">{formatTime(entry.at)}</span>
                <span className="text-text font-mono text-xs">{entry.tool}</span>
                <span className="text-text-muted">
                  {TOOL_OUTCOME_LABEL[entry.outcome] ?? entry.outcome}
                  {entry.code === undefined ? "" : ` (${entry.code})`}
                  {entry.confirm_ref === undefined
                    ? ""
                    : tr(" · confirmation #{confirm_ref}", { confirm_ref: entry.confirm_ref })}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>

      {call.confirms.length === 0 ? null : (
        <Section title={tr("Confirmations")} testId="call-confirms">
          <ul className="space-y-3">
            {call.confirms.map((confirm) => (
              <ConfirmItem key={confirm.id} confirm={confirm} />
            ))}
          </ul>
        </Section>
      )}

      {call.handoffs.length === 0 ? null : (
        <Section title={tr("Requests to Atlas")} testId="call-handoffs">
          <ul className="space-y-3">
            {call.handoffs.map((handoff) => (
              <HandoffItem key={handoff.id} handoff={handoff} />
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function minutes(value: number | undefined): string {
  return value === undefined ? "—" : `${formatNumber(value)} min`;
}

function Section({
  title,
  testId,
  children,
}: {
  readonly title: string;
  readonly testId: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="panel rounded-panel p-4 sm:p-5" data-testid={testId}>
      <SectionLabel as="h2" className="mb-3">
        {title}
      </SectionLabel>
      {children}
    </section>
  );
}

function Fact({
  label,
  testId,
  children,
}: {
  readonly label: string;
  readonly testId?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="text-text-muted text-xs">{label}</dt>
      <dd className="text-text">{children}</dd>
    </div>
  );
}

/** How a confirmation was decided, in words: the spoken «sim», the tap, or not at all. */
function decidedText(confirm: CallConfirmView): string | null {
  if (confirm.outcome !== "ok") return null;
  if (confirm.uiConfirmed === true) return tr("decided by tapping “Confirm”");
  if (confirm.affirmed === true) return tr("decided by voice (a “yes” after the read-back)");
  return null;
}

function ConfirmItem({ confirm }: { readonly confirm: CallConfirmView }) {
  const outcome = confirmOutcome(confirm.outcome);
  const decided = decidedText(confirm);
  return (
    <li className="border-border space-y-1.5 border-l-2 pl-3" data-testid="call-confirm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text-muted text-xs">{tr("No. {id}", { id: confirm.id })}</span>
        <span className="text-text font-mono text-xs">{confirm.tool}</span>
        <CallPill tone={outcome.tone} testId="call-confirm-outcome">
          {outcome.label}
        </CallPill>
        <span className="text-text-muted text-xs tabular-nums">
          {formatTime(confirm.createdAt)}
        </span>
      </div>
      <p className="text-text text-sm whitespace-pre-wrap" data-testid="call-confirm-readback">
        {confirm.readback}
      </p>
      {confirm.userTurn === null ? null : (
        <p className="text-text-muted text-sm whitespace-pre-wrap">
          {tr("{Owner}'s reply: “{userTurn}”", { userTurn: confirm.userTurn })}
        </p>
      )}
      <p className="text-text-muted text-xs">
        {[
          decided,
          confirm.heard === null
            ? null
            : confirm.heard
              ? tr("Atlas said the read-back")
              : tr("the read-back was not heard"),
          confirm.tapRequired ? tr("required a tap") : null,
        ]
          .filter((part): part is string => part !== null)
          .join(" · ") || tr("no decision")}
      </p>
    </li>
  );
}

function HandoffItem({ handoff }: { readonly handoff: CallHandoffView }) {
  const status = handoffStatus(handoff.status);
  return (
    <li className="border-border space-y-1.5 border-l-2 pl-3" data-testid="call-handoff">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text text-sm">
          {HANDOFF_KIND_LABEL[handoff.kind] ?? handoff.kind}
        </span>
        <CallPill tone={status.tone} testId="call-handoff-status">
          {status.label}
        </CallPill>
        <span className="text-text-muted text-xs tabular-nums">
          {formatTime(handoff.startedAt)}
          {handoff.finishedAt === null ? "" : `–${formatTime(handoff.finishedAt)}`}
        </span>
        {handoff.deliveredVia === null ? null : (
          <span className="text-text-muted text-xs">
            {handoff.deliveredVia === "call"
              ? tr("delivered in the call")
              : tr("delivered on Telegram")}
          </span>
        )}
      </div>
      <details className="text-sm">
        <summary className="text-text-muted cursor-pointer text-xs">{tr("Request sent")}</summary>
        <p className="text-text-muted mt-1 whitespace-pre-wrap">{handoff.request}</p>
      </details>
      {handoff.resultMd === null ? null : (
        <p className="text-text text-sm whitespace-pre-wrap" data-testid="call-handoff-result">
          {handoff.kind === "ler_correio" ? shownMarker(handoff.resultMd) : handoff.resultMd}
        </p>
      )}
      {handoff.error === null ? null : (
        <p className="text-terracotta text-xs">{tr("Error: {error}", { error: handoff.error })}</p>
      )}
      {handoff.prompt === null ? null : (
        <div className="space-y-1" data-testid="call-handoff-prompt">
          <p className="text-text-muted text-xs">{tr("Command requested by Atlas:")}</p>
          <pre className="bg-surface rounded-control overflow-x-auto p-2 font-mono text-xs whitespace-pre-wrap">
            {handoff.prompt.command}
          </pre>
          <p className="text-text-muted text-xs">
            {handoff.prompt.choice === null
              ? tr("No decision.")
              : handoff.prompt.choice === "once"
                ? tr("Allowed once")
                : tr("Denied")}
            {handoff.prompt.decidedBy === "voice"
              ? tr(" by voice.")
              : handoff.prompt.decidedBy === "server_after_hangup"
                ? tr(" by the server, after hang-up.")
                : handoff.prompt.decidedBy === "server_mail"
                  ? tr(" by the server: reading mail never runs a command.")
                  : handoff.prompt.choice === null
                    ? ""
                    : "."}
          </p>
        </div>
      )}
    </li>
  );
}
