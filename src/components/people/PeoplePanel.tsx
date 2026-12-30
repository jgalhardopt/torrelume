"use client";

/**
 * People and departments (ADR-0032 D3, D4, D9, D10): let somebody in, give them access, end it. A person
 * sees nothing until they are given something, and each right says where it comes from.
 */
import { tr } from "@/i18n/people";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";

import {
  deleteTeam,
  invitePerson,
  removePerson,
  saveTeam,
  setTeamMember,
  type Former,
} from "@/actions/people";
import { useToast } from "@/components/shell/Toaster";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  Chip,
  cx,
  EmptyState,
  FIELD,
  FIELD_LABEL,
  SectionLabel,
} from "@/components/ui";
import { dayMonthYear } from "@/lib/calendar/view";
import {
  grantsOf,
  type Department,
  type Directory,
  type DirectoryPerson,
  type Grant,
} from "@/lib/people/directory";
import { isReleased } from "@/lib/people/released";
import { safeAction } from "@/lib/safe-action";
import { GrantForm } from "./GrantForm";
import { GrantList } from "./GrantList";
import { describeLevels } from "./labels";

const PANEL = "panel rounded-panel p-4 sm:p-6";

export function PeoplePanel({ directory }: { readonly directory: Directory }) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const active = directory.people.filter((person) => person.closedAt === null);
  const gone = directory.people.filter((person) => person.closedAt !== null);
  const [inviting, setInviting] = useState(active.length === 0);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <>
      <section className={PANEL} data-testid="people-panel">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-text text-base font-semibold">
            {tr("People ({count})", { count: active.length })}
          </h2>
          {inviting ? null : (
            <button type="button" className={BUTTON_PRIMARY} onClick={() => setInviting(true)}>
              {tr("Let somebody in")}
            </button>
          )}
        </div>
        {inviting ? (
          <InviteForm
            onDone={(id) => {
              setInviting(false);
              setOpen(id);
              refresh();
            }}
            onCancel={active.length === 0 ? null : () => setInviting(false)}
          />
        ) : null}
        {active.length === 0 ? (
          <p className="text-text-muted mt-4 text-sm">
            {tr("Only you have access. Nobody else can sign in.")}
          </p>
        ) : (
          <ul className="divide-border mt-2 divide-y">
            {active.map((person) => (
              <PersonRow
                key={person.id}
                person={person}
                directory={directory}
                open={open === person.id}
                onToggle={() => setOpen((current) => (current === person.id ? null : person.id))}
                onChanged={refresh}
              />
            ))}
          </ul>
        )}
      </section>

      <Departments directory={directory} onChanged={refresh} />

      {gone.length === 0 ? null : (
        <section className={PANEL} data-testid="people-gone">
          <h2 className="text-text text-base font-semibold">{tr("No longer have access")}</h2>
          <p className="text-text-muted mt-1 text-sm">
            {tr(
              "The history keeps their names. To let somebody back in, enter the same address again: you are asked whether it is the same person, and they start without access.",
            )}
          </p>
          <ul className="divide-border/70 mt-2 divide-y text-sm">
            {gone.map((person) => (
              <li key={person.id} className="flex flex-wrap gap-x-3 py-2">
                <span className="text-text">{person.name}</span>
                <span className="text-text-muted">
                  {isReleased(person.email)
                    ? tr("the address is somebody else's now")
                    : person.email}
                </span>
                <span className="text-text-muted">
                  {tr("until {date}", { date: dayMonthYear(person.closedAt!.slice(0, 10)) })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function InviteForm({
  onDone,
  onCancel,
}: {
  readonly onDone: (id: string) => void;
  readonly onCancel: (() => void) | null;
}) {
  const id = useId();
  const toast = useToast();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Who had this address before, while the owner has not said whether it is the same person. */
  const [former, setFormer] = useState<Former | null>(null);

  async function submit(same?: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    const answer = former === null || same === undefined ? undefined : { id: former.id, same };
    const result = await safeAction(() => invitePerson({ name, email, former: answer }));
    setBusy(false);
    if (!result.ok) {
      if ("former" in result) setFormer(result.former);
      else setError(result.error.message);
      return;
    }
    toast.success(tr("{name} can sign in. Now give access.", { name: name.trim() }));
    onDone(result.id);
  }

  return (
    <form
      aria-label={tr("Let somebody in")}
      className="mt-4 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={FIELD_LABEL} htmlFor={`${id}-name`}>
            {tr("Name")}
          </label>
          <input
            id={`${id}-name`}
            className={FIELD}
            value={name}
            maxLength={80}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <label className={FIELD_LABEL} htmlFor={`${id}-email`}>
            {tr("Email")}
          </label>
          <input
            id={`${id}-email`}
            className={FIELD}
            type="email"
            value={email}
            autoComplete="off"
            onChange={(event) => {
              setEmail(event.target.value);
              setFormer(null);
            }}
          />
        </div>
      </div>
      <p className="text-text-muted text-sm">
        {tr(
          "No invitation is sent. Tell them the address of this app: they enter their email there and get a code. They see nothing until you give access.",
        )}
      </p>
      {error === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      )}
      {former === null ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className={BUTTON_PRIMARY}
            disabled={busy || name.trim() === "" || email.trim() === ""}
          >
            {busy ? tr("Saving…") : tr("Let in")}
          </button>
          {onCancel === null ? null : (
            <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
              {tr("Cancel")}
            </button>
          )}
        </div>
      ) : (
        <div
          role="group"
          aria-label={tr("The same person?")}
          className="border-terracotta/60 space-y-3 border-l-2 pl-3"
          data-testid="same-person"
        >
          <p className="text-text text-sm">
            {former.until === ""
              ? tr("This address had access before, as {name}. Is it the same person?", {
                  name: former.name,
                })
              : tr(
                  "This address had access before, as {name}, until {date}. Is it the same person?",
                  { name: former.name, date: dayMonthYear(former.until.slice(0, 10)) },
                )}
          </p>
          <p className="text-text-muted text-sm">
            {tr(
              "The same person gets their account back. Somebody else gets an account of their own: what {name} wrote keeps that name, and that account can never be opened again. Either way they start without access.",
              { name: former.name },
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON}
              disabled={busy || name.trim() === ""}
              onClick={() => void submit(true)}
            >
              {tr("Yes, the same person")}
            </button>
            <button
              type="button"
              className={BUTTON}
              disabled={busy || name.trim() === ""}
              onClick={() => void submit(false)}
            >
              {tr("No, somebody else")}
            </button>
            <button
              type="button"
              className={BUTTON_QUIET}
              disabled={busy}
              onClick={() => setFormer(null)}
            >
              {tr("Cancel")}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

const projectTitle = (directory: Directory) => (grant: Grant) =>
  grant.projectId === null
    ? tr("Every project, new ones too")
    : (directory.projects.find((project) => project.id === grant.projectId)?.name ??
      tr("An archived project"));

/** "3 projects", "Every project", or that there is nothing yet: the row's one line of access. */
function accessSummary(directory: Directory, personId: string): string {
  const { own, through } = grantsOf(directory, personId);
  const all = [...own, ...through.map(({ grant }) => grant)];
  if (all.length === 0) return tr("No access yet: sees nothing");
  if (all.some((grant) => grant.projectId === null)) return tr("Every project");
  const count = new Set(all.map((grant) => grant.projectId)).size;
  return count === 1 ? tr("1 project") : tr("{count} projects", { count });
}

function PersonRow({
  person,
  directory,
  open,
  onToggle,
  onChanged,
}: {
  readonly person: DirectoryPerson;
  readonly directory: Directory;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onChanged: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const { own, through } = grantsOf(directory, person.id);
  const title = projectTitle(directory);

  async function toggleDepartment(department: Department, member: boolean): Promise<void> {
    const result = await safeAction(() => setTeamMember(department.id, person.id, member));
    if (result.ok) onChanged();
    else toast.error(result.error.message);
  }

  return (
    <li className="py-3" data-testid="person-row">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-detail`}
        onClick={onToggle}
        className="hover:text-teal focus-visible:ring-teal rounded-control flex w-full flex-wrap items-baseline gap-x-3 gap-y-0.5 text-left outline-none focus-visible:ring-2"
      >
        <span aria-hidden="true" className="text-text-muted w-3">
          {open ? "▾" : "▸"}
        </span>
        <span className="text-text font-medium">{person.name}</span>
        <span className="text-text-muted min-w-0 text-sm wrap-anywhere">{person.email}</span>
        <span className="text-text-muted text-sm sm:ml-auto">
          {accessSummary(directory, person.id)}
        </span>
      </button>

      {open ? (
        <div id={`${id}-detail`} className="mt-4 space-y-5 sm:pl-6">
          {directory.departments.length === 0 ? null : (
            <div className="space-y-2">
              <SectionLabel as="h3">{tr("Departments")}</SectionLabel>
              <div className="flex flex-wrap gap-2">
                {directory.departments.map((department) => {
                  const member = department.memberIds.includes(person.id);
                  return (
                    <Chip
                      key={department.id}
                      selected={member}
                      onClick={() => void toggleDepartment(department, !member)}
                    >
                      {department.name}
                    </Chip>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <SectionLabel as="h3">{tr("Access")}</SectionLabel>
              {adding ? null : (
                <button type="button" className={BUTTON} onClick={() => setAdding(true)}>
                  {tr("Give access")}
                </button>
              )}
            </div>
            {own.length === 0 && through.length === 0 && !adding ? (
              <p className="text-text-muted text-sm">
                {tr("Nothing yet: {name} signs in and sees no project.", { name: person.name })}
              </p>
            ) : null}
            <GrantList directory={directory} grants={own} title={title} onChanged={onChanged} />
            {through.length === 0 ? null : (
              <ul className="divide-border/70 divide-y" data-testid="grants-through">
                {through.map(({ grant, department }) => (
                  <li key={grant.id} className="py-2">
                    <p className="text-text text-sm font-medium wrap-anywhere">{title(grant)}</p>
                    <p className="text-text-muted text-xs">
                      {tr("Through {department}.", { department: department.name })}{" "}
                      {describeLevels(grant)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {adding ? (
              <GrantForm
                directory={directory}
                subject={{ personId: person.id, teamId: null }}
                onCancel={() => setAdding(false)}
                onDone={() => {
                  setAdding(false);
                  toast.success(tr("Access saved."));
                  onChanged();
                }}
              />
            ) : null}
          </div>

          {leaving ? (
            <LeaveForm
              person={person}
              directory={directory}
              onCancel={() => setLeaving(false)}
              onDone={onChanged}
            />
          ) : (
            <button type="button" className={BUTTON_QUIET} onClick={() => setLeaving(true)}>
              {tr("End all access")}
            </button>
          )}
        </div>
      ) : null}
    </li>
  );
}

function LeaveForm({
  person,
  directory,
  onCancel,
  onDone,
}: {
  readonly person: DirectoryPerson;
  readonly directory: Directory;
  readonly onCancel: () => void;
  readonly onDone: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await safeAction(() => removePerson(person.id, to === "" ? null : to));
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    toast.success(
      result.tasks === 0
        ? tr("{name} no longer has access.", { name: person.name })
        : tr("{name} no longer has access. Open tasks passed on: {tasks}.", {
            name: person.name,
            tasks: result.tasks,
          }),
    );
    onDone();
  }

  return (
    <form
      aria-label={tr("End the access of {name}", { name: person.name })}
      className="border-danger/60 space-y-3 border-l-2 pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-text text-sm">
        {tr(
          "{name} is signed out everywhere and sees nothing from now on. What they wrote stays, with their name.",
          { name: person.name },
        )}
      </p>
      <div>
        <label className={FIELD_LABEL} htmlFor={`${id}-to`}>
          {tr("Their open tasks go to")}
        </label>
        <select
          id={`${id}-to`}
          className={cx(FIELD, "max-w-sm")}
          value={to}
          onChange={(event) => setTo(event.target.value)}
        >
          <option value="">{tr("Nobody")}</option>
          {directory.successors
            .filter((successor) => successor.personId !== person.id)
            .map((successor) => (
              <option key={successor.id} value={successor.id}>
                {successor.name}
              </option>
            ))}
        </select>
        <p className="text-text-muted mt-1 text-xs">
          {tr("A task in a project that they cannot open is left to nobody.")}
        </p>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_DANGER} disabled={busy}>
          {tr("End all access")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}

function Departments({
  directory,
  onChanged,
}: {
  readonly directory: Directory;
  readonly onChanged: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(
    action: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>,
    done?: () => void,
  ): Promise<void> {
    setBusy(true);
    const result = await safeAction(action);
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    done?.();
    onChanged();
  }

  return (
    <section className={PANEL} data-testid="departments-panel">
      <h2 className="text-text text-base font-semibold">
        {tr("Departments ({count})", { count: directory.departments.length })}
      </h2>
      <p className="text-text-muted mt-1 text-sm">
        {tr("Give a department access once and everybody in it has it, from the moment they join.")}
      </p>
      {directory.departments.length === 0 ? null : (
        <ul className="divide-border mt-2 divide-y">
          {directory.departments.map((department) => (
            <DepartmentRow
              key={department.id}
              department={department}
              directory={directory}
              busy={busy}
              run={run}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
      <form
        aria-label={tr("New department")}
        className="mt-4 flex max-w-md gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            () => saveTeam(null, name),
            () => setName(""),
          );
        }}
      >
        <input
          className={FIELD}
          aria-label={tr("Department name")}
          placeholder={tr("Marketing, Accounts, Development…")}
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className={BUTTON} disabled={busy || name.trim() === ""}>
          {tr("Add")}
        </button>
      </form>
    </section>
  );
}

function DepartmentRow({
  department,
  directory,
  busy,
  run,
  onChanged,
}: {
  readonly department: Department;
  readonly directory: Directory;
  readonly busy: boolean;
  readonly run: (
    action: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>,
    done?: () => void,
  ) => Promise<void>;
  readonly onChanged: () => void;
}) {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const grants = directory.grants.filter((grant) => grant.teamId === department.id);
  const people = directory.people.filter((person) => person.closedAt === null);

  return (
    <li className="space-y-3 py-3" data-testid="department-row">
      <div className="flex flex-wrap items-center gap-2">
        {renaming === null ? (
          <h3 className="text-text mr-auto text-sm font-medium">{department.name}</h3>
        ) : (
          <form
            className="mr-auto flex gap-2"
            aria-label={tr("Rename {name}", { name: department.name })}
            onSubmit={(event) => {
              event.preventDefault();
              void run(
                () => saveTeam(department.id, renaming),
                () => setRenaming(null),
              );
            }}
          >
            <input
              className={FIELD}
              aria-label={tr("Department name")}
              autoFocus
              value={renaming}
              maxLength={60}
              onChange={(event) => setRenaming(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setRenaming(null);
              }}
            />
            <button type="submit" className={BUTTON} disabled={busy || renaming.trim() === ""}>
              {tr("Save")}
            </button>
          </form>
        )}
        {adding ? null : (
          <button
            type="button"
            className={cx(BUTTON_QUIET, "control-sm")}
            aria-label={tr("Give access: {name}", { name: department.name })}
            onClick={() => setAdding(true)}
          >
            {tr("Give access")}
          </button>
        )}
        <button
          type="button"
          className={cx(BUTTON_QUIET, "control-sm")}
          aria-label={tr("Rename {name}", { name: department.name })}
          onClick={() => setRenaming((current) => (current === null ? department.name : null))}
        >
          {tr("Rename")}
        </button>
        <button
          type="button"
          className={cx(confirming ? BUTTON_DANGER : BUTTON_QUIET, "control-sm")}
          aria-label={tr("Delete {name}", { name: department.name })}
          disabled={busy}
          onClick={() => {
            if (confirming) void run(() => deleteTeam(department.id));
            else setConfirming(true);
          }}
        >
          {confirming ? tr("Delete, and the access it gives") : tr("Delete")}
        </button>
      </div>
      {people.length === 0 ? (
        <p className="text-text-muted text-sm">
          {tr("Let somebody in first, then add them here.")}
        </p>
      ) : (
        <div
          role="group"
          aria-label={tr("People in {name}", { name: department.name })}
          className="flex flex-wrap gap-2"
        >
          {people.map((person) => {
            const member = department.memberIds.includes(person.id);
            return (
              <Chip
                key={person.id}
                selected={member}
                disabled={busy}
                onClick={() => void run(() => setTeamMember(department.id, person.id, !member))}
              >
                {person.name}
              </Chip>
            );
          })}
        </div>
      )}
      {grants.length === 0 && !adding ? (
        <EmptyState title={tr("This department opens nothing yet.")} />
      ) : (
        <GrantList
          directory={directory}
          grants={grants}
          title={projectTitle(directory)}
          onChanged={onChanged}
        />
      )}
      {adding ? (
        <GrantForm
          directory={directory}
          subject={{ personId: null, teamId: department.id }}
          onCancel={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            toast.success(tr("Access saved."));
            onChanged();
          }}
        />
      ) : null}
    </li>
  );
}
