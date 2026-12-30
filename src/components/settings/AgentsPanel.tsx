"use client";

/**
 * Settings, Agents: who works here besides the owner. An agent added here can be given tasks,
 * delegated to and named in a mandate. `#agents` is the link the empty states use.
 */
import { tr } from "@/i18n/pages";
import { useId, useState, useTransition } from "react";

import { createAgent, setAgentActive, updateAgent, type CreateAgentInput } from "@/actions/agents";
import type { ActionResult } from "@/actions/projects";
import type { AgentRow } from "@/app/(app)/(admin)/settings/data";
import { useToast } from "@/components/shell/Toaster";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, FIELD, FIELD_LABEL } from "@/components/ui";
import { AGENT_SLUG_MAX, agentSlugFrom, isBuiltInAgent } from "@/lib/agents/slug";
import { safeAction } from "@/lib/safe-action";

const KIND_LABEL = { ai: tr("AI agent"), human: tr("Person") } as const;

/** One write at a time, with its error next to the form and a toast when it worked. */
function useWrite() {
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const run = (write: () => Promise<ActionResult>, done: string, after?: () => void): void => {
    setError(null);
    startTransition(async () => {
      const result = await write();
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      toast.success(done);
      after?.();
    });
  };
  return { error, pending, run, reset: () => setError(null) };
}

function WriteError({ message }: { readonly message: string | null }) {
  return message === null ? null : (
    <p role="alert" className="text-terracotta text-sm">
      {message}
    </p>
  );
}

function AgentItem({ agent }: { readonly agent: AgentRow }) {
  const ids = useId();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(agent.name);
  const [profile, setProfile] = useState(agent.hermes_profile ?? "");
  const write = useWrite();

  const startEditing = (): void => {
    setName(agent.name);
    setProfile(agent.hermes_profile ?? "");
    write.reset();
    setEditing(true);
  };

  if (editing) {
    return (
      <li className="py-3">
        <form
          className="space-y-3"
          aria-label={tr("Edit {name}", { name: agent.name })}
          onSubmit={(event) => {
            event.preventDefault();
            write.run(
              () => safeAction(() => updateAgent({ id: agent.id, name, hermesProfile: profile })),
              tr("Agent saved."),
              () => setEditing(false),
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={FIELD_LABEL} htmlFor={`${ids}-name`}>
                {tr("Name")}
              </label>
              <input
                id={`${ids}-name`}
                className={FIELD}
                value={name}
                maxLength={80}
                required
                autoFocus
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            {agent.kind === "ai" ? (
              <div>
                <label className={FIELD_LABEL} htmlFor={`${ids}-profile`}>
                  {tr("Hermes profile (optional)")}
                </label>
                <input
                  id={`${ids}-profile`}
                  className={FIELD}
                  value={profile}
                  maxLength={64}
                  onChange={(event) => setProfile(event.target.value)}
                />
              </div>
            ) : null}
          </div>
          <WriteError message={write.error} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={BUTTON_PRIMARY} disabled={write.pending}>
              {write.pending ? tr("Saving…") : tr("Save")}
            </button>
            <button
              type="button"
              className={BUTTON}
              disabled={write.pending}
              onClick={() => setEditing(false)}
            >
              {tr("Cancel")}
            </button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className="py-3" data-testid="agent-row" data-active={agent.active}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className={agent.active ? "text-text text-sm font-medium" : "text-text-muted text-sm"}>
            {agent.name}
            {agent.active ? null : <span>{tr(" (inactive)")}</span>}
          </p>
          <p className="text-text-muted text-xs">
            <span className="font-mono">{agent.slug}</span>
            {" · "}
            {KIND_LABEL[agent.kind]}
            {agent.hermes_profile === null ? null : (
              <>
                {" · "}
                {tr("Hermes profile {profile}", { profile: agent.hermes_profile })}
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BUTTON_QUIET}
            aria-label={tr("Edit {name}", { name: agent.name })}
            onClick={startEditing}
          >
            {tr("Edit")}
          </button>
          {isBuiltInAgent(agent.slug) ? null : (
            <button
              type="button"
              className={BUTTON_QUIET}
              disabled={write.pending}
              aria-label={
                agent.active
                  ? tr("Deactivate {name}", { name: agent.name })
                  : tr("Activate {name}", { name: agent.name })
              }
              onClick={() =>
                write.run(
                  () => safeAction(() => setAgentActive(agent.id, !agent.active)),
                  agent.active ? tr("Agent deactivated.") : tr("Agent activated."),
                )
              }
            >
              {agent.active ? tr("Deactivate") : tr("Activate")}
            </button>
          )}
        </div>
      </div>
      <WriteError message={write.error} />
    </li>
  );
}

const EMPTY: CreateAgentInput = { name: "", slug: "", kind: "ai", hermesProfile: "" };

function AddAgentForm() {
  const ids = useId();
  const [values, setValues] = useState<CreateAgentInput>(EMPTY);
  const write = useWrite();
  const patch = (change: Partial<CreateAgentInput>): void =>
    setValues((current) => ({ ...current, ...change }));

  return (
    <form
      className="border-border mt-4 space-y-3 border-t pt-6"
      aria-labelledby={`${ids}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        write.run(
          () => safeAction(() => createAgent(values)),
          tr("Agent added."),
          () => setValues(EMPTY),
        );
      }}
    >
      <h3 id={`${ids}-title`} className="text-text text-sm font-semibold">
        {tr("Add an agent")}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-name`}>
            {tr("Name")}
          </label>
          <input
            id={`${ids}-name`}
            className={FIELD}
            value={values.name}
            maxLength={80}
            required
            onChange={(event) => patch({ name: event.target.value })}
          />
        </div>
        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-kind`}>
            {tr("Kind")}
          </label>
          <select
            id={`${ids}-kind`}
            className={FIELD}
            value={values.kind}
            onChange={(event) => patch({ kind: event.target.value === "human" ? "human" : "ai" })}
          >
            <option value="ai">{KIND_LABEL.ai}</option>
            <option value="human">{KIND_LABEL.human}</option>
          </select>
        </div>
        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-slug`}>
            {tr("Slug (optional)")}
          </label>
          <input
            id={`${ids}-slug`}
            className={FIELD}
            value={values.slug}
            maxLength={AGENT_SLUG_MAX}
            placeholder={agentSlugFrom(values.name)}
            aria-describedby={`${ids}-slug-hint`}
            onChange={(event) => patch({ slug: event.target.value })}
          />
          <p id={`${ids}-slug-hint`} className="text-text-muted mt-1 text-xs">
            {tr("The name keys and the API use. It cannot be changed later.")}
          </p>
        </div>
        {values.kind === "ai" ? (
          <div>
            <label className={FIELD_LABEL} htmlFor={`${ids}-profile`}>
              {tr("Hermes profile (optional)")}
            </label>
            <input
              id={`${ids}-profile`}
              className={FIELD}
              value={values.hermesProfile}
              maxLength={64}
              aria-describedby={`${ids}-profile-hint`}
              onChange={(event) => patch({ hermesProfile: event.target.value })}
            />
            <p id={`${ids}-profile-hint`} className="text-text-muted mt-1 text-xs">
              {tr(
                "Only to delegate tasks to a Hermes agent host. Mandates and MCP work without it.",
              )}
            </p>
          </div>
        ) : null}
      </div>
      <WriteError message={write.error} />
      <button type="submit" className={BUTTON_PRIMARY} disabled={write.pending}>
        {write.pending ? tr("Adding…") : tr("Add agent")}
      </button>
    </form>
  );
}

export function AgentsPanel({ agents }: { readonly agents: readonly AgentRow[] }) {
  return (
    <section id="agents" className="panel rounded-panel scroll-mt-24 p-4 sm:p-6">
      <h2 className="text-text text-base font-semibold">{tr("Agents")}</h2>
      <p className="text-text-muted mt-1 max-w-prose text-sm">
        {tr(
          "Who you can assign tasks to and create mandates for. An inactive agent leaves those lists and gets no new keys; the keys it already has are revoked in Sentinel.",
        )}
      </p>
      {agents.length === 0 ? (
        <p className="text-text-muted mt-4 text-sm">
          {tr("No agents yet. Add the first one below.")}
        </p>
      ) : (
        <ul className="divide-border mt-3 divide-y">
          {agents.map((agent) => (
            <AgentItem key={agent.id} agent={agent} />
          ))}
        </ul>
      )}
      <AddAgentForm />
    </section>
  );
}
