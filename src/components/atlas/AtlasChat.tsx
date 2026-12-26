"use client";

/**
 * `/atlas`: the owner's chat with Atlas (Hermes profile `atlas`) in the app, through the
 * admin-only proxy of ADR-0025. Its own Hermes sessions, apart from the Telegram chat; same tools
 * and trust level as Telegram.
 *
 * One turn at a time. A turn streams `delta` frames into the last bubble; `tool` frames become
 * small orange chips ("AI working", docs/03); an `approval` frame shows a terracotta card that
 * posts the choice to the approval route while the stream stays open; `done` or `error` ends it.
 * Stop aborts the fetch (the proxy then stops the run) and also calls the stop route when the run
 * id is known, so the run ends even if the abort is slow to reach the server. A Stop in a turn that
 * created its conversation, before anything came back, deletes that conversation again when Hermes
 * holds no message for it, so no empty conversation is left in the list.
 *
 * Colours: teal = Atlas idle and reachable; orange = a turn is running; terracotta = waits on the owner
 * (approval) or something is wrong (offline, mal configurado, a failed turn).
 */
import { tr } from "@/i18n/atlas";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { SentinelDialog } from "@/components/sentinel/SentinelDialog";
import { NavIcon } from "@/components/shell/nav-icons";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  FIELD,
  FIELD_LABEL,
} from "@/components/ui";
import {
  ATLAS_ERROR_MESSAGES,
  TITLE_MAX,
  type ApprovalChoice,
  type AtlasChatEvent,
  type AtlasMessagePage,
  type AtlasSession,
  type AtlasSessionPage,
  type AtlasToolStatus,
  type WithheldReason,
} from "@/lib/atlas/chat-contract";
import type { AtlasSetup } from "@/lib/atlas/setup";
import { Markdown } from "@/lib/markdown";

import { atlasApi, streamChat, type ApiFailure, type ApiResult } from "./api";
import { ApprovalCard } from "./ApprovalCard";
import { AtlasCallButton, type CallDepsFactory } from "./call/CallView";
import { Composer } from "./Composer";
import { SessionList } from "./SessionList";

/** At most this many history pages (200 upstream rows each) are read for one conversation. */
const HISTORY_PAGES = 10;

/** `unset`: this server was given no Atlas (an optional integration), which is not an error. */
export type Connection = "unknown" | "ok" | "offline" | "misconfigured" | "unset";

interface ToolChip {
  readonly key: string;
  readonly name: string;
  readonly status: AtlasToolStatus;
}

export interface ChatItem {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  /** The assistant bubble of the running turn. */
  readonly pending?: boolean;
  readonly stopped?: boolean;
  readonly tools?: readonly ToolChip[];
  /** A failed turn: the message to show and the text to send again. */
  readonly error?: { readonly message: string; readonly retry: string };
}

interface PendingApproval {
  /** Local, one per `approval` frame: a run can ask more than once. */
  readonly key: string;
  readonly runId: string;
  readonly requestId?: string;
  readonly command: string;
  readonly description: string;
  readonly choices: readonly ApprovalChoice[];
  readonly withheld?: WithheldReason;
  readonly busy: boolean;
  readonly error: string | null;
}

type Dialog =
  | { readonly kind: "rename"; readonly session: AtlasSession }
  | { readonly kind: "delete"; readonly session: AtlasSession }
  | null;

function connectionOf(failure: ApiFailure): Connection | null {
  if (failure.code === "atlas_offline") return "offline";
  if (failure.code === "atlas_misconfigured") return "misconfigured";
  return null;
}

let localId = 0;
const nextId = (prefix: string): string => `${prefix}-${Date.now()}-${(localId += 1)}`;

export interface AtlasChatProps {
  /** Tests answer the call routes and the socket in memory. */
  readonly callDeps?: CallDepsFactory;
  /** What this server has of Atlas (the page reads it); default: everything. */
  readonly setup?: AtlasSetup;
}

const ALL_SET: AtlasSetup = { chat: true, voice: true };

export function AtlasChat({ callDeps, setup = ALL_SET }: AtlasChatProps = {}) {
  const [sessions, setSessions] = useState<AtlasSession[]>([]);
  const [sessionsState, setSessionsState] = useState<"loading" | "ready" | "error">(
    setup.chat ? "loading" : "ready",
  );
  const [sessionsNext, setSessionsNext] = useState<number | null>(null);
  const [connection, setConnection] = useState<Connection>(setup.chat ? "unknown" : "unset");

  const [activeId, setActiveId] = useState<string | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [historyState, setHistoryState] = useState<"idle" | "loading" | "error">("idle");

  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);

  const activeIdRef = useRef<string | null>(null);
  /** Bumped by every history read and by "Nova conversa": only the latest read may land. */
  const historyLoadRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | null>(null);
  /** Set by Stop (only): the stop call in flight, or a settled promise when no run id was known. */
  const stopCallRef = useRef<Promise<unknown> | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);

  const selectActive = useCallback((id: string | null): void => {
    activeIdRef.current = id;
    setActiveId(id);
  }, []);

  /* ------------------------------------------------------------------ sessions */

  const loadSessions = useCallback(async (offset: number): Promise<void> => {
    setSessionsState("loading");
    let next: number | null = offset;
    const found: AtlasSession[] = [];
    // A filtered page can be empty while there is more: keep reading a few pages until it is not.
    for (let page = 0; page < 5 && next !== null; page += 1) {
      const result: ApiResult<AtlasSessionPage> = await atlasApi<AtlasSessionPage>(
        `/api/atlas/sessions?offset=${next}`,
      );
      if (!result.ok) {
        const state = connectionOf(result);
        if (state !== null) setConnection(state);
        setSessionsState("error");
        return;
      }
      found.push(...result.data.sessions);
      next = result.data.has_more ? result.data.next_offset : null;
      if (found.length > 0) break;
    }
    setConnection("ok");
    setSessions((previous) => {
      const base = offset === 0 ? [] : previous;
      const seen = new Set(base.map((session) => session.id));
      return [...base, ...found.filter((session) => !seen.has(session.id))];
    });
    setSessionsNext(next);
    setSessionsState("ready");
  }, []);

  useEffect(() => {
    if (!setup.chat) return;
    // The list is read once on mount, from the browser, so the page shell paints at once.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async read, state set after it
    void loadSessions(0);
  }, [loadSessions, setup.chat]);

  /* ------------------------------------------------------------------ history */

  const openSession = useCallback(
    async (id: string): Promise<void> => {
      if (streaming) return;
      const load = (historyLoadRef.current += 1);
      setDrawerOpen(false);
      selectActive(id);
      setItems([]);
      setApproval(null);
      setHistoryState("loading");
      stickRef.current = true;

      const loaded: ChatItem[] = [];
      let offset: number | null = 0;
      for (let page = 0; page < HISTORY_PAGES && offset !== null; page += 1) {
        const result: ApiResult<AtlasMessagePage> = await atlasApi<AtlasMessagePage>(
          `/api/atlas/sessions/${encodeURIComponent(id)}/messages?offset=${offset}`,
        );
        // Another conversation (or this one again) was opened meanwhile: that read wins.
        if (historyLoadRef.current !== load) return;
        if (!result.ok) {
          const state = connectionOf(result);
          if (state !== null) setConnection(state);
          setHistoryState("error");
          return;
        }
        // Pages come newest first (each page oldest-first), so an older page goes in front.
        const page: ChatItem[] = result.data.messages.map((message) => ({
          id: `h-${message.id}`,
          role: message.role,
          content: message.content,
        }));
        loaded.unshift(...page);
        offset = result.data.has_more ? result.data.next_offset : null;
      }
      setItems(loaded);
      setHistoryState("idle");
    },
    [selectActive, streaming],
  );

  const newChat = (): void => {
    if (streaming) return;
    historyLoadRef.current += 1;
    setDrawerOpen(false);
    selectActive(null);
    setItems([]);
    setApproval(null);
    setHistoryState("idle");
  };

  /* ------------------------------------------------------------------ a turn */

  const patchItem = (id: string, patch: (item: ChatItem) => ChatItem): void => {
    setItems((previous) => previous.map((item) => (item.id === id ? patch(item) : item)));
  };

  /**
   * After a Stop in a turn that created this conversation: delete it when Hermes holds no message
   * for it. Anything else (a message, more pages, a failed read) keeps it.
   */
  const dropIfEmpty = async (id: string): Promise<void> => {
    const path = `/api/atlas/sessions/${encodeURIComponent(id)}`;
    const page = await atlasApi<AtlasMessagePage>(`${path}/messages?offset=0`);
    if (!page.ok) return;
    const { messages, has_more: hasMore } = page.data;
    if (!Array.isArray(messages) || messages.length > 0 || hasMore !== false) return;
    const removed = await atlasApi(path, { method: "DELETE" });
    if (!removed.ok) return;
    setSessions((previous) => previous.filter((session) => session.id !== id));
    if (activeIdRef.current === id) selectActive(null);
  };

  const runTurn = async (text: string, assistantId: string): Promise<void> => {
    const controller = new AbortController();
    abortRef.current = controller;
    runIdRef.current = null;
    stopCallRef.current = null;
    /** The conversation this turn created (never one opened from the list). */
    let createdId: string | null = null;
    /** Anything of Atlas's reached the page (text, a tool, an approval). */
    let replied = false;
    stickRef.current = true;
    setStreaming(true);
    setApproval(null);

    const onEvent = (event: AtlasChatEvent): void => {
      switch (event.type) {
        case "session":
          if (event.created) {
            createdId = event.id;
            selectActive(event.id);
            const now = new Date().toISOString();
            setSessions((previous) => [
              {
                id: event.id,
                title: event.title ?? tr("Conversation"),
                created_at: now,
                updated_at: now,
                message_count: null,
              },
              ...previous.filter((session) => session.id !== event.id),
            ]);
          }
          break;
        case "run":
          runIdRef.current = event.run_id;
          break;
        case "delta":
          replied = true;
          patchItem(assistantId, (item) => ({ ...item, content: item.content + event.text }));
          break;
        case "tool":
          replied = true;
          patchItem(assistantId, (item) => {
            const tools = item.tools ?? [];
            const key = event.id ?? event.name;
            const index = tools.findIndex(
              (tool) => tool.key === key && (event.id !== undefined || tool.status === "started"),
            );
            const chip: ToolChip = { key, name: event.name, status: event.status };
            return {
              ...item,
              tools:
                index === -1
                  ? [...tools, chip]
                  : tools.map((tool, i) => (i === index ? chip : tool)),
            };
          });
          break;
        case "approval":
          replied = true;
          setApproval({
            key: nextId("ap"),
            runId: event.run_id,
            requestId: event.request_id,
            command: event.command,
            description: event.description,
            choices: event.choices,
            ...(event.withheld === undefined ? {} : { withheld: event.withheld }),
            busy: false,
            error: null,
          });
          break;
        case "done":
          setApproval(null);
          if (event.status === "cancelled") {
            patchItem(assistantId, (item) => ({ ...item, stopped: true }));
          }
          break;
        case "error":
          setApproval(null);
          if (event.code === "atlas_offline") setConnection("offline");
          patchItem(assistantId, (item) => ({
            ...item,
            error: { message: event.message, retry: text },
          }));
          break;
      }
    };

    const outcome = await streamChat({
      body:
        activeIdRef.current === null
          ? { message: text }
          : { session_id: activeIdRef.current, message: text },
      signal: controller.signal,
      onEvent,
    });

    if (outcome.kind === "ended" && outcome.event.type === "done") setConnection("ok");
    if (outcome.kind === "aborted") {
      patchItem(assistantId, (item) => ({ ...item, stopped: true }));
    }
    if (outcome.kind === "refused") {
      const state = connectionOf(outcome.failure);
      if (state !== null) setConnection(state);
      patchItem(assistantId, (item) => ({
        ...item,
        error: { message: outcome.failure.message, retry: text },
      }));
    }
    if (outcome.kind === "broken") {
      patchItem(assistantId, (item) => ({
        ...item,
        error: { message: ATLAS_ERROR_MESSAGES.stream_ended, retry: text },
      }));
    }

    patchItem(assistantId, (item) => ({ ...item, pending: false }));
    setApproval(null);

    // Stopped before Atlas answered, in a conversation this turn made: do not leave it behind empty.
    // The turn stays "running" until this settles, so no new message can go to it meanwhile.
    const stopCall = stopCallRef.current;
    stopCallRef.current = null;
    if (outcome.kind === "aborted" && stopCall !== null && createdId !== null && !replied) {
      await stopCall; // let Hermes end the run first, so its rows are written before the read
      await dropIfEmpty(createdId);
    }

    setStreaming(false);
    abortRef.current = null;
    runIdRef.current = null;
  };

  const send = (): void => {
    const text = draft.trim();
    // While a history loads, its result would replace the new bubbles: wait for it.
    if (text === "" || streaming || historyState === "loading") return;
    const assistantId = nextId("a");
    setItems((previous) => [
      ...previous,
      { id: nextId("u"), role: "user", content: text },
      { id: assistantId, role: "assistant", content: "", pending: true },
    ]);
    setDraft("");
    void runTurn(text, assistantId);
  };

  /** "Tentar de novo": the failed bubble goes, the user's bubble stays (no duplicate). */
  const retry = (item: ChatItem): void => {
    if (streaming || item.error === undefined) return;
    const text = item.error.retry;
    const assistantId = nextId("a");
    setItems((previous) =>
      previous.map((entry) =>
        entry.id === item.id
          ? { id: assistantId, role: "assistant", content: "", pending: true }
          : entry,
      ),
    );
    void runTurn(text, assistantId);
  };

  const stop = (): void => {
    const runId = runIdRef.current;
    // Before the abort, so the ending turn sees that this was a Stop (not a page leaving).
    stopCallRef.current =
      runId === null
        ? Promise.resolve()
        : atlasApi(`/api/atlas/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
    abortRef.current?.abort();
    setApproval(null);
  };

  const answerApproval = async (choice: ApprovalChoice): Promise<void> => {
    const current = approval;
    if (current === null || current.busy) return;
    setApproval({ ...current, busy: true, error: null });
    const result = await atlasApi(`/api/atlas/runs/${encodeURIComponent(current.runId)}/approval`, {
      method: "POST",
      json:
        current.requestId === undefined ? { choice } : { choice, request_id: current.requestId },
    });
    setApproval((latest) => {
      // Only this card: a newer request (even for the same run) must stay up.
      if (latest === null || latest.key !== current.key) return latest;
      return result.ok ? null : { ...latest, busy: false, error: result.message };
    });
  };

  // An open stream must not outlive the page.
  useEffect(() => () => abortRef.current?.abort(), []);

  /* ------------------------------------------------------------------ scrolling */

  useEffect(() => {
    const list = listRef.current;
    if (list !== null && stickRef.current) list.scrollTop = list.scrollHeight;
  }, [items, approval]);

  const onScroll = (): void => {
    const list = listRef.current;
    if (list === null) return;
    stickRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  };

  /* ------------------------------------------------------------------ dialogs */

  const [renameValue, setRenameValue] = useState("");
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const openDialog = (next: Dialog): void => {
    setDrawerOpen(false);
    setDialog(next);
    setDialogError(null);
    if (next?.kind === "rename") setRenameValue(next.session.title);
  };
  const closeDialog = (): void => {
    if (dialogBusy) return;
    setDialog(null);
  };

  const confirmRename = async (): Promise<void> => {
    if (dialog?.kind !== "rename") return;
    const title = renameValue.trim();
    if (title === "") return;
    setDialogBusy(true);
    const result = await atlasApi<{ session: AtlasSession }>(
      `/api/atlas/sessions/${encodeURIComponent(dialog.session.id)}`,
      { method: "PATCH", json: { title } },
    );
    setDialogBusy(false);
    if (!result.ok) {
      setDialogError(result.message);
      return;
    }
    const id = dialog.session.id;
    setSessions((previous) =>
      previous.map((session) =>
        session.id === id ? { ...session, title: result.data.session.title } : session,
      ),
    );
    setDialog(null);
  };

  const confirmDelete = async (): Promise<void> => {
    if (dialog?.kind !== "delete") return;
    setDialogBusy(true);
    const id = dialog.session.id;
    const result = await atlasApi(`/api/atlas/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    setDialogBusy(false);
    if (!result.ok) {
      setDialogError(result.message);
      return;
    }
    setSessions((previous) => previous.filter((session) => session.id !== id));
    if (activeIdRef.current === id) newChat();
    setDialog(null);
  };

  /* ------------------------------------------------------------------ render */

  const unset = connection === "unset";
  const unavailable = unset || connection === "offline" || connection === "misconfigured";
  const activeTitle = sessions.find((session) => session.id === activeId)?.title ?? null;

  const sessionList = (
    <SessionList
      sessions={sessions}
      activeId={activeId}
      state={sessionsState}
      hasMore={sessionsNext !== null}
      locked={streaming || unset}
      onNew={newChat}
      onSelect={(id) => void openSession(id)}
      onRename={(session) => openDialog({ kind: "rename", session })}
      onDelete={(session) => openDialog({ kind: "delete", session })}
      onMore={() => sessionsNext !== null && void loadSessions(sessionsNext)}
      onRetry={() => void loadSessions(0)}
    />
  );

  return (
    // Left and right insets for a phone in landscape (the notch side); top and bottom belong to
    // the top bar and the tab bar.
    <div
      className="flex h-full min-h-0 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]"
      data-testid="atlas-chat"
    >
      <aside
        aria-label={tr("Conversations with Atlas")}
        className="border-border hidden w-72 shrink-0 flex-col border-r p-3 md:flex"
      >
        {sessionList}
      </aside>

      <section className="flex min-w-0 flex-1 flex-col" aria-label={tr("Conversation with Atlas")}>
        <header className="border-border flex items-center gap-2 border-b px-3 py-2 sm:px-4">
          <button
            type="button"
            className={cx(BUTTON_QUIET, "md:hidden")}
            onClick={() => setDrawerOpen(true)}
            aria-expanded={drawerOpen}
            aria-controls="atlas-drawer"
          >
            {tr("Conversations")}
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-text truncate text-base font-semibold">{activeTitle ?? "Atlas"}</h1>
          </div>
          <StatusDot connection={connection} streaming={streaming} waiting={approval !== null} />
          {/* The call history (ADR-0029 D5). An icon on the phone, where
              the header is short of room and the title was squeezed out. */}
          <Link
            href="/atlas/chamadas"
            aria-label={tr("Calls")}
            title={tr("Calls")}
            className={cx(BUTTON_QUIET, "px-2.5")}
            data-testid="atlas-calls-link"
          >
            <NavIcon name="history" />
            <span aria-hidden="true" className="hidden sm:inline">
              {tr("Calls")}
            </span>
          </Link>
          {setup.voice ? (
            <AtlasCallButton {...(callDeps === undefined ? {} : { deps: callDeps })} />
          ) : null}
        </header>

        <div
          ref={listRef}
          onScroll={onScroll}
          data-testid="atlas-messages"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-4"
          aria-live="polite"
          aria-busy={streaming}
        >
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {unset ? <NotSetUpState /> : null}
            {setup.voice ? null : <VoiceNotSetUp always={unset} />}

            {unavailable && !unset && items.length === 0 ? (
              <UnavailableState connection={connection} onRetry={() => void loadSessions(0)} />
            ) : null}

            {!unavailable && historyState === "loading" ? (
              <p className="text-text-muted text-sm">{tr("Loading the conversation…")}</p>
            ) : null}

            {historyState === "error" && !unavailable ? (
              <div role="alert" className="space-y-2">
                <p className="text-terracotta text-sm">{tr("Could not load this conversation.")}</p>
                {activeId === null ? null : (
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => void openSession(activeId)}
                  >
                    {tr("Try again")}
                  </button>
                )}
              </div>
            ) : null}

            {!unavailable && historyState === "idle" && items.length === 0 ? (
              <div data-testid="atlas-empty" className="py-10 text-center">
                <p className="text-text text-base font-semibold">{tr("Talk to Atlas")}</p>
                <p className="text-text-muted mx-auto mt-1 max-w-sm text-sm leading-relaxed">
                  {activeId === null
                    ? tr(
                        "A new conversation, separate from Telegram. Atlas has the same tools here.",
                      )
                    : tr("This conversation has no messages yet.")}
                </p>
              </div>
            ) : null}

            {items.map((item) => (
              <MessageBubble
                key={item.id}
                item={item}
                onRetry={() => retry(item)}
                retryDisabled={streaming}
              />
            ))}

            {approval === null ? null : (
              <ApprovalCard
                command={approval.command}
                description={approval.description}
                choices={approval.choices}
                {...(approval.withheld === undefined ? {} : { withheld: approval.withheld })}
                busy={approval.busy}
                error={approval.error}
                onChoose={(choice) => void answerApproval(choice)}
              />
            )}
          </div>
        </div>

        <Composer
          value={draft}
          onChange={setDraft}
          onSend={send}
          onStop={stop}
          streaming={streaming}
          disabled={unavailable}
          holdSend={historyState === "loading"}
        />
      </section>

      {drawerOpen ? (
        <SessionDrawer onClose={() => setDrawerOpen(false)}>{sessionList}</SessionDrawer>
      ) : null}

      {dialog?.kind === "rename" ? (
        <SentinelDialog
          label={tr("Rename conversation")}
          onClose={closeDialog}
          testId="atlas-rename-dialog"
          busy={dialogBusy}
        >
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void confirmRename();
            }}
          >
            <h2 className="text-text text-base font-semibold">{tr("Rename")}</h2>
            <div>
              <label className={FIELD_LABEL} htmlFor="atlas-rename">
                {tr("Conversation name")}
              </label>
              <input
                id="atlas-rename"
                data-autofocus
                className={FIELD}
                value={renameValue}
                maxLength={TITLE_MAX}
                onChange={(event) => setRenameValue(event.target.value)}
              />
            </div>
            {dialogError === null ? null : (
              <p role="alert" className="text-terracotta text-sm">
                {dialogError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={BUTTON} onClick={closeDialog}>
                {tr("Cancel")}
              </button>
              <button
                type="submit"
                className={BUTTON_PRIMARY}
                disabled={dialogBusy || renameValue.trim() === ""}
              >
                {dialogBusy ? tr("Saving…") : tr("Save")}
              </button>
            </div>
          </form>
        </SentinelDialog>
      ) : null}

      {dialog?.kind === "delete" ? (
        <SentinelDialog
          label={tr("Delete conversation")}
          onClose={closeDialog}
          testId="atlas-delete-dialog"
          busy={dialogBusy}
        >
          <div className="space-y-3">
            <h2 className="text-text text-base font-semibold">
              {tr("Delete “{title}”?", { title: dialog.session.title })}
            </h2>
            <p className="text-text-muted text-sm leading-relaxed">
              {tr(
                "The conversation is deleted in Atlas and cannot be recovered. What Atlas already did stays done.",
              )}
            </p>
            {dialogError === null ? null : (
              <p role="alert" className="text-terracotta text-sm">
                {dialogError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" data-autofocus className={BUTTON} onClick={closeDialog}>
                {tr("Cancel")}
              </button>
              <button
                type="button"
                className={BUTTON_DANGER}
                disabled={dialogBusy}
                onClick={() => void confirmDelete()}
              >
                {dialogBusy ? tr("Deleting…") : tr("Delete conversation")}
              </button>
            </div>
          </div>
        </SentinelDialog>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------------------------- */

function StatusDot({
  connection,
  streaming,
  waiting,
}: {
  readonly connection: Connection;
  readonly streaming: boolean;
  readonly waiting: boolean;
}) {
  const [label, dot, text] = waiting
    ? [tr("Waiting for your decision"), "bg-terracotta", "text-terracotta"]
    : streaming
      ? [tr("Working…"), "bg-orange motion-safe:animate-pulse", "text-orange"]
      : connection === "offline"
        ? ["Atlas offline", "bg-terracotta", "text-terracotta"]
        : connection === "misconfigured"
          ? [tr("Atlas misconfigured"), "bg-terracotta", "text-terracotta"]
          : connection === "unset"
            ? [tr("Not set up"), "bg-text-muted", "text-text-muted"]
            : connection === "ok"
              ? [tr("Available"), "bg-teal", "text-teal"]
              : [tr("Connecting…"), "bg-text-muted", "text-text-muted"];
  return (
    <p
      data-testid="atlas-status"
      data-state={waiting ? "waiting" : streaming ? "working" : connection}
      className={cx("flex shrink-0 items-center gap-1.5 text-xs", text)}
    >
      <span aria-hidden="true" className={cx("size-2 rounded-full", dot)} />
      {/* On the phone the dot carries it (the header is short of room); the words
          stay for screen readers, and the panels below say what is wrong. */}
      <span className="sr-only sm:not-sr-only">{label}</span>
    </p>
  );
}

/** This server was given no Atlas: what it is and what to set, as a fact and not as a failure. */
function NotSetUpState() {
  return (
    <div
      data-testid="atlas-not-set-up"
      className="border-border space-y-2 rounded-[var(--radius-panel)] border p-4"
    >
      <p className="text-text text-sm font-semibold">{tr("Atlas is not set up")}</p>
      <p className="text-text-muted text-sm leading-relaxed">
        {tr(
          "Atlas is an optional assistant: a Hermes agent that {app} talks to over its API. To chat with it here, set ATLAS_API_URL and ATLAS_API_KEY on the server and restart {app}. Everything else works without it.",
        )}
      </p>
    </div>
  );
}

/** Same for voice: next to the panel above, or when "Call Atlas" (`?ligar=1`) led here. */
function VoiceNotSetUp({ always }: { readonly always: boolean }) {
  const asked = useSearchParams()?.get("ligar") === "1";
  if (!always && !asked) return null;
  return (
    <div
      data-testid="atlas-voice-not-set-up"
      className="border-border space-y-2 rounded-[var(--radius-panel)] border p-4"
    >
      <p className="text-text text-sm font-semibold">{tr("Voice calls are not set up")}</p>
      <p className="text-text-muted text-sm leading-relaxed">
        {tr(
          "Voice calls with Atlas are optional. To turn them on, set GEMINI_VOICE_API_KEY (a Google Gemini API key) on the server and restart {app}.",
        )}
      </p>
    </div>
  );
}

function UnavailableState({
  connection,
  onRetry,
}: {
  readonly connection: Connection;
  readonly onRetry: () => void;
}) {
  const offline = connection === "offline";
  return (
    <div
      role="alert"
      data-testid="atlas-unavailable"
      className="border-terracotta/40 space-y-2 rounded-[var(--radius-panel)] border p-4"
    >
      <p className="text-terracotta text-sm font-semibold">
        {offline ? "Atlas offline." : tr("Atlas misconfigured.")}
      </p>
      <p className="text-text-muted text-sm leading-relaxed">
        {offline
          ? tr(
              "{app} cannot reach Atlas on the server. Telegram may still work; try again shortly.",
            )
          : tr(
              "{app} does not have the right key or address for Atlas. Check ATLAS_API_URL and ATLAS_API_KEY on the server.",
            )}
      </p>
      <button type="button" className={BUTTON} onClick={onRetry}>
        {tr("Try again")}
      </button>
    </div>
  );
}

function MessageBubble({
  item,
  onRetry,
  retryDisabled,
}: {
  readonly item: ChatItem;
  readonly onRetry: () => void;
  readonly retryDisabled: boolean;
}) {
  if (item.role === "user") {
    return (
      <div className="flex justify-end" data-testid="atlas-message" data-role="user">
        <p className="border-border bg-surface text-text max-w-[85%] rounded-[var(--radius-panel)] border px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap [overflow-wrap:anywhere]">
          {item.content}
        </p>
      </div>
    );
  }

  const tools = item.tools ?? [];
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-testid="atlas-message"
      data-role="assistant"
      data-pending={item.pending ? "true" : "false"}
    >
      {tools.length === 0 ? null : (
        <ul className="flex flex-wrap gap-1.5" aria-label={tr("Tools used")}>
          {tools.map((tool, index) => (
            <li
              key={`${tool.key}-${index}`}
              data-testid="atlas-tool"
              data-status={tool.status}
              className={cx(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-xs",
                tool.status === "failed"
                  ? "border-terracotta/50 text-terracotta"
                  : "border-orange/50 text-orange",
                tool.status === "started" ? "motion-safe:animate-pulse" : null,
              )}
            >
              <span aria-hidden="true">
                {tool.status === "started" ? "●" : tool.status === "completed" ? "✓" : "!"}
              </span>
              {tool.name}
              <span className="sr-only">
                {tool.status === "started"
                  ? tr(" (running)")
                  : tool.status === "completed"
                    ? tr(" (done)")
                    : tr(" (failed)")}
              </span>
            </li>
          ))}
        </ul>
      )}

      {item.content === "" ? (
        item.pending ? (
          <p className="text-orange text-sm motion-safe:animate-pulse">{tr("Thinking…")}</p>
        ) : null
      ) : (
        <div className="max-w-full min-w-0 [overflow-wrap:anywhere]">
          <Markdown source={item.content} className="text-text" linkHosts />
        </div>
      )}

      {item.stopped ? <p className="text-text-muted text-xs">{tr("Stopped.")}</p> : null}

      {item.error === undefined ? null : (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="text-terracotta text-sm">{item.error.message}</p>
          <button type="button" className={BUTTON} onClick={onRetry} disabled={retryDisabled}>
            {tr("Try again")}
          </button>
        </div>
      )}
    </div>
  );
}

function SessionDrawer({
  onClose,
  children,
}: {
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  useEscapeOverlay(onClose);
  return (
    <Portal>
      <div className="fixed inset-0 z-40 md:hidden">
        <button
          type="button"
          aria-label={tr("Close conversations")}
          className="absolute inset-0 bg-black/60"
          onClick={onClose}
        />
        <div
          id="atlas-drawer"
          role="dialog"
          aria-modal="true"
          aria-label={tr("Conversations with Atlas")}
          className="panel border-border absolute inset-y-0 left-0 flex w-[min(20rem,85vw)] flex-col gap-3 border-r pt-[max(0.75rem,env(safe-area-inset-top))] pr-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-text text-base font-semibold">{tr("Conversations")}</h2>
            <button type="button" className={BUTTON_QUIET} onClick={onClose}>
              {tr("Close")}
            </button>
          </div>
          {children}
        </div>
      </div>
    </Portal>
  );
}
