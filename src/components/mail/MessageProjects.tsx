"use client";

/**
 * ADR-0027 D4, A1 — an open message and its projects:
 *
 *   - which projects it is linked to ("Associado a: Fennimoor"), each with "Desassociar";
 *   - "Associar a projeto": a picker with the project suggested from the sender (a known person's
 *     projects, else their organisation's by the email domain; the recipients for the owner's own mail);
 *   - "Criar tarefa": the same picker, with "Triagem (sem projeto)" as the other choice.
 *
 * The suggestions and the project list are read once, when a picker first opens. Linking stores
 * the headers only (the server reads them from the mail server); linking twice to the same project
 * is a friendly no-op.
 */
import { tr } from "@/i18n/mail";
import { useCallback, useEffect, useState } from "react";

import { createTaskFromEmail } from "@/actions/mail";
import {
  linkEmailToProject,
  listEmailLinks,
  listPickerProjects,
  suggestProjectsForEmail,
  unlinkEmail,
  type EmailProjectLink,
  type PickerProject,
} from "@/actions/crm-links";
import { ProjectPicker } from "@/components/crm/ProjectPicker";
import { useToast } from "@/components/shell/Toaster";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx } from "@/components/ui";
import type { ProjectSuggestion } from "@/lib/crm/links";
import type { MessageDetail } from "@/lib/mail/types";
import { safeAction } from "@/lib/safe-action";

export type ProjectPickerMode = "link" | "task";

export interface MessageProjectsProps {
  readonly message: MessageDetail;
  /** Which picker is open (the toolbar's "Associar a projeto" / "Criar tarefa"), or none. */
  readonly mode: ProjectPickerMode | null;
  readonly onClose: () => void;
}

type Choices = {
  readonly projects: readonly PickerProject[];
  readonly suggestions: readonly ProjectSuggestion[];
};

export function MessageProjects({ message, mode, onClose }: MessageProjectsProps) {
  const toast = useToast();
  const messageId = message.messageId;
  const [links, setLinks] = useState<readonly EmailProjectLink[]>([]);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  const loadLinks = useCallback(async () => {
    if (messageId === null) {
      setLinks([]);
      return;
    }
    const r = await safeAction(() => listEmailLinks(messageId));
    if (r.ok) setLinks(r.links);
  }, [messageId]);

  useEffect(() => {
    void (async () => {
      await loadLinks();
    })();
  }, [loadLinks]);

  // The picker's lists, once per message, when a picker first opens.
  useEffect(() => {
    if (mode === null || choices !== null) return;
    let live = true;
    void (async () => {
      const [all, suggested] = await Promise.all([
        safeAction(() => listPickerProjects()),
        safeAction(() =>
          suggestProjectsForEmail({
            from: message.from[0]?.address ?? null,
            recipients: [...message.to, ...message.cc].map((a) => a.address),
          }),
        ),
      ]);
      if (!live) return;
      if (!all.ok) {
        setLoadError(all.error.message);
        return;
      }
      const suggestions = suggested.ok ? suggested.projects : [];
      setChoices({ projects: all.projects, suggestions });
      setValue(suggestions[0]?.id ?? "");
    })();
    return () => {
      live = false;
    };
  }, [mode, choices, message]);

  const nameOf = (id: string): string =>
    choices?.projects.find((p) => p.id === id)?.name ??
    choices?.suggestions.find((s) => s.id === id)?.name ??
    tr("the project");

  const ref = { accountId: message.accountId, mailbox: message.mailbox, uid: message.uid };

  const submit = async () => {
    if (mode === null) return;
    if (mode === "link" && value === "") {
      toast.error(tr("Choose a project."));
      return;
    }
    setBusy(true);
    if (mode === "link") {
      const r = await safeAction(() => linkEmailToProject(ref, value));
      setBusy(false);
      if (!r.ok) {
        toast.error(r.error.message);
        return;
      }
      toast.success(
        r.created
          ? tr("Linked to {value}.", { value: nameOf(value) })
          : tr("Was already linked to {value}.", { value: nameOf(value) }),
      );
      onClose();
      await loadLinks();
      return;
    }
    const projectId = value === "" ? null : value;
    const r = await safeAction(() => createTaskFromEmail(ref, projectId));
    setBusy(false);
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    toast.success(
      projectId === null
        ? tr("Task created in Triage.")
        : tr("Task created in {projectId}.", { projectId: nameOf(projectId) }),
    );
    onClose();
  };

  const unlink = async (link: EmailProjectLink) => {
    setBusy(true);
    const r = await safeAction(() => unlinkEmail(link.interaction_id));
    setBusy(false);
    if (!r.ok) {
      toast.error(r.error.message);
      return;
    }
    toast.success(tr("Unlinked from {project_name}.", { project_name: link.project_name }));
    await loadLinks();
  };

  return (
    <>
      {links.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2 text-sm"
          data-testid="message-projects"
          aria-label={tr("Projects for this message")}
        >
          <span className="text-text-muted">{tr("Linked to")}</span>
          {links.map((link) => (
            <span
              key={link.interaction_id}
              className="border-teal/50 text-text inline-flex items-center gap-1 rounded-control border px-2 py-0.5"
            >
              {link.project_name}
              <button
                type="button"
                className={cx(BUTTON_QUIET, "control-sm")}
                disabled={busy}
                aria-label={tr("Unlink from {project_name}", { project_name: link.project_name })}
                onClick={() => void unlink(link)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {mode === null ? null : (
        <form
          aria-label={mode === "link" ? tr("Link to project") : tr("Create task")}
          className="border-border flex flex-wrap items-end gap-2 rounded-control border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {loadError !== null ? (
            <p role="alert" className="text-terracotta text-sm">
              {loadError}
            </p>
          ) : choices === null ? (
            <p className="text-text-muted text-sm">{tr("Looking for the project…")}</p>
          ) : mode === "link" && messageId === null ? (
            <p className="text-text-muted text-sm">
              {tr("This message has no Message-ID and cannot be linked.")}
            </p>
          ) : (
            <div className="min-w-[16rem] flex-1">
              <ProjectPicker
                label={mode === "link" ? tr("Link to project") : tr("Task project")}
                projects={choices.projects}
                suggestions={choices.suggestions}
                value={value}
                onChange={setValue}
                disabled={busy}
                {...(mode === "task" ? { noneLabel: tr("Triage (no project)") } : {})}
              />
            </div>
          )}
          <div className="flex gap-2">
            <button
              type="submit"
              className={BUTTON_PRIMARY}
              disabled={busy || choices === null || (mode === "link" && messageId === null)}
            >
              {mode === "link" ? tr("Link") : tr("Create task")}
            </button>
            <button type="button" className={BUTTON} disabled={busy} onClick={onClose}>
              {tr("Cancel")}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
