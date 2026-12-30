/**
 * The read-back of a gated tool (docs/02 §11.2 step 3, ADR-0029 D4 layer 1): fixed sentences in
 * the instance's language (`tr`) with its word tables (`lang/`), built from the PARSED arguments and the target's real names, so what the owner hears is what would
 * run. The model reads it aloud word for word. Missing target → `not_found`; a target that can no
 * longer be decided (an approval already decided, a request no longer pending, no prompt waiting)
 * → `conflict`.
 *
 * **Every value the action will write or decide is said in full** (security review):
 * nothing is cut and no placeholder ("a descrição") stands for a value. A read-back that would pass
 * the confirm row's 1000 characters is refused (`too_long`: the owner shortens it, or decides in the
 * app); a Hermes command longer than `SPOKEN_COMMAND_MAX` is never decided by voice.
 */
import { tr } from "@/i18n/voice";
import { createHash } from "node:crypto";

import { taskCreator } from "@/lib/tasks/creator";

import { callLanguage } from "../lang";
import type { CallStore, HandoffPrompt, HandoffRow, TaskRef } from "../store";
import { spokenTime } from "../time";

import type { ToolArgs, ToolName } from "./registry";

export const READBACK_MAX = 1000;

/** A Hermes command longer than this is not read aloud, so it is never decided by voice. */
export const SPOKEN_COMMAND_MAX = 200;

export type ReadbackResult =
  | {
      readonly ok: true;
      readonly text: string;
      /**
       * What the heard read-back must contain, word for word (heard.ts): the verb and its polarity
       * and every value that decides what runs (status, scope, minutes, agent, project, people,
       * emails, accounts, times). The rest is held to the content share.
       */
      readonly mandatory: readonly string[];
      /** A command not decidable by voice: the confirm requires the on-screen tap. */
      readonly tapOnly?: boolean;
      /** Tap-only commands: the exact command, for a preformatted block on the confirm panel. */
      readonly command?: string;
    }
  | {
      readonly ok: false;
      readonly code:
        | "not_found"
        | "conflict"
        | "too_long"
        | "command_too_long"
        | "brief_too_long"
        | "colleague_text";
    };

/**
 * Quoted, on one line, in full: never cut (the read-back says exactly what will be written). The
 * language's own quote marks inside the value become plain ones: `heard.ts` holds every word
 * between the marks to account, so a title must not be able to close them early.
 */
export function quote(value: string): string {
  const [open, close] = callLanguage().quotes;
  return `${open}${value
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replaceAll(open, '"')
    .replaceAll(close, '"')
    .replace(/\s+/g, " ")
    .trim()}${close}`;
}

/** Shell metacharacters: a command with any of them is never decided by voice (security review). */
const SHELL_META = /[|;&<>$`()\n\r]/;

/** A command the owner can decide by voice: short enough to say in full, no shell metacharacters. */
export function commandSpeakable(command: string): boolean {
  return command.length <= SPOKEN_COMMAND_MAX && !SHELL_META.test(command);
}

/**
 * What a decision on a Hermes command prompt is bound to: the exact command, its request id and
 * when it was raised. The route adds it to the confirmed arguments at issue and recomputes it from
 * the prompt row at spend, so a prompt that changed meanwhile is `confirm_mismatch`.
 */
export function promptBinding(
  prompt: Pick<HandoffPrompt, "command" | "request_id" | "raised_at">,
): string {
  return createHash("sha256")
    .update(`${prompt.command}\n${prompt.request_id ?? ""}\n${prompt.raised_at}`)
    .digest("hex");
}

function when(value: string, now: Date): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? callLanguage().onDate(value) : spokenTime(value, now);
}

const minutesText = (minutes: number): string =>
  minutes === 1 ? tr("1 minute") : tr("{minutes} minutes", { minutes });

/** The verb that opens a read-back, with its polarity ("Não deixo" keeps the "não"). */
function verbOf(text: string): string {
  return callLanguage().openingVerb.exec(text.trim())?.[1] ?? "";
}

const ok = (text: string, ...mandatory: (string | null | undefined | false)[]): ReadbackResult => {
  const full = text.endsWith("?") ? text : tr("{text} Do you confirm?", { text });
  // Never cut: too long to read back means it is not confirmed by voice.
  if (full.length > READBACK_MAX) return { ok: false, code: "too_long" };
  const required = [verbOf(full), ...mandatory].filter(
    (m): m is string => typeof m === "string" && m.trim() !== "",
  );
  return { ok: true, text: full, mandatory: required };
};
const NOT_FOUND: ReadbackResult = { ok: false, code: "not_found" };
const CONFLICT: ReadbackResult = { ok: false, code: "conflict" };
const said = (label: string, value: string | null | undefined): string | null =>
  value === undefined
    ? null
    : value === null || value === ""
      ? tr("no {label}", { label })
      : `${label} ${quote(value)}`;

export interface ReadbackContext {
  readonly store: CallStore;
  readonly callId: string;
  readonly now: Date;
}

async function projectName(
  ctx: ReadbackContext,
  ref: string | null | undefined,
): Promise<string | null | undefined> {
  if (ref === undefined) return undefined;
  if (ref === null) return null;
  const project = await ctx.store.lookups.project(ref);
  return project === null ? undefined : project.name;
}

async function taskTitle(ctx: ReadbackContext, id: string): Promise<string | null> {
  const task = await ctx.store.lookups.task(id);
  return task === null ? null : task.title;
}

/** The hand-off of THIS call whose run waits on a command prompt. */
export async function waitingPrompt(
  ctx: ReadbackContext,
  handoffId: string,
): Promise<{ handoff: HandoffRow } | "not_found" | "conflict"> {
  const handoff = await ctx.store.getHandoff(handoffId);
  if (handoff === null || handoff.call_id !== ctx.callId) return "not_found";
  if (handoff.status !== "running" || handoff.prompt === null || handoff.prompt.choice !== null)
    return "conflict";
  if (handoff.hermes_run_id === null) return "conflict";
  return { handoff };
}

/**
 * What a worker gets when the owner gives no instructions: the task's own text, which a webhook, a
 * guest or another agent may have written (docs/02 §6.1). It is read back in full, with where the
 * task came from, and bound to the confirm (`briefBinding`), so it cannot change in between.
 */
export function workerBrief(
  task: Pick<TaskRef, "description" | "origin" | "source">,
): { readonly text: string; readonly from: string | null } | null {
  const text = task.description?.trim() ?? "";
  if (text === "") return null;
  if (task.origin === undefined || task.origin === "ui") return { text, from: null };
  return { text, from: taskCreator({ origin: task.origin, source: task.source ?? null }).label };
}

/** What a delegation without instructions is bound to: the exact text the worker will get. */
export function briefBinding(task: Pick<TaskRef, "description">): string {
  return createHash("sha256")
    .update(task.description ?? "")
    .digest("hex");
}

export async function buildReadback(
  name: ToolName,
  rawArgs: unknown,
  ctx: ReadbackContext,
): Promise<ReadbackResult> {
  const { now } = ctx;
  const words = callLanguage();
  switch (name) {
    case "criar_tarefa": {
      const a = rawArgs as ToolArgs<"criar_tarefa">;
      const project = await projectName(ctx, a.projeto);
      if (a.projeto !== undefined && project === undefined) return NOT_FOUND;
      if (a.responsavel !== undefined && !(await ctx.store.lookups.agentExists(a.responsavel)))
        return NOT_FOUND;
      return ok(
        tr("Create the task {titulo} {value}{value2}{value3}{value4}{value5}.", {
          titulo: quote(a.titulo),
          value: project ? tr("in {project}", { project }) : tr("in the inbox"),
          value2: a.prazo ? tr(", due {prazo}", { prazo: spokenTime(a.prazo, now) }) : "",
          value3:
            a.prioridade !== "medium"
              ? tr(", priority {value}", { value: words.priority[a.prioridade] })
              : "",
          value4: a.responsavel
            ? tr(", assigned to {responsavel}", { responsavel: a.responsavel })
            : "",
          value5: a.descricao
            ? tr(", with the description {descricao}", { descricao: quote(a.descricao) })
            : "",
        }),
        project ?? tr("inbox"),
        a.prazo ? spokenTime(a.prazo, now) : null,
        a.prioridade !== "medium" ? words.priority[a.prioridade] : null,
        a.responsavel,
      );
    }
    case "atualizar_tarefa": {
      const a = rawArgs as ToolArgs<"atualizar_tarefa">;
      const title = await taskTitle(ctx, a.tarefa_id);
      if (title === null) return NOT_FOUND;
      const project = await projectName(ctx, a.projeto);
      if (a.projeto !== undefined && a.projeto !== null && project === undefined) return NOT_FOUND;
      if (
        a.responsavel !== undefined &&
        a.responsavel !== null &&
        !(await ctx.store.lookups.agentExists(a.responsavel))
      )
        return NOT_FOUND;
      const parts = [
        a.titulo !== undefined ? tr("title to {titulo}", { titulo: quote(a.titulo) }) : null,
        said(tr("description"), a.descricao),
        a.projeto === null ? tr("to the inbox") : project ? tr("to {project}", { project }) : null,
        a.responsavel === null
          ? tr("no assignee")
          : a.responsavel
            ? tr("assignee {responsavel}", { responsavel: a.responsavel })
            : null,
        a.prioridade ? tr("priority {value}", { value: words.priority[a.prioridade] }) : null,
      ].filter((p): p is string => p !== null);
      return ok(
        tr("Update the task {title}: {value}.", { title: quote(title), value: parts.join(", ") }),
        ...parts,
      );
    }
    case "mudar_estado": {
      const a = rawArgs as ToolArgs<"mudar_estado">;
      const title = await taskTitle(ctx, a.tarefa_id);
      if (title === null) return NOT_FOUND;
      return ok(
        tr("Mark the task {title} as {value}.", {
          title: quote(title),
          value: words.status[a.estado],
        }),
        words.status[a.estado],
      );
    }
    case "adiar_tarefa": {
      const a = rawArgs as ToolArgs<"adiar_tarefa">;
      const title = await taskTitle(ctx, a.tarefa_id);
      if (title === null) return NOT_FOUND;
      return ok(
        a.prazo === null
          ? tr("Remove the deadline from the task {title}.", { title: quote(title) })
          : tr("Change the deadline of the task {title} to {prazo}.", {
              title: quote(title),
              prazo: spokenTime(a.prazo, now),
            }),
        a.prazo === null ? tr("remove the deadline") : spokenTime(a.prazo, now),
      );
    }
    case "comentar_tarefa": {
      const a = rawArgs as ToolArgs<"comentar_tarefa">;
      const title = await taskTitle(ctx, a.tarefa_id);
      if (title === null) return NOT_FOUND;
      return ok(
        tr("Comment on the task {title}: {nota}.", { title: quote(title), nota: quote(a.nota) }),
      );
    }
    case "resultado_da_tarefa": {
      const a = rawArgs as ToolArgs<"resultado_da_tarefa">;
      const title = await taskTitle(ctx, a.tarefa_id);
      if (title === null) return NOT_FOUND;
      return ok(
        tr("Record the result of the task {title}: {resultado}.", {
          title: quote(title),
          resultado: quote(a.resultado),
        }),
      );
    }
    case "delegar_tarefa": {
      const a = rawArgs as ToolArgs<"delegar_tarefa">;
      const task = await ctx.store.lookups.task(a.tarefa_id);
      if (task === null) return NOT_FOUND;
      if (!(await ctx.store.lookups.agentExists(a.agente))) return NOT_FOUND;
      // The hand-off itself refuses it (`delegateToHermes`); said before the owner is asked to confirm.
      if (task.colleague === true) return { ok: false, code: "colleague_text" };
      const brief = a.instrucoes ? null : workerBrief(task);
      const tail = a.instrucoes
        ? tr(", with the instructions {instrucoes}", { instrucoes: quote(a.instrucoes) })
        : brief === null
          ? ""
          : brief.from === null
            ? tr(", with the text of the task: {text}", { text: quote(brief.text) })
            : tr(", with the text of the task, which came from {from}: {text}", {
                from: brief.from,
                text: quote(brief.text),
              });
      const result = ok(
        tr("Delegate the task {title} to the agent {agente}{value}. This starts an agent.", {
          title: quote(task.title),
          agente: a.agente,
          value: tail,
        }),
        a.agente,
        brief?.from,
      );
      return !result.ok && brief !== null ? { ok: false, code: "brief_too_long" } : result;
    }
    case "nota_de_projeto": {
      const a = rawArgs as ToolArgs<"nota_de_projeto">;
      const project = await projectName(ctx, a.projeto);
      if (!project) return NOT_FOUND;
      return ok(
        tr("Write {value} in {project}: {texto}.", {
          value: words.noteCategory[a.categoria ?? "note"],
          project,
          texto: quote(a.texto),
        }),
        words.noteCategory[a.categoria ?? "note"],
        project,
      );
    }
    case "criar_evento": {
      const a = rawArgs as ToolArgs<"criar_evento">;
      const task = a.tarefa_id !== undefined ? await taskTitle(ctx, a.tarefa_id) : undefined;
      if (task === null) return NOT_FOUND;
      const project = a.projeto_id !== undefined ? await projectName(ctx, a.projeto_id) : undefined;
      if (a.projeto_id !== undefined && !project) return NOT_FOUND;
      const parts = [
        a.dia_inteiro
          ? tr("all day, from {inicio} to {fim}", {
              inicio: when(a.inicio, now),
              fim: when(a.fim, now),
            })
          : tr("{inicio} until {fim}", { inicio: when(a.inicio, now), fim: when(a.fim, now) }),
        a.local ? tr("at {place}", { place: quote(a.local) }) : null,
        a.lembrete_min !== undefined
          ? tr("reminder {minutes} before", { minutes: minutesText(a.lembrete_min) })
          : null,
        project ? tr("in the project {project}", { project }) : null,
        task ? tr("linked to the task {task}", { task: quote(task) }) : null,
        a.descricao
          ? tr("with the description {descricao}", { descricao: quote(a.descricao) })
          : null,
      ].filter((p): p is string => p !== null);
      return ok(
        tr("Schedule the event {titulo}, {value}. This sends an email invite.", {
          titulo: quote(a.titulo),
          value: parts.join(", "),
        }),
        ...parts,
      );
    }
    case "alterar_evento": {
      const a = rawArgs as ToolArgs<"alterar_evento">;
      const event = await ctx.store.lookups.event(a.evento_id);
      if (event === null) return NOT_FOUND;
      if (event.status === "cancelled") return CONFLICT;
      const projectNameOf = a.projeto_id ? await projectName(ctx, a.projeto_id) : undefined;
      if (a.projeto_id && !projectNameOf) return NOT_FOUND;
      const linkedTask = a.tarefa_id ? await taskTitle(ctx, a.tarefa_id) : undefined;
      if (a.tarefa_id && linkedTask === null) return NOT_FOUND;
      const parts = [
        a.titulo !== undefined ? tr("title to {titulo}", { titulo: quote(a.titulo) }) : null,
        a.inicio !== undefined ? tr("start {inicio}", { inicio: when(a.inicio, now) }) : null,
        a.fim !== undefined ? tr("end {fim}", { fim: when(a.fim, now) }) : null,
        a.dia_inteiro !== undefined ? (a.dia_inteiro ? tr("all day") : tr("with set times")) : null,
        said(tr("location"), a.local),
        said(tr("description"), a.descricao),
        a.lembrete_min === null
          ? tr("no reminder")
          : a.lembrete_min !== undefined
            ? tr("reminder {minutes} before", { minutes: minutesText(a.lembrete_min) })
            : null,
        a.projeto_id === null
          ? tr("no project")
          : a.projeto_id !== undefined
            ? tr("project {project}", { project: projectNameOf })
            : null,
        a.tarefa_id === null
          ? tr("no linked task")
          : a.tarefa_id !== undefined
            ? tr("linked to the task {value}", { value: quote(linkedTask ?? "") })
            : null,
      ].filter((p): p is string => p !== null);
      return ok(
        tr("Update the event {title}: {value}. It may send an updated invite by email.", {
          title: quote(event.title),
          value: parts.join(", "),
        }),
        ...parts,
      );
    }
    case "cancelar_evento": {
      const a = rawArgs as ToolArgs<"cancelar_evento">;
      const event = await ctx.store.lookups.event(a.evento_id);
      if (event === null) return NOT_FOUND;
      if (event.status === "cancelled") return CONFLICT;
      return ok(
        tr(
          "Cancel the event {title}, {starts_at}. This sends a cancellation email to the guests.",
          { title: quote(event.title), starts_at: when(event.starts_at, now) },
        ),
        when(event.starts_at, now),
      );
    }
    case "registar_conversa": {
      const a = rawArgs as ToolArgs<"registar_conversa">;
      const names: string[] = [];
      for (const id of a.contact_ids) {
        const contact = await ctx.store.lookups.contact(id);
        if (contact === null) return NOT_FOUND;
        names.push(contact.name);
      }
      const project = await projectName(ctx, a.project);
      if (a.project !== undefined && project === undefined) return NOT_FOUND;
      const s = a.ai_summary;
      const parts = [
        a.direction !== undefined ? words.direction[a.direction] : null,
        a.occurred_at !== undefined ? spokenTime(a.occurred_at, now) : null,
        a.duration_min !== undefined ? minutesText(a.duration_min) : null,
        a.outcome !== undefined
          ? tr("outcome {outcome}", { outcome: words.callOutcome(a.outcome) })
          : null,
        project ? tr("in {project}", { project }) : null,
        a.subject !== undefined
          ? tr("with the title {subject}", { subject: quote(a.subject) })
          : null,
        tr("subject {assunto}", { assunto: quote(s.assunto) }),
        tr("what was discussed {o_que_se_falou}", { o_que_se_falou: quote(s.o_que_se_falou) }),
        s.decisoes !== undefined
          ? tr("decisions {decisoes}", { decisoes: quote(s.decisoes) })
          : null,
        s.proximo_passo !== undefined
          ? tr("next step {proximo_passo}", { proximo_passo: quote(s.proximo_passo) })
          : null,
        a.next_step !== undefined
          ? tr("follow-up {next_step}{value}", {
              next_step: quote(a.next_step),
              value: a.next_step_due
                ? tr(" by {next_step_due}", { next_step_due: words.date(a.next_step_due) })
                : "",
            })
          : null,
        a.follow_up === "create"
          ? tr("and create the follow-up task now")
          : a.follow_up === "none"
            ? tr("no follow-up")
            : tr("and suggest a follow-up"),
      ].filter((p): p is string => p !== null);
      const origin =
        a.from_transcript === true ? tr("from the call transcript") : tr("from what you told me");
      return ok(
        tr("Log {value} with {value2}, {origin}: {value3}.", {
          value: words.interactionKind[a.kind],
          value2: names.join(", "),
          origin,
          value3: parts.join("; "),
        }),
        words.interactionKind[a.kind],
        ...names,
        origin,
        ...parts,
      );
    }
    case "criar_seguimento": {
      const a = rawArgs as ToolArgs<"criar_seguimento">;
      const conversation = await ctx.store.lookups.interaction(a.conversa_id);
      if (conversation === null) return NOT_FOUND;
      return ok(
        tr("Create the follow-up task for the conversation {value}{value2}{value3}.", {
          value: quote(conversation.subject ?? tr("no subject")),
          value2: a.titulo ? `: ${quote(a.titulo)}` : "",
          value3: [
            a.prazo ? tr(", due {prazo}", { prazo: spokenTime(a.prazo, now) }) : "",
            a.prioridade ? tr(", priority {value}", { value: words.priority[a.prioridade] }) : "",
          ].join(""),
        }),
        a.prazo ? spokenTime(a.prazo, now) : null,
        a.prioridade ? words.priority[a.prioridade] : null,
      );
    }
    case "criar_contacto": {
      const a = rawArgs as ToolArgs<"criar_contacto">;
      const orgName =
        a.organizacao_id !== undefined
          ? await ctx.store.lookups.organization(a.organizacao_id)
          : undefined;
      if (orgName === null) return NOT_FOUND;
      const organization = a.organizacao || orgName;
      const parts = [
        a.cargo ? tr("job title {cargo}", { cargo: quote(a.cargo) }) : null,
        organization ? tr("from {organization}", { organization: quote(organization) }) : null,
        a.telefones?.length ? tr("phone {value}", { value: words.list(a.telefones) }) : null,
        a.emails?.length ? tr("email {value}", { value: words.list(a.emails) }) : null,
        a.nota ? tr("with the note {nota}", { nota: quote(a.nota) }) : null,
      ].filter((p): p is string => p !== null);
      return ok(
        a.telefone_partilhado
          ? tr("Add the contact {nome}{value}, even with another person's phone number.", {
              nome: quote(a.nome),
              value: parts.length > 0 ? `, ${parts.join(", ")}` : "",
            })
          : tr("Add the contact {nome}{value}.", {
              nome: quote(a.nome),
              value: parts.length > 0 ? `, ${parts.join(", ")}` : "",
            }),
        ...parts,
        a.telefone_partilhado ? tr("another person's phone number") : null,
      );
    }
    case "editar_contacto": {
      const a = rawArgs as ToolArgs<"editar_contacto">;
      const contact = await ctx.store.lookups.contact(a.contacto_id);
      if (contact === null) return NOT_FOUND;
      const orgName = a.organizacao_id
        ? await ctx.store.lookups.organization(a.organizacao_id)
        : undefined;
      if (orgName === null) return NOT_FOUND;
      const parts = [
        a.nome !== undefined ? tr("name to {nome}", { nome: quote(a.nome) }) : null,
        said(tr("job title"), a.cargo),
        a.organizacao
          ? tr("organization {organizacao}", { organizacao: quote(a.organizacao) })
          : null,
        a.organizacao_id === null
          ? tr("no organization")
          : orgName
            ? tr("organization {orgName}", { orgName: quote(orgName) })
            : null,
        a.juntar_emails?.length
          ? tr("add the email {value}", { value: words.list(a.juntar_emails) })
          : null,
        a.tirar_emails?.length
          ? tr("remove the email {value}", { value: words.list(a.tirar_emails) })
          : null,
        a.juntar_telefones?.length
          ? tr("add the phone number {value}", { value: words.list(a.juntar_telefones) })
          : null,
        a.tirar_telefones?.length
          ? tr("remove the phone number {value}", { value: words.list(a.tirar_telefones) })
          : null,
        a.nota ? tr("add the note {nota}", { nota: quote(a.nota) }) : null,
      ].filter((p): p is string => p !== null);
      return ok(
        a.telefone_partilhado
          ? tr("Update the contact {name}: {value}, even with another person's phone number.", {
              name: quote(contact.name),
              value: parts.join(", "),
            })
          : tr("Update the contact {name}: {value}.", {
              name: quote(contact.name),
              value: parts.join(", "),
            }),
        ...parts,
        a.telefone_partilhado ? tr("another person's phone number") : null,
      );
    }
    case "decidir_aprovacao": {
      const a = rawArgs as ToolArgs<"decidir_aprovacao">;
      const approval = await ctx.store.lookups.approval(a.aprovacao_id);
      if (approval === null) return NOT_FOUND;
      if (approval.decision !== "pending") return CONFLICT;
      const who = approval.asked_by ?? approval.project_name ?? tr("an agent");
      const verb =
        a.decisao === "approved"
          ? tr("Approve")
          : a.decisao === "rejected"
            ? tr("Reject")
            : tr("Reply to");
      return ok(
        tr("{verb} the request from {who}{value}: {question}{value2}.", {
          verb,
          who,
          value:
            approval.project_name && approval.asked_by
              ? tr(" in {project}", { project: approval.project_name })
              : "",
          question: quote(approval.question),
          value2: a.resposta
            ? tr(", with the reply {resposta}", { resposta: quote(a.resposta) })
            : "",
        }),
        who,
        approval.asked_by ? approval.project_name : null,
      );
    }
    case "decidir_pedido_correio": {
      const a = rawArgs as ToolArgs<"decidir_pedido_correio">;
      const grant = await ctx.store.lookups.mailGrant(a.pedido_id);
      if (grant === null) return NOT_FOUND;
      if (
        grant.status !== "pending" ||
        (grant.pending_until !== null && Date.parse(grant.pending_until) <= now.getTime())
      )
        return CONFLICT;
      const accounts = grant.accounts.length > 0 ? grant.accounts.join(", ") : tr("one account");
      if (a.decisao === "recusar") {
        return ok(
          tr("Reject Atlas's request to read the mail of {accounts}.", { accounts }),
          accounts,
        );
      }
      const scope =
        (a.ambito ?? grant.scope) === "content" ? tr("the content") : tr("only the headers");
      const minutes = a.minutos ?? grant.minutes;
      return ok(
        tr("Allow Atlas to read {scope} of {accounts}, for {minutes}.", {
          scope,
          accounts,
          minutes: minutesText(minutes),
        }),
        scope,
        accounts,
        minutesText(minutes),
      );
    }
    case "decidir_comando_atlas": {
      const a = rawArgs as ToolArgs<"decidir_comando_atlas">;
      const found = await waitingPrompt(ctx, a.handoff_id);
      if (found === "not_found") return NOT_FOUND;
      if (found === "conflict") return CONFLICT;
      const prompt = found.handoff.prompt!;
      // A command with control or format characters (a newline, a tab, a bidi override, any space
      // but the plain one) is not decided in the call at all: "decide na app".
      if (/[\p{Cc}\p{Cf}]|[^\S ]/u.test(prompt.command))
        return { ok: false, code: "command_too_long" };
      // Not decided in the call either: a command cut upstream (Hermes event, or our storage), one
      // longer than a read-back can hold, or one the quoting would change (runs of spaces, edges).
      if (
        prompt.truncated === true ||
        prompt.command.trim() === "" ||
        prompt.command.length > READBACK_MAX ||
        prompt.command !== prompt.command.replace(/ {2,}/g, " ").trim()
      ) {
        return { ok: false, code: "command_too_long" };
      }
      // Said in full; a command that is long or has shell metacharacters is shown on the call view
      // (exactly, in `command`) and decided only by the "Confirmar" tap (or in the app).
      const verb = a.escolha === "once" ? tr("Allow") : tr("Do not allow");
      if (!commandSpeakable(prompt.command)) {
        const text = tr(
          "This command can only be decided on screen: {value} Atlas to run {command}. {Owner} taps Confirm, or decides in the app?",
          { value: verb.toLowerCase(), command: quote(prompt.command) },
        );
        return text.length > READBACK_MAX
          ? { ok: false, code: "command_too_long" }
          : { ok: true, text, mandatory: [verb], tapOnly: true, command: prompt.command };
      }
      const why =
        prompt.description && prompt.description.length <= SPOKEN_COMMAND_MAX
          ? tr(", for {description}", { description: quote(prompt.description) })
          : "";
      return ok(
        tr("{verb} Atlas to run the command {command}{why}.", {
          verb,
          command: quote(prompt.command),
          why,
        }),
      );
    }
    case "perguntar_ao_atlas": {
      const a = rawArgs as ToolArgs<"perguntar_ao_atlas">;
      return ok(tr("Ask Atlas: {pedido}.", { pedido: quote(a.pedido) }));
    }
    default:
      return NOT_FOUND;
  }
}
