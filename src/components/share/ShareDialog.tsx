"use client";

/**
 * The share-link dialog: create and revoke from the slide-over (project scope) and from the
 * Master List's multi-select (task_list scope); the token is shown once; the list has uses and
 * last use.
 *
 * docs/03 §5 describes no modal of its own, so this borrows the same contract
 * `src/components/projects/ProjectModal.tsx` settled on: glass surface, `Esc` closes, a Tab
 * trap, and only brand-token controls from `src/components/slide-over/controls.ts`.
 *
 * The freshly minted URL is rendered by `src/components/settings/CopyBox.tsx` — the very
 * component the API-key "shown once" flow uses — because the guarantee is identical: the
 * server returns the plaintext exactly once (`createShareLink`) and stores only its hash, so
 * there is no second chance to read it. It is cleared as soon as the dialog closes.
 *
 * `share_links.can_notes` is a column of its own (docs/01 §9.10, migration `000024`), so "may tick a task" and "may read and write the project's
 * notes" are two independent toggles here, as they are in the schema. A note-taking link handed to
 * an agent usually should *not* be able to close anything.
 *
 * The expiry presets include two short horizons, 3 h and 24 h, for links that should live only
 * a few hours. Hours go to `expiresInHours` and days keep sending an explicit
 * `expires_at`, which is exactly the order of specificity `resolveExpiry` in `src/actions/share.ts`
 * documents; enabling notes moves the default to 3 h, the same default the action would pick.
 *
 * A notes link is usually pasted into an agent's prompt rather than into a browser, so the created
 * link is shown twice: once as the URL a human opens, and once as a ready `curl` line for the
 * `/api/share/<token>/notes` route with the `X-Agent-Name` header (docs/02 §5.1).
 */
import { tr } from "@/i18n/pages";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { useToast } from "@/components/shell/Toaster";
import {
  createShareLink,
  listShareLinks,
  revokeShareLink,
  type ShareLinkSummary,
} from "@/actions/share";
import { useCanvasClockSource } from "@/components/canvas/clock";
import { CopyBox } from "@/components/settings/CopyBox";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  cx,
  EmptyState,
  ErrorState,
  FIELD,
  FIELD_LABEL,
  FOCUS_RING,
  MetaGroup,
  SectionLabel,
  Skeleton,
  StatusPill,
} from "@/components/ui";
import { formatDateTimeShort } from "@/lib/format";
import { safeAction } from "@/lib/safe-action";

/** What the link points at. Mirrors `share_links.scope` (docs/01 §2 `share_scope`). */
export type ShareTarget =
  | { readonly scope: "project"; readonly projectId: string; readonly name: string }
  | { readonly scope: "task_list"; readonly taskIds: readonly string[] };

export interface ShareDialogProps {
  readonly target: ShareTarget;
  readonly onClose: () => void;
}

/** Icon-only close control — see `SlideOver.tsx`'s `CloseIconButton`. */
const CLOSE_BUTTON = `text-text-muted hover:text-teal touch-hit inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] transition-colors pointer-coarse:size-11 ${FOCUS_RING}`;

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * The horizons on offer: the two short ones a note-taking link needs
 * — an agent gets three hours, a person gets a day — beside the week/month a guest engagement
 * runs on. `h` is sent as `expiresInHours`, `d` as an explicit `expires_at` (docs/02 §5.1).
 */
const EXPIRY_OPTIONS = [
  { value: "3h", label: "3 h" },
  { value: "24h", label: "24 h" },
  { value: "7d", label: tr("7 days") },
  { value: "30d", label: tr("30 days") },
  { value: "never", label: tr("Never") },
] as const;

const DEFAULT_EXPIRY = "30d";
const NOTES_EXPIRY = "3h";

const DAY_MS = 86_400_000;

/** `"3h"` / `"7d"` / `"never"` → the two fields `createShareLink` understands. */
function expiryInput(value: string): {
  expires_at: string | null;
  expiresInHours?: number;
  neverExpires?: boolean;
} {
  if (value.endsWith("h")) return { expires_at: null, expiresInHours: Number(value.slice(0, -1)) };
  if (value.endsWith("d")) {
    return { expires_at: new Date(Date.now() + Number(value.slice(0, -1)) * DAY_MS).toISOString() };
  }
  return { expires_at: null, neverExpires: true };
}

/** What the holder of the link gets to see, said before the link exists. */
function guestSees(target: ShareTarget, canNotes: boolean): string {
  if (target.scope === "task_list") {
    return tr(
      "Whoever has the link sees the selected tasks and their descriptions, without signing in.",
    );
  }
  return canNotes
    ? tr(
        "Whoever has the link sees every open task of the project and its description, including requests written by agents, and all the project's notes, without signing in.",
      )
    : tr(
        "Whoever has the link sees every open task of the project and its description, including requests written by agents, without signing in.",
      );
}

/**
 * `https://…/share/<token>` → the `curl` an agent runs to leave a note. Built from the URL that
 * was just minted, so the token in it is the real one and is still only shown this once.
 *
 * `X-Agent-Name` is what makes the note editable across calls without carrying any
 * other state (it wins over a body `author`, so the two are shown together rather than as
 * alternatives); `"author"` is the fallback for a caller that would rather sign the note with a
 * plain name than a header — the same field the guest page's own name box sends.
 */
function agentCurl(url: string): string {
  const notesUrl = url.replace("/share/", "/api/share/") + "/notes";
  return [
    `curl -H "X-Agent-Name: hermes" -H "Content-Type: application/json" \\`,
    `     -X POST ${notesUrl} \\`,
    `     -d '{"body_md":"…","category":"note","tags":["infra"],"author":"hermes"}'`,
  ].join("\n");
}

function formatMoment(iso: string | null): string {
  return formatDateTimeShort(iso);
}

/** Active, revoked or expired — the state that decides whether a guest still gets in. */
function linkState(link: ShareLinkSummary, now: number): "active" | "revoked" | "expired" {
  if (link.revoked_at !== null) return "revoked";
  if (link.expires_at !== null && new Date(link.expires_at).getTime() <= now) return "expired";
  return "active";
}

function defaultLabel(target: ShareTarget): string {
  return target.scope === "project"
    ? target.name
    : target.taskIds.length === 1
      ? tr("1 task")
      : tr("{count} tasks", { count: target.taskIds.length });
}

function scopeSummary(target: ShareTarget): string {
  return target.scope === "project"
    ? tr("Project: {name}", { name: target.name })
    : target.taskIds.length === 1
      ? tr("{count} task selected", { count: target.taskIds.length })
      : tr("{count} tasks selected", { count: target.taskIds.length });
}

/**
 * A second copy box, for the `curl` line rather than the URL. `CopyBox` is not reused because its
 * standing text is about a secret key that will never be shown again; this one is a command, is
 * multi-line, and carries no warning of its own — the warning above it already covers the token.
 */
function CommandBox({ value }: { readonly value: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Insecure context or a denied permission: the text is still selectable.
    }
  }

  return (
    <div className="border-border flex flex-col gap-2 rounded-[var(--radius-control)] border p-2.5">
      <pre className="text-text bg-bg overflow-x-auto rounded px-2 py-1.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
        {value}
      </pre>
      <button type="button" className={`${BUTTON} self-start`} onClick={() => void handleCopy()}>
        {copied ? tr("Copied") : tr("Copy curl")}
      </button>
    </div>
  );
}

export function ShareDialog({ target, onClose }: ShareDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const ids = useId();
  const clock = useCanvasClockSource();

  const [label, setLabel] = useState(() => defaultLabel(target));
  const [expiry, setExpiry] = useState<string>(DEFAULT_EXPIRY);
  const [canComplete, setCanComplete] = useState(true);
  /** `share_links.can_notes`; only a `project` link can carry it (docs/02 §5.1). */
  const [canNotes, setCanNotes] = useState(false);
  const [created, setCreated] = useState<{ url: string; canNotes: boolean } | null>(null);
  // J (ADR-0022 D9) — the list's own state: a skeleton until the first answer, an error (with a
  // retry) when the read fails, never "No links yet" over a read that did not answer.
  const [links, setLinks] = useState<readonly ShareLinkSummary[]>([]);
  const [listState, setListState] = useState<"loading" | "ready" | "failed">("loading");
  /** The revoke is two-step: one click arms, a second confirms. */
  const [armedRevoke, setArmedRevoke] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const toast = useToast();

  /* ------------------------------------------------------------------ list */

  const refresh = useCallback((): void => {
    void (async () => {
      const result =
        target.scope === "project"
          ? await safeAction(() => listShareLinks({ projectId: target.projectId }))
          : await safeAction(() => listShareLinks({ scope: "task_list" }));
      if (result.ok) {
        setLinks(result.links);
        setListState("ready");
      } else {
        setListState((current) => (current === "ready" ? current : "failed"));
        setError(result.error.message);
      }
    })();
  }, [target]);

  useEffect(refresh, [refresh]);

  /* -------------------------------------------------------------- keyboard */

  // `Escape` closes only the top-most overlay, so the panel that opened this dialog
  // stays open underneath.
  useEscapeOverlay(onClose);

  // Move focus into the dialog on open, so Tab cycles here and not through the page behind it.
  // Onto the first field (the link's name, `data-autofocus`), not the corner ✕ that now
  // comes first in the DOM. A callback ref, not an effect: `Portal` renders its children only
  // after its own mount effect, so on this component's first commit the dialog does not exist
  // yet and an effect would find `null` (the InboxDrawer pattern).
  const attachDialog = useCallback((node: HTMLDivElement | null): void => {
    dialogRef.current = node;
    if (node === null) return;
    const first =
      node.querySelector<HTMLElement>("[data-autofocus]") ??
      node.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node).focus();
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const node = dialogRef.current;
    if (node === null) return;

    const focusable = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;

    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ---------------------------------------------------------------- writes */

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = label.trim();
    if (trimmed.length === 0) {
      setError(tr("Give the link a name."));
      return;
    }
    setError(null);

    const notes = target.scope === "project" && canNotes;

    startTransition(async () => {
      const result = await safeAction(() =>
        createShareLink({
          label: trimmed,
          scope: target.scope,
          ...(target.scope === "project"
            ? { project_id: target.projectId }
            : { task_ids: [...target.taskIds] }),
          can_complete: canComplete,
          canNotes: notes,
          ...expiryInput(expiry),
        }),
      );

      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      // The only moment this URL exists outside the guest's browser.
      setCreated({ url: result.url, canNotes: notes });
      toast.success(tr("Share link created."));
      refresh();
    });
  }

  function handleRevoke(id: string): void {
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => revokeShareLink(id));
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      toast.success(tr("Link revoked."));
      setArmedRevoke(null);
      refresh();
    });
  }

  /* ---------------------------------------------------------------- render */

  // The shared minute tick (`src/components/canvas/clock.ts`), not `Date.now()`: render stays
  // pure and an expiry that passes while the dialog is open flips on the next tick. `null`
  // before the browser has a clock, which reads as "nothing has expired yet".
  const now = clock ?? 0;

  // Portalled, like every other overlay: mounted from the slide-over `<aside>` (which
  // is `fixed`, `overflow-hidden` and `md:-translate-x-1/2`), an in-tree `fixed` backdrop is
  // clipped to the panel and trapped in its stacking context on desktop.
  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        data-testid="share-dialog-backdrop"
        onClick={onClose}
      >
        <div
          ref={attachDialog}
          role="dialog"
          aria-modal="true"
          aria-label={tr("Share")}
          tabIndex={-1}
          data-testid="share-dialog"
          onKeyDown={handleKeyDown}
          onClick={(event) => event.stopPropagation()}
          className="panel border-border shadow-glass torrelume-dialog-panel w-full max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-[var(--radius-panel)] border p-4 sm:p-5"
        >
          {/* The close ✕ sits in the dialog's corner, as on every other
              dialog; it used to stand inline next to "Create link", like a second form action. */}
          <header className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <h2 className="text-text text-base font-semibold">{tr("Share")}</h2>
              <p className="text-text-muted text-sm" data-testid="share-scope-summary">
                {scopeSummary(target)}
              </p>
            </div>
            <button
              type="button"
              className={cx(CLOSE_BUTTON, "-mt-1 -mr-1")}
              aria-label={tr("Close")}
              title={tr("Close")}
              onClick={onClose}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
                <line
                  x1="4"
                  y1="4"
                  x2="12"
                  y2="12"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <line
                  x1="12"
                  y1="4"
                  x2="4"
                  y2="12"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </header>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label className={FIELD_LABEL} htmlFor={`${ids}-label`}>
                {tr("Link name")}
              </label>
              <input
                id={`${ids}-label`}
                data-autofocus
                className={FIELD}
                value={label}
                maxLength={120}
                autoComplete="off"
                onChange={(event) => setLabel(event.target.value)}
              />
            </div>

            <div>
              <label className={FIELD_LABEL} htmlFor={`${ids}-expiry`}>
                {tr("Expiry")}
              </label>
              <select
                id={`${ids}-expiry`}
                className={FIELD}
                value={expiry}
                onChange={(event) => setExpiry(event.target.value)}
              >
                {EXPIRY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="text-text touch-hit control flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-teal size-4"
                checked={canComplete}
                onChange={(event) => setCanComplete(event.target.checked)}
              />
              {tr("Allow completing tasks")}
            </label>

            {target.scope === "project" ? (
              <label className="text-text touch-hit control flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-teal size-4"
                  data-testid="share-can-notes"
                  checked={canNotes}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setCanNotes(next);
                    // A notes link is a short-lived one; moving the preset is what the action
                    // would do anyway if none were chosen (docs/02 §5.1).
                    if (next && expiry === DEFAULT_EXPIRY) setExpiry(NOTES_EXPIRY);
                  }}
                />
                {tr("Allow notes (read + write)")}
              </label>
            ) : null}

            <p
              className="text-text-muted text-xs leading-relaxed"
              data-testid="share-guest-sees"
              id={`${ids}-sees`}
            >
              {guestSees(target, target.scope === "project" && canNotes)}
              {expiry === "never" ? ` ${tr("It works until you revoke it.")}` : null}
            </p>

            {error === null ? null : (
              <p role="alert" className="text-terracotta text-sm">
                {error}
              </p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                className={BUTTON_PRIMARY}
                disabled={isPending}
                aria-describedby={`${ids}-sees`}
                data-testid="share-create"
              >
                {isPending ? tr("Creating…") : tr("Create link")}
              </button>
            </div>
          </form>

          {created === null ? null : (
            <div data-testid="share-created" className="space-y-3">
              <p className="text-orange text-sm">
                {tr("The link is shown only once. Copy it now.")}
              </p>
              <CopyBox value={created.url} kind="link" englishNote={false} />

              {created.canNotes ? (
                <div data-testid="share-agent-curl" className="space-y-1.5">
                  <SectionLabel as="h3">{tr("For agents")}</SectionLabel>
                  <p className="text-text-muted text-xs leading-relaxed">
                    {tr("Leave a note on this project, identifying yourself in")}{" "}
                    <code>X-Agent-Name</code>.
                  </p>
                  <CommandBox value={agentCurl(created.url)} />
                </div>
              ) : null}
            </div>
          )}

          <section className="space-y-2">
            <SectionLabel as="h3">
              {tr("Existing links")}
              {listState === "ready" ? ` (${links.length})` : ""}
            </SectionLabel>

            {listState === "loading" ? (
              <Skeleton variant="table-rows" rows={2} columns={2} label={tr("Loading the links")} />
            ) : listState === "failed" ? (
              <ErrorState
                title={tr("Could not read the links for this scope.")}
                description={tr("The existing ones remain valid.")}
                action={
                  <button type="button" className={BUTTON} onClick={refresh}>
                    {tr("Try again")}
                  </button>
                }
              />
            ) : links.length === 0 ? (
              <EmptyState
                title={tr("No links for this scope yet")}
                description={tr(
                  "Create the first one above; it is listed here, with its uses and expiry.",
                )}
              />
            ) : (
              <ul className="space-y-2" data-testid="share-link-list">
                {links.map((link) => {
                  const state = linkState(link, now);
                  return (
                    <li
                      key={link.id}
                      className="border-border rounded-[var(--radius-control)] border p-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-text truncate text-sm font-medium">{link.label}</p>
                          <MetaGroup as="div" className="mt-1">
                            <StatusPill kind="share" status={state} />
                            <span>
                              {link.uses === 1
                                ? tr("{uses} use", { uses: link.uses })
                                : tr("{uses} uses", { uses: link.uses })}
                            </span>
                            <span>
                              {tr("Last: {last_used_at}", {
                                last_used_at: formatMoment(link.last_used_at),
                              })}
                            </span>
                            <span>
                              {tr("Expires:")}{" "}
                              {link.expires_at === null
                                ? tr("never")
                                : formatMoment(link.expires_at)}
                            </span>
                            {/* What the link may do is a scope: plain text (ADR-0022 D4, D5), not teal. */}
                            {link.can_notes ? <span>{tr("Can write notes")}</span> : null}
                          </MetaGroup>
                        </div>
                        {state === "revoked" ? null : armedRevoke === link.id ? (
                          <span className="flex items-center gap-1">
                            <button
                              type="button"
                              className={BUTTON_DANGER}
                              disabled={isPending}
                              onClick={() => handleRevoke(link.id)}
                            >
                              {tr("Confirm")}
                            </button>
                            <button
                              type="button"
                              className={BUTTON}
                              disabled={isPending}
                              onClick={() => setArmedRevoke(null)}
                            >
                              {tr("Cancel")}
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className={BUTTON}
                            disabled={isPending}
                            onClick={() => setArmedRevoke(link.id)}
                            aria-label={tr("Revoke {label}", { label: link.label })}
                          >
                            {tr("Revoke")}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </Portal>
  );
}
