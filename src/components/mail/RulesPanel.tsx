"use client";

/**
 * ADR-0028 D6 — "Regras": filters torrelume runs over new INBOX mail, when Correio opens and
 * every 5 minutes. Conditions: De / Para / Assunto contém, tem anexo (todas ou qualquer). Actions:
 * etiquetar, marcar como lida, mover para uma pasta (one account only: folders are per account),
 * ligar ao projeto (the email becomes a conversation of the project, headers only).
 * Never forward, reply or delete. Rules run top to bottom; a move ends the rules for that message.
 */
import { tr } from "@/i18n/mail";
import { useCallback, useEffect, useId, useState } from "react";

import { listPickerProjects, type PickerProject } from "@/actions/crm-links";
import { listMailboxesAction } from "@/actions/mail";
import {
  applyMailRuleToExisting,
  deleteMailRule,
  listMailRules,
  reorderMailRules,
  saveMailRule,
  setMailRuleEnabled,
  type RuleInput,
} from "@/actions/mail-rules";
import type { MailTag } from "@/actions/mail-tags";
import { ProjectPicker } from "@/components/crm/ProjectPicker";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  EmptyState,
  ErrorState,
  FIELD,
  FIELD_LABEL,
  Skeleton,
} from "@/components/ui";
import type { MailRule } from "@/lib/mail/rules";
import type { MailAccount, MailboxInfo } from "@/lib/mail/types";
import { safeAction } from "@/lib/safe-action";

const ROW = cx(BUTTON_QUIET, "control-sm");

export interface RulesPanelProps {
  readonly accounts: readonly MailAccount[];
  readonly tags: readonly MailTag[];
}

/**
 * ADR-0028 A6 — a rule left without an action: its only tag or project was deleted, and
 * the database disabled it. It stays off until it is edited and given an action again.
 */
export function ruleHasAction(
  rule: Pick<MailRule, "tag_id" | "mark_read" | "move_to" | "link_project_id">,
): boolean {
  return (
    rule.tag_id !== null || rule.mark_read || rule.move_to !== null || rule.link_project_id !== null
  );
}

/** `From contains "invoices@" and Subject contains "invoice" → tag Invoices, mark as read` */
export function ruleSummary(
  rule: MailRule,
  tags: readonly MailTag[],
  projects: readonly PickerProject[] = [],
): string {
  const conds: string[] = [];
  if (rule.from_contains)
    conds.push(tr('From contains "{from_contains}"', { from_contains: rule.from_contains }));
  if (rule.to_contains)
    conds.push(tr('To contains "{to_contains}"', { to_contains: rule.to_contains }));
  if (rule.subject_contains)
    conds.push(
      tr('Subject contains "{subject_contains}"', { subject_contains: rule.subject_contains }),
    );
  if (rule.has_attachment === true) conds.push(tr("has attachment"));
  if (rule.has_attachment === false) conds.push(tr("no attachment"));
  const acts: string[] = [];
  const tag = tags.find((t) => t.id === rule.tag_id);
  if (tag) acts.push(tr("tag {name}", { name: tag.name }));
  if (rule.mark_read) acts.push(tr("mark as read"));
  if (rule.move_to) acts.push(tr("move to {move_to}", { move_to: rule.move_to }));
  if (rule.link_project_id) {
    const project = projects.find((p) => p.id === rule.link_project_id);
    acts.push(tr("link to {value}", { value: project?.name ?? tr("an archived project") }));
  }
  return `${conds.join(rule.match === "any" ? tr(" or ") : tr(" and "))} → ${acts.length > 0 ? acts.join(", ") : tr("no action")}`;
}

export function RulesPanel({ accounts, tags }: RulesPanelProps) {
  const [rules, setRules] = useState<readonly MailRule[]>([]);
  const [load, setLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<MailRule | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<readonly PickerProject[]>([]);

  // The projects "ligar ao projeto" offers, and names in the summaries.
  useEffect(() => {
    let live = true;
    void safeAction(() => listPickerProjects()).then((r) => {
      if (live && r.ok) setProjects(r.projects);
    });
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const r = await safeAction(() => listMailRules());
    if (!r.ok) {
      setError(r.error.message);
      setLoad((l) => (l === "ready" ? l : "failed"));
      return;
    }
    setRules(r.rules);
    setLoad("ready");
  }, []);

  useEffect(() => {
    void (async () => {
      await refresh();
    })();
  }, [refresh]);

  const run = async (
    action: () => Promise<{ ok: boolean; error?: { message: string } }>,
    done?: string,
  ) => {
    setBusy(true);
    setError(null);
    setNote(null);
    const r = await safeAction(action);
    setBusy(false);
    if (!r.ok) {
      setError(("error" in r && r.error?.message) || tr("That did not work."));
      return false;
    }
    if (done) setNote(done);
    await refresh();
    return true;
  };

  const move = (index: number, delta: number) => {
    const next = [...rules];
    const a = next[index];
    const b = next[index + delta];
    if (!a || !b) return;
    next[index] = b;
    next[index + delta] = a;
    setRules(next);
    void run(() => reorderMailRules(next.map((r) => r.id)));
  };

  const accountLabel = (id: string | null) =>
    id === null ? tr("All accounts") : (accounts.find((a) => a.id === id)?.label ?? tr("Account"));

  return (
    <section aria-label={tr("Rules")} className="flex flex-col gap-3" data-testid="rules-panel">
      <p className="text-text-muted text-sm">
        {tr(
          "Rules run on new inbox mail when you open Mail and every 5 minutes. They can tag, mark as read, move and link to a project; they never forward, reply or delete.",
        )}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className={BUTTON_PRIMARY}
          disabled={busy}
          onClick={() => setEditing("new")}
        >
          {tr("New rule")}
        </button>
      </div>
      {note ? (
        <p role="status" className="text-teal text-sm">
          {note}
        </p>
      ) : null}
      {error && load === "ready" ? (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      ) : null}
      {editing !== null ? (
        <RuleForm
          rule={editing === "new" ? null : editing}
          accounts={accounts}
          tags={tags}
          projects={projects}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={async (input) => {
            const ok = await run(
              () => saveMailRule(editing === "new" ? null : editing.id, input),
              tr("Rule saved. It applies to new mail."),
            );
            if (ok) setEditing(null);
          }}
        />
      ) : null}
      {load === "loading" ? <Skeleton lines={3} label={tr("Loading rules")} /> : null}
      {load === "failed" ? (
        <ErrorState
          title={tr("Could not read the rules.")}
          description={error ?? tr("Try again.")}
          action={
            <button type="button" className={BUTTON} onClick={() => void refresh()}>
              {tr("Try again")}
            </button>
          }
        />
      ) : null}
      {load === "ready" && rules.length === 0 && editing === null ? (
        <EmptyState
          title={tr("No rules yet")}
          description={tr('For example: From contains "invoices@" → tag Invoices.')}
        />
      ) : null}
      <ol className="divide-border flex flex-col divide-y">
        {rules.map((rule, i) => (
          <li key={rule.id} className="flex flex-col gap-1 py-2" data-testid="rule-row">
            <div className="flex flex-wrap items-baseline gap-2">
              <span
                className={cx(
                  "font-medium",
                  rule.enabled ? "text-text" : "text-text-muted line-through",
                )}
              >
                {rule.name}
              </span>
              <span className="text-text-muted text-xs">{accountLabel(rule.account_id)}</span>
              {ruleHasAction(rule) ? null : (
                <span className="text-terracotta text-xs" data-testid="rule-no-action">
                  {tr("Off — no action")}
                </span>
              )}
            </div>
            <p className="text-text-muted text-sm">{ruleSummary(rule, tags, projects)}</p>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                className={ROW}
                disabled={busy}
                onClick={() => setEditing(rule)}
              >
                {tr("Edit")}
              </button>
              <button
                type="button"
                className={ROW}
                disabled={busy || (!rule.enabled && !ruleHasAction(rule))}
                title={
                  ruleHasAction(rule)
                    ? undefined
                    : tr("Edit the rule and give it an action to turn it on.")
                }
                onClick={() => void run(() => setMailRuleEnabled(rule.id, !rule.enabled))}
              >
                {rule.enabled ? tr("Turn off") : tr("Turn on")}
              </button>
              <button
                type="button"
                className={ROW}
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(tr("Apply this rule to the last 500 inbox messages?")))
                    return;
                  void (async () => {
                    setBusy(true);
                    setNote(null);
                    const r = await safeAction(() => applyMailRuleToExisting(rule.id));
                    setBusy(false);
                    if (!r.ok) setError(r.error.message);
                    else
                      setNote(
                        tr(
                          "Messages checked: {messages}. Tagged: {tagged}, marked as read: {read}, moved: {moved}{linked}{failed}.",
                          {
                            messages: r.counts.messages,
                            tagged: r.counts.tagged,
                            read: r.counts.read,
                            moved: r.counts.moved,
                            linked:
                              r.counts.linked > 0
                                ? tr(", linked to the project: {linked}", {
                                    linked: r.counts.linked,
                                  })
                                : "",
                            failed:
                              r.counts.failed > 0
                                ? tr(", failed: {failed}", { failed: r.counts.failed })
                                : "",
                          },
                        ),
                      );
                  })();
                }}
              >
                {tr("Apply to existing")}
              </button>
              <button
                type="button"
                className={ROW}
                disabled={busy || i === 0}
                onClick={() => move(i, -1)}
                aria-label={tr("Move {name} up", { name: rule.name })}
              >
                ↑
              </button>
              <button
                type="button"
                className={ROW}
                disabled={busy || i === rules.length - 1}
                onClick={() => move(i, 1)}
                aria-label={tr("Move {name} down", { name: rule.name })}
              >
                ↓
              </button>
              <button
                type="button"
                className={ROW}
                disabled={busy}
                onClick={() => {
                  if (window.confirm(tr('Delete the rule "{name}"?', { name: rule.name })))
                    void run(() => deleteMailRule(rule.id));
                }}
              >
                {tr("Delete")}
              </button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RuleForm({
  rule,
  accounts,
  tags,
  projects,
  busy,
  onSave,
  onCancel,
}: {
  readonly rule: MailRule | null;
  readonly accounts: readonly MailAccount[];
  readonly tags: readonly MailTag[];
  readonly projects: readonly PickerProject[];
  readonly busy: boolean;
  readonly onSave: (input: RuleInput) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(rule?.name ?? "");
  const [accountId, setAccountId] = useState<string>(rule?.account_id ?? "");
  const [match, setMatch] = useState<"all" | "any">((rule?.match as "all" | "any") ?? "all");
  const [from, setFrom] = useState(rule?.from_contains ?? "");
  const [to, setTo] = useState(rule?.to_contains ?? "");
  const [subject, setSubject] = useState(rule?.subject_contains ?? "");
  const [attachment, setAttachment] = useState<"" | "yes" | "no">(
    rule?.has_attachment === true ? "yes" : rule?.has_attachment === false ? "no" : "",
  );
  const [tagId, setTagId] = useState(rule?.tag_id ?? "");
  const [markRead, setMarkRead] = useState(rule?.mark_read ?? false);
  const [moveTo, setMoveTo] = useState(rule?.move_to ?? "");
  const [linkProject, setLinkProject] = useState(rule?.link_project_id ?? "");
  const [folders, setFolders] = useState<readonly MailboxInfo[]>([]);

  // Folders belong to one account: list them when one is chosen.
  useEffect(() => {
    if (accountId === "") return;
    let live = true;
    void safeAction(() => listMailboxesAction(accountId)).then((r) => {
      if (live && r.ok) setFolders(r.mailboxes.filter((m) => m.selectable && m.path !== "INBOX"));
    });
    return () => {
      live = false;
    };
  }, [accountId]);

  const field = (label: string, value: string, set: (v: string) => void, placeholder: string) => (
    <label className="flex flex-col gap-1">
      <span className={FIELD_LABEL}>{label}</span>
      <input
        className={FIELD}
        value={value}
        maxLength={200}
        placeholder={placeholder}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );

  return (
    <form
      aria-label={rule ? tr("Edit the rule {name}", { name: rule.name }) : tr("New rule")}
      className="border-border flex flex-col gap-3 rounded-control border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave({
          name,
          enabled: rule?.enabled ?? true,
          account_id: accountId === "" ? null : accountId,
          match,
          from_contains: from,
          to_contains: to,
          subject_contains: subject,
          has_attachment: attachment === "" ? null : attachment === "yes",
          tag_id: tagId === "" ? null : tagId,
          mark_read: markRead,
          move_to: accountId === "" || moveTo === "" ? null : moveTo,
          link_project_id: linkProject === "" ? null : linkProject,
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className={FIELD_LABEL}>{tr("Name")}</span>
          <input
            className={FIELD}
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={FIELD_LABEL}>{tr("Account")}</span>
          <select
            className={FIELD}
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              setMoveTo("");
              if (e.target.value === "") setFolders([]);
            }}
          >
            <option value="">{tr("All accounts")}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className={FIELD_LABEL}>{tr("When")}</legend>
        <div className="flex gap-3 text-sm">
          <label className="flex items-center gap-1">
            <input
              type="radio"
              name={`${id}-match`}
              checked={match === "all"}
              onChange={() => setMatch("all")}
            />
            {tr("all conditions")}
          </label>
          <label className="flex items-center gap-1">
            <input
              type="radio"
              name={`${id}-match`}
              checked={match === "any"}
              onChange={() => setMatch("any")}
            />
            {tr("any condition")}
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {field(tr("From contains"), from, setFrom, tr("invoices@ or @example.com"))}
          {field(tr("To contains"), to, setTo, "")}
          {field(tr("Subject contains"), subject, setSubject, tr("invoice"))}
        </div>
        <label className="flex flex-col gap-1 sm:w-1/3">
          <span className={FIELD_LABEL}>{tr("Attachments")}</span>
          <select
            className={FIELD}
            value={attachment}
            onChange={(e) => setAttachment(e.target.value as "" | "yes" | "no")}
          >
            <option value="">{tr("Any")}</option>
            <option value="yes">{tr("Has attachment")}</option>
            <option value="no">{tr("No attachment")}</option>
          </select>
        </label>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className={FIELD_LABEL}>{tr("Then")}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className={FIELD_LABEL}>{tr("Add tag")}</span>
            <select className={FIELD} value={tagId} onChange={(e) => setTagId(e.target.value)}>
              <option value="">—</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className={FIELD_LABEL}>{tr("Move to")}</span>
            <select
              className={FIELD}
              value={moveTo}
              disabled={accountId === ""}
              onChange={(e) => setMoveTo(e.target.value)}
              title={
                accountId === ""
                  ? tr("Choose an account: folders belong to each account.")
                  : undefined
              }
            >
              <option value="">
                {accountId === "" ? tr("Choose an account first") : tr("Do not move")}
              </option>
              {folders.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.path}
                </option>
              ))}
              {moveTo !== "" && !folders.some((f) => f.path === moveTo) ? (
                <option value={moveTo}>{moveTo}</option>
              ) : null}
            </select>
          </label>
        </div>
        <div className="sm:w-1/2">
          <ProjectPicker
            label={tr("Link to project", undefined, "field")}
            projects={projects}
            value={linkProject}
            onChange={setLinkProject}
            noneLabel="—"
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={markRead}
            onChange={(e) => setMarkRead(e.target.checked)}
          />
          {tr("Mark as read")}
        </label>
        {tags.length === 0 ? (
          <p className="text-text-muted text-xs">
            {tr("To tag, first create a tag while opening a message.")}
          </p>
        ) : null}
      </fieldset>

      <div className="flex gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {tr("Save")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}
