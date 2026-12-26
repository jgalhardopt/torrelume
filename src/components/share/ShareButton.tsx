"use client";

/**
 * The control that opens `ShareDialog`, mounted twice:
 * in the slide-over header for a whole project, and in the master-list toolbar for the current
 * multi-selection. Both mounts are the same component; only the `scope` differs.
 *
 * The dialog is unmounted while closed, so `listShareLinks` only runs when the admin actually
 * asks — nothing about sharing costs anything on the canvas's render path.
 */
import { tr } from "@/i18n/pages";
import { useMemo, useState } from "react";
import { BUTTON } from "@/components/slide-over/controls";
import { ShareDialog, type ShareTarget } from "./ShareDialog";

export type ShareButtonProps = ShareTarget & {
  readonly className?: string;
  readonly children?: string;
};

export function ShareButton(props: ShareButtonProps) {
  const [open, setOpen] = useState(false);

  // Extracted so the memo keys are stable primitives: `target` must keep its identity across
  // the toolbar's minute tick and realtime re-renders, or `ShareDialog`'s `refresh` effect
  // re-fetches the link list every time.
  const projectId = props.scope === "project" ? props.projectId : null;
  const name = props.scope === "project" ? props.name : null;
  const taskIds = props.scope === "task_list" ? props.taskIds : null;

  const target = useMemo<ShareTarget>(() => {
    if (projectId !== null && name !== null) {
      return { scope: "project", projectId, name };
    }
    return { scope: "task_list", taskIds: taskIds ?? [] };
  }, [projectId, name, taskIds]);

  // Nothing to share yet — an empty selection would fail the contract's `task_ids.min(1)`.
  if (target.scope === "task_list" && target.taskIds.length === 0) return null;

  return (
    <>
      <button
        type="button"
        className={props.className ?? BUTTON}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="share-button"
      >
        {props.children ?? (target.scope === "project" ? tr("Share") : tr("Share selection"))}
      </button>

      {open ? <ShareDialog target={target} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
