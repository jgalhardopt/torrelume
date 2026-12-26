"use client";

/**
 * The approvals inbox. It shows every `decision = 'pending'` approval and lets the admin
 * decide it from the card (the agent's context, its options, a link to the task), clearing the task's `is_ai_blocker` exactly as the Agent
 * API does. Decisions are compare-and-set server-side, so a stale click loses to whoever got there
 * first and the card simply leaves the list.
 *
 * The board also subscribes to `approvals` changes: a HITL request that arrives while the
 * page is open — or one decided through Atlas/the API — refreshes the list without a manual reload.
 */
import { tr } from "@/i18n/work";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import type { OpenApproval } from "@/actions/approvals";
import { EmptyState, MetaGroup, MetaText } from "@/components/ui";
import { formatDateTimeShort, formatNumber, TASK_PRIORITY_LABEL } from "@/lib/format";
import { flags } from "@/lib/flags";
import { approvalAnchor, taskHref } from "@/lib/sala/model";
import { createClient } from "@/lib/supabase/client";
import { ensureRealtimeAuth } from "@/lib/supabase/realtime-auth";
import { realtimeTopic } from "@/lib/supabase/realtime-topic";
import { ApprovalContext } from "./ApprovalContext";
import { ApprovalDecision } from "./ApprovalDecision";

const CARD =
  "panel rounded-panel flex scroll-mt-24 flex-col gap-3 p-4 target:ring-2 target:ring-teal/60";

function Card({
  approval,
  onDecided,
}: {
  approval: OpenApproval;
  onDecided: (id: string) => void;
}) {
  const now = new Date();
  const priority =
    approval.task_priority === null
      ? null
      : (TASK_PRIORITY_LABEL[approval.task_priority as keyof typeof TASK_PRIORITY_LABEL] ??
        approval.task_priority);

  return (
    <li
      // The control room's rows link to the card itself.
      id={approvalAnchor(approval.id)}
      className={CARD}
      data-testid="approval-card"
      data-approval-id={approval.id}
    >
      <div className="space-y-1">
        <h2 className="text-text text-sm font-medium">{approval.question}</h2>
        <MetaGroup>
          <time dateTime={approval.created_at}>
            {formatDateTimeShort(approval.created_at, now)}
          </time>
          {approval.project_name ? (
            <MetaText label={tr("project")}>{approval.project_name}</MetaText>
          ) : null}
          {/* A task deleted since then has no title here, and no page to open. */}
          {approval.task_title === null ? null : (
            <MetaText label={tr("task")}>
              <Link
                href={taskHref({ id: approval.task_id, project_id: approval.project_id })}
                className="text-teal rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-teal"
              >
                {approval.task_title}
              </Link>
            </MetaText>
          )}
          {priority === null ? null : (
            <MetaText label={tr("priority")}>{priority.toLocaleLowerCase()}</MetaText>
          )}
          {approval.task_deadline_at === null ? null : (
            <MetaText label={tr("deadline")}>
              {formatDateTimeShort(approval.task_deadline_at, now)}
            </MetaText>
          )}
        </MetaGroup>
      </div>

      <ApprovalContext source={approval.context_md} />
      <ApprovalDecision approval={approval} onDecided={onDecided} />
    </li>
  );
}

export function ApprovalsBoard({
  approvals,
  hideEmpty = false,
}: {
  readonly approvals: readonly OpenApproval[];
  /** The page lists a mail request above: "nothing to decide" would be wrong. */
  readonly hideEmpty?: boolean;
}) {
  const [items, setItems] = useState(approvals);
  const router = useRouter();

  // A new `approvals` identity means the server re-rendered (router.refresh, navigation,
  // revalidatePath); its list is authoritative, so the local state is re-seeded.
  const [renderedApprovals, setRenderedApprovals] = useState(approvals);
  if (renderedApprovals !== approvals) {
    setRenderedApprovals(approvals);
    setItems(approvals);
  }

  // New or decided approvals anywhere (this page, Atlas, the API) re-fetch the list.
  // Same kill-switch as the canvas.
  useEffect(() => {
    if (!flags.realtime) return;

    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | undefined;
    // The join waits for the session; if the board unmounts first (StrictMode's
    // first run, or leaving /approvals while the token refreshes) nothing may subscribe after
    // the cleanup, or the orphan channel would refresh whatever page is open on every change.
    let active = true;
    const refresh = (): void => {
      if (active) router.refresh();
    };

    const subscribeNow = (): void => {
      if (!active) return;
      channel = supabase
        .channel(realtimeTopic("torrelume:approvals"))
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "approvals" }, refresh)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "approvals" }, refresh)
        // Every join (the first too) reads the list again: a request made
        // between the server render and the join, or while the socket was down, is never
        // delivered as an event.
        .subscribe((status) => {
          if (status === "SUBSCRIBED") refresh();
        });
    };

    const auth = ensureRealtimeAuth(supabase);
    if (auth === null) subscribeNow();
    else void auth.then(subscribeNow);

    return () => {
      active = false;
      if (channel !== undefined) void supabase.removeChannel(channel);
    };
  }, [router]);

  function onDecided(id: string): void {
    setItems((current) => current.filter((approval) => approval.id !== id));
  }

  if (items.length === 0) {
    if (hideEmpty) return null;
    return (
      <EmptyState
        framed
        data-testid="approvals-empty"
        title={tr("No approval requests to decide")}
        description={tr(
          "Agents will tell you when they need you; the decisions they ask for show up here.",
        )}
      />
    );
  }

  return (
    <>
      {/* Says exactly what the list is: approval requests, not "blocked tasks". */}
      <p className="text-text-muted text-data" data-testid="approvals-count" aria-live="polite">
        {formatNumber(items.length)}{" "}
        {items.length === 1 ? tr("approval request pending") : tr("approval requests pending")}
      </p>
      <ul className="space-y-3" data-testid="approvals-list">
        {items.map((approval) => (
          <Card key={approval.id} approval={approval} onDecided={onDecided} />
        ))}
      </ul>
    </>
  );
}
