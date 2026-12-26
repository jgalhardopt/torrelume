"use client";

/**
 * ADR-0024 — Correio: the unified inbox, one message, the composer and the accounts.
 *
 * The page renders the accounts (a database read); the inbox is asked for after paint, because
 * every inbox read is an IMAP login per account (a second or more) and must not hold the page.
 * Four states for the list (ADR-0022 D9): skeleton, empty, error (with "Tentar de novo"), full; an
 * account that failed shows its own line while the others still list.
 *
 * Layout: from 60rem the list and the message sit side by side; under it the phone shows one at a
 * time (list → message → "Voltar à lista"), and the composer takes the message's place.
 */
import { tr } from "@/i18n/mail";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { locateLinkedEmail } from "@/actions/crm-links";
import { getDrafts, getMessage, getUnifiedInbox, openDraft, type MessageRef } from "@/actions/mail";
import {
  deleteMailTag,
  listMailTags,
  listTaggedMessages,
  locateTaggedMessage,
  renameMailTag,
  tagsForMessages,
  type MailTag,
  type TaggedMessage,
} from "@/actions/mail-tags";
import { runMailRulesNow } from "@/actions/mail-rules";
import { tagKey } from "@/lib/mail/tag-key";
import {
  BUTTON,
  BUTTON_PRIMARY,
  Chip,
  cx,
  EmptyState,
  ErrorState,
  Skeleton,
} from "@/components/ui";
import type { MailAccount, MessageDetail, MessageSummary, UnifiedInbox } from "@/lib/mail/types";
import { safeAction } from "@/lib/safe-action";
import { markMailUnreadStale } from "@/components/shell/useMailUnread";

import { AccountsPanel } from "./AccountsPanel";
import { Composer } from "./Composer";
import { draftFor, draftFromSaved, type ComposeMode, type Draft } from "./draft";
import { InboxList, messageKey } from "./InboxList";
import { MessageView } from "./MessageView";
import { RulesPanel } from "./RulesPanel";
import { ScheduledList } from "./ScheduledList";

export interface MailPanelProps {
  readonly initialAccounts: readonly MailAccount[];
  /** An email linked to a project to open first (`/correio?interacao=<id>`). */
  readonly openInteraction?: string | null;
}

type InboxState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | ({ status: "ready"; missing: { id: string; label: string }[] } & UnifiedInbox);

type DraftsState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      drafts: MessageSummary[];
      errors: { accountId: string; label: string; message: string }[];
    };

/** A saved draft's attachment, fetched again as a File so the next save carries it itself. */
async function fetchAttachmentFile(
  ref: MessageRef,
  a: { index: number; filename: string; contentType: string },
): Promise<File> {
  const q = new URLSearchParams({
    account: ref.accountId,
    mailbox: ref.mailbox,
    uid: String(ref.uid),
    index: String(a.index),
  });
  const res = await fetch(`/api/mail/attachment?${q.toString()}`, { credentials: "same-origin" });
  if (!res.ok)
    throw new Error(tr("Could not read the attachment {filename}.", { filename: a.filename }));
  return new File([await res.blob()], a.filename, { type: a.contentType });
}

/** A stored tagged message as a list row (the folder and UID are the hint it was tagged at). */
function taggedSummary(t: TaggedMessage): MessageSummary {
  return {
    accountId: t.accountId,
    mailbox: t.mailbox,
    uid: t.uid,
    messageId: t.messageId,
    from: t.fromAddr ? [{ name: t.fromName ?? "", address: t.fromAddr }] : [],
    to: [],
    subject: t.subject ?? "",
    date: t.sentAt,
    receivedAt: t.sentAt,
    seen: true,
    flagged: false,
    hasAttachments: false,
  };
}

type Detail =
  | { status: "loading"; key: string }
  | { status: "error"; key: string; message: string }
  | { status: "ready"; key: string; message: MessageDetail };

function merge(a: readonly MessageSummary[], b: readonly MessageSummary[]): MessageSummary[] {
  const seen = new Set(a.map(messageKey));
  return [...a, ...b.filter((m) => !seen.has(messageKey(m)))];
}

export function MailPanel({ initialAccounts, openInteraction = null }: MailPanelProps) {
  const [accounts, setAccounts] = useState<MailAccount[]>([...initialAccounts]);
  const [tab, setTab] = useState<"inbox" | "drafts" | "outbox" | "rules" | "accounts">(
    initialAccounts.length === 0 ? "accounts" : "inbox",
  );
  const [inbox, setInbox] = useState<InboxState>({ status: "loading" });
  const [detail, setDetail] = useState<Detail | null>(null);
  const [compose, setCompose] = useState<{ mode: ComposeMode; draft: Draft } | null>(null);
  const [loadingMore, startMore] = useTransition();
  const [sentNote, setSentNote] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<DraftsState>({ status: "loading" });
  /** Every tag, the tags of the listed messages, and the tag the list is filtered by. */
  const [tags, setTags] = useState<readonly MailTag[]>([]);
  const [tagMap, setTagMap] = useState<Readonly<Record<string, readonly string[]>>>({});
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [tagged, setTagged] = useState<
    | { status: "loading" }
    | { status: "error"; message: string }
    | { status: "ready"; messages: MessageSummary[] }
  >({ status: "loading" });

  const loadTags = useCallback(() => {
    void safeAction(() => listMailTags()).then((r) => {
      if (r.ok) setTags(r.tags);
    });
  }, []);

  const loadTagMap = useCallback((messages: readonly MessageSummary[]) => {
    const refs = messages
      .filter((m) => m.messageId !== null)
      .map((m) => ({ accountId: m.accountId, messageId: m.messageId as string }));
    if (refs.length === 0) return;
    void safeAction(() => tagsForMessages(refs)).then((r) => {
      if (r.ok) setTagMap((current) => ({ ...current, ...r.byMessage }));
    });
  }, []);

  const loadTagged = useCallback(
    (tagId: string) => {
      setTagged({ status: "loading" });
      void safeAction(() => listTaggedMessages(tagId)).then((r) => {
        if (!r.ok) {
          setTagged({ status: "error", message: r.error.message });
          return;
        }
        const messages = r.messages.map(taggedSummary);
        setTagged({ status: "ready", messages });
        loadTagMap(messages);
      });
    },
    [loadTagMap],
  );

  const tagNamesOf = (m: MessageSummary): readonly string[] => {
    if (m.messageId === null) return [];
    const ids = tagMap[tagKey(m.accountId, m.messageId)] ?? [];
    return tags.filter((t) => ids.includes(t.id)).map((t) => t.name);
  };

  /** After a tag change on the open message: the names, the counts, and the filtered list. */
  const refreshTags = (message: MessageDetail) => {
    loadTags();
    if (message.messageId !== null) {
      const refs = [{ accountId: message.accountId, messageId: message.messageId }];
      void safeAction(() => tagsForMessages(refs)).then((r) => {
        if (!r.ok) return;
        const key = tagKey(message.accountId, message.messageId as string);
        setTagMap((current) => ({ ...current, [key]: r.byMessage[key] ?? [] }));
      });
    }
    if (tagFilter !== null) loadTagged(tagFilter);
  };
  const [draftNote, setDraftNote] = useState<string | null>(null);
  /**
   * Whose turn the message pane is: every click that fills it takes a new number, and an answer that
   * arrives under an older one is dropped (a slow draft must not replace what is being written).
   */
  const pane = useRef(0);
  const takePane = (): number => {
    pane.current += 1;
    return pane.current;
  };
  /** Bumped to read "Agendados" again. */
  const [outboxKey, setOutboxKey] = useState(0);

  /** ADR-0028 D3 — every account's Drafts folder, newest first. */
  const loadDrafts = useCallback(() => {
    setDrafts({ status: "loading" });
    void safeAction(() => getDrafts()).then((result) =>
      setDrafts(
        result.ok
          ? { status: "ready", drafts: result.drafts, errors: result.errors }
          : { status: "error", message: result.error.message },
      ),
    );
  }, []);

  /**
   * "Continuar": open a saved draft in the composer, with its attachments attached again. `note`
   * stays above the list once it is open (an edited scheduled message says it is no longer due).
   */
  const continueDraft = async (
    m: Pick<MessageSummary, "accountId" | "mailbox" | "uid">,
    note: string | null = null,
  ) => {
    const mine = takePane();
    setDetail(null);
    setCompose(null);
    setDraftNote(tr("Opening draft…"));
    const ref = { accountId: m.accountId, mailbox: m.mailbox, uid: m.uid };
    const result = await safeAction(() => openDraft(ref));
    if (mine !== pane.current) return; // something else was opened meanwhile
    if (!result.ok) {
      setDraftNote(result.error.message);
      return;
    }
    try {
      const files = await Promise.all(
        result.draft.attachments.map((a) => fetchAttachmentFile(ref, a)),
      );
      if (mine !== pane.current) return;
      setDraftNote(note);
      setCompose({ mode: "draft", draft: draftFromSaved(result.draft, files) });
    } catch (err) {
      if (mine !== pane.current) return;
      setDraftNote(err instanceof Error ? err.message : tr("Could not open the draft."));
    }
  };

  const labels = Object.fromEntries(accounts.map((a) => [a.id, a.label]));

  const generation = useRef(0);

  /** Reads the inbox; the state only changes once the answer is in, and only the latest read wins. */
  const fetchInbox = useCallback((): Promise<void> => {
    const mine = ++generation.current;
    return safeAction(() => getUnifiedInbox()).then((result) => {
      if (mine !== generation.current) return;
      if (!result.ok) {
        setInbox({ status: "error", message: result.error.message });
        return;
      }
      const { ok: _ok, ...rest } = result;
      setInbox({ status: "ready", ...rest });
    });
  }, []);

  const load = () => {
    setInbox({ status: "loading" });
    setMoreError(null);
    void fetchInbox();
  };

  useEffect(() => {
    if (initialAccounts.length === 0) return;
    void fetchInbox();
    loadTags();
    // The rules look at what arrived since their last run; when they changed something
    // (a tag, a read mark, a move) the inbox and the tags are read again.
    void safeAction(() => runMailRulesNow()).then((r) => {
      if (r.ok && r.counts.tagged + r.counts.read + r.counts.moved > 0) {
        void fetchInbox();
        loadTags();
      }
    });
  }, [initialAccounts.length, fetchInbox, loadTags]);

  useEffect(() => {
    if (inbox.status === "ready") loadTagMap(inbox.messages);
  }, [inbox, loadTagMap]);

  // "Abrir no Correio" from a project: find the linked email by its Message-ID (it may
  // have moved since it was linked) and open it beside the inbox, once.
  const openedLinked = useRef(false);
  useEffect(() => {
    if (openInteraction === null || openedLinked.current || initialAccounts.length === 0) return;
    openedLinked.current = true;
    const key = `interacao ${openInteraction}`;
    void (async () => {
      setDetail({ status: "loading", key });
      const located = await safeAction(() => locateLinkedEmail(openInteraction));
      if (!located.ok) {
        const message = located.error.message;
        setDetail((d) => (d?.key === key ? { status: "error", key, message } : d));
        return;
      }
      const result = await safeAction(() => getMessage(located.ref));
      setDetail((d) => {
        if (d?.key !== key) return d;
        return result.ok
          ? { status: "ready", key, message: result.message }
          : { status: "error", key, message: result.error.message };
      });
    })();
  }, [openInteraction, initialAccounts.length]);

  const loadMore = () =>
    startMore(async () => {
      if (inbox.status !== "ready") return;
      const read = generation.current;
      const result = await safeAction(() => getUnifiedInbox(inbox.cursors));
      // The list was read again meanwhile: this page continues one that is gone.
      if (read !== generation.current) return;
      if (!result.ok) {
        setMoreError(result.error.message);
        return;
      }
      setMoreError(null);
      // Onto the list as it is now: a message read or archived meanwhile stays so.
      setInbox((now) =>
        now.status === "ready"
          ? {
              ...now,
              messages: merge(now.messages, result.messages),
              cursors: { ...now.cursors, ...result.cursors },
              errors: result.errors,
            }
          : now,
      );
    });

  const patchSummary = (ref: MessageRef, patch: Partial<MessageSummary>) =>
    setInbox((s) =>
      s.status === "ready"
        ? {
            ...s,
            messages: s.messages.map((m) =>
              messageKey(m) === messageKey(ref) ? { ...m, ...patch } : m,
            ),
          }
        : s,
    );

  const open = async (m: MessageSummary, opts: { locate?: boolean } = {}) => {
    const key = messageKey(m);
    takePane();
    setDraftNote(null);
    setCompose(null);
    setSentNote(null);
    setDetail({ status: "loading", key });
    let ref = { accountId: m.accountId, mailbox: m.mailbox, uid: m.uid };
    if (opts.locate && m.messageId !== null) {
      // A tagged message may have moved since it was tagged: find it by its Message-ID.
      const messageId = m.messageId;
      const located = await safeAction(() => locateTaggedMessage({ ...ref, messageId }));
      if (!located.ok) {
        setDetail((d) =>
          d?.key === key ? { status: "error", key, message: located.error.message } : d,
        );
        return;
      }
      ref = located.ref;
    }
    const result = await safeAction(() => getMessage(ref));
    setDetail((d) => {
      if (d?.key !== key) return d; // another message was opened meanwhile
      return result.ok
        ? { status: "ready", key, message: result.message }
        : { status: "error", key, message: result.error.message };
    });
    if (result.ok && result.message.seen) {
      patchSummary(ref, { seen: true });
      markMailUnreadStale(); // The bar's figure follows.
    }
  };

  const startCompose = (mode: ComposeMode) => {
    const parent = detail?.status === "ready" ? detail.message : null;
    takePane();
    setDraftNote(null);
    setSentNote(null);
    setCompose({ mode, draft: draftFor(mode, accounts, parent) });
  };

  const hasMore = inbox.status === "ready" && Object.values(inbox.cursors).some((c) => c !== null);
  const paneOpen = detail !== null || compose !== null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tr("View")}>
        <Chip selected={tab === "inbox"} onClick={() => setTab("inbox")}>
          {tr("Inbox")}
        </Chip>
        {accounts.length > 0 ? (
          <Chip selected={tab === "rules"} onClick={() => setTab("rules")}>
            {tr("Rules")}
          </Chip>
        ) : null}
        {accounts.length > 0 ? (
          <Chip
            selected={tab === "drafts"}
            onClick={() => {
              setTab("drafts");
              setDetail(null);
              loadDrafts();
            }}
          >
            {tr("Drafts")}
          </Chip>
        ) : null}
        {accounts.length > 0 ? (
          <Chip
            selected={tab === "outbox"}
            onClick={() => {
              setTab("outbox");
              setDetail(null);
              setOutboxKey((k) => k + 1);
            }}
          >
            {tr("Scheduled")}
          </Chip>
        ) : null}
        <Chip selected={tab === "accounts"} onClick={() => setTab("accounts")}>
          {tr("Accounts")}
        </Chip>
        {tab !== "accounts" && tab !== "rules" && accounts.length > 0 ? (
          <span className="ml-auto flex gap-2">
            <button
              type="button"
              className={BUTTON}
              onClick={() =>
                tab === "drafts"
                  ? loadDrafts()
                  : tab === "outbox"
                    ? setOutboxKey((k) => k + 1)
                    : load()
              }
            >
              {tr("Refresh")}
            </button>
            <button type="button" className={BUTTON_PRIMARY} onClick={() => startCompose("new")}>
              {tr("New message")}
            </button>
          </span>
        ) : null}
      </div>

      {tab === "inbox" && tags.length > 0 ? (
        <TagFilter
          tags={tags}
          selected={tagFilter}
          onSelect={(id) => {
            setTagFilter(id);
            setDetail(null);
            if (id !== null) loadTagged(id);
          }}
          onChanged={() => {
            loadTags();
            if (tagFilter !== null) loadTagged(tagFilter);
          }}
          onDeleted={(id) => {
            if (tagFilter === id) setTagFilter(null);
            loadTags();
          }}
        />
      ) : null}

      {tab === "rules" ? (
        <RulesPanel accounts={accounts} tags={tags} />
      ) : tab === "accounts" ? (
        <AccountsPanel
          accounts={accounts}
          startAdding={accounts.length === 0}
          onChange={(next) => {
            setAccounts(next);
            if (next.length > 0) load();
          }}
        />
      ) : accounts.length === 0 ? (
        <EmptyState
          framed
          title={tr("No mail accounts yet")}
          description={tr("Add an account to see mail from all mailboxes here.")}
          action={
            <button type="button" className={BUTTON_PRIMARY} onClick={() => setTab("accounts")}>
              {tr("Add account")}
            </button>
          }
        />
      ) : (
        <div className="wide:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] xwide:grid-cols-[minmax(0,28rem)_minmax(0,1fr)] grid gap-4">
          <section
            aria-label={tr("Unified inbox")}
            className={cx(
              "border-border rounded-panel min-w-0 overflow-hidden border",
              paneOpen && "max-wide:hidden",
            )}
          >
            {tab === "drafts" ? (
              <DraftsList
                state={drafts}
                note={draftNote}
                labels={labels}
                selectedKey={
                  compose?.draft.draftRef
                    ? messageKey({ accountId: compose.draft.accountId, ...compose.draft.draftRef })
                    : null
                }
                onRetry={loadDrafts}
                onSelect={(m) => void continueDraft(m)}
              />
            ) : null}
            {tab === "outbox" ? (
              <ScheduledList
                labels={labels}
                reloadKey={outboxKey}
                onEdited={(ref) => {
                  setTab("drafts");
                  loadDrafts();
                  if (ref.uid === null) {
                    setDraftNote(
                      tr("The message moved to Drafts. Open it here to schedule it again."),
                    );
                    return;
                  }
                  void continueDraft(
                    { accountId: ref.accountId, mailbox: ref.mailbox, uid: ref.uid },
                    tr(
                      "This message is no longer scheduled: schedule it again or send it. If you close, it stays in Drafts.",
                    ),
                  );
                }}
              />
            ) : null}
            {tab === "inbox" && tagFilter !== null ? (
              tagged.status === "loading" ? (
                <Skeleton
                  variant="table-rows"
                  rows={4}
                  columns={1}
                  label={tr("Loading messages with this tag")}
                />
              ) : tagged.status === "error" ? (
                <ErrorState
                  title={tr("Could not read the messages with this tag.")}
                  description={tagged.message}
                />
              ) : tagged.messages.length === 0 ? (
                <EmptyState
                  title={tr("No messages with this tag")}
                  description={tr("Tag a message when you open it.")}
                />
              ) : (
                <InboxList
                  messages={tagged.messages}
                  accountLabels={labels}
                  selectedKey={detail?.key ?? null}
                  onSelect={(m) => void open(m, { locate: true })}
                  hasMore={false}
                  loadingMore={false}
                  onLoadMore={() => {}}
                  tagNames={tagNamesOf}
                />
              )
            ) : null}
            {tab === "drafts" || (tab === "inbox" && tagFilter !== null) ? null : sentNote ? (
              <p role="status" className="text-teal border-border border-b px-3 py-2 text-sm">
                {sentNote}
              </p>
            ) : null}
            {tab === "drafts" ||
            tab === "outbox" ||
            (tab === "inbox" && tagFilter !== null) ? null : inbox.status === "loading" ? (
              <Skeleton variant="table-rows" rows={8} columns={1} label={tr("Loading mail")} />
            ) : inbox.status === "error" ? (
              <ErrorState
                title={tr("Could not read the mail.")}
                description={inbox.message}
                action={
                  <button type="button" className={BUTTON} onClick={() => load()}>
                    {tr("Try again")}
                  </button>
                }
              />
            ) : (
              <>
                {inbox.errors.map((e) => (
                  <p key={e.accountId} role="status" className="text-terracotta px-3 py-2 text-sm">
                    {e.label}: {e.message}
                  </p>
                ))}
                {inbox.missing.map((a) => (
                  <p key={a.id} role="status" className="text-terracotta px-3 py-2 text-sm">
                    {tr("{label}: no saved password. Edit the account in Accounts.", {
                      label: a.label,
                    })}
                  </p>
                ))}
                {inbox.messages.length === 0 ? (
                  <EmptyState
                    title={tr("Inbox empty")}
                    description={tr(
                      "New mail from your accounts shows here. Use Refresh to check for new messages.",
                    )}
                  />
                ) : (
                  <InboxList
                    messages={inbox.messages}
                    accountLabels={labels}
                    selectedKey={detail?.key ?? null}
                    onSelect={(m) => void open(m)}
                    tagNames={tagNamesOf}
                    hasMore={hasMore}
                    loadingMore={loadingMore}
                    onLoadMore={loadMore}
                  />
                )}
                {moreError ? (
                  <p role="alert" className="text-terracotta px-3 py-2 text-sm">
                    {moreError}
                  </p>
                ) : null}
              </>
            )}
          </section>

          <section
            aria-label={compose ? tr("Compose") : tr("Message")}
            className={cx(
              "border-border rounded-panel wide:min-h-[36rem] flex min-w-0 flex-col border",
              !paneOpen && "max-wide:hidden",
            )}
          >
            {compose ? (
              <Composer
                key={`${compose.mode}-${compose.draft.draftRef?.uid ?? detail?.key ?? "new"}`}
                mode={compose.mode}
                accounts={accounts}
                initial={compose.draft}
                onClose={() => {
                  setCompose(null);
                  if (tab === "drafts") loadDrafts();
                }}
                onSent={(note) => {
                  setCompose(null);
                  setSentNote(note);
                  if (tab === "drafts") loadDrafts();
                  if (tab === "outbox") setOutboxKey((k) => k + 1);
                }}
              />
            ) : detail === null ? (
              <EmptyState
                className="my-auto"
                title={tr("No message open")}
                description={tr("Choose a message from the list to read it here.")}
              />
            ) : detail.status === "loading" ? (
              <div className="p-4">
                <Skeleton variant="block" height="20rem" label={tr("Opening message")} />
              </div>
            ) : detail.status === "error" ? (
              <ErrorState
                title={tr("Could not open the message.")}
                description={detail.message}
                action={
                  <button type="button" className={BUTTON} onClick={() => setDetail(null)}>
                    {tr("Back to list")}
                  </button>
                }
              />
            ) : (
              <MessageView
                key={detail.key}
                message={detail.message}
                accountLabel={labels[detail.message.accountId] ?? tr("Account")}
                onBack={() => setDetail(null)}
                onCompose={startCompose}
                onMoved={(ref) => {
                  setDetail(null);
                  setInbox((s) =>
                    s.status === "ready"
                      ? {
                          ...s,
                          messages: s.messages.filter((m) => messageKey(m) !== messageKey(ref)),
                        }
                      : s,
                  );
                }}
                onFlagsChanged={(ref, flags) => patchSummary(ref, flags)}
                tags={tags}
                appliedTagIds={
                  detail.message.messageId === null
                    ? []
                    : (tagMap[tagKey(detail.message.accountId, detail.message.messageId)] ?? [])
                }
                onTagsChanged={() => refreshTags(detail.message)}
              />
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** ADR-0028 D3 — the Drafts folders of every account; a draft opens in the composer. */
function DraftsList({
  state,
  note,
  labels,
  selectedKey,
  onRetry,
  onSelect,
}: {
  readonly state: DraftsState;
  readonly note: string | null;
  readonly labels: Readonly<Record<string, string>>;
  readonly selectedKey: string | null;
  readonly onRetry: () => void;
  readonly onSelect: (m: MessageSummary) => void;
}) {
  return (
    <div data-testid="drafts-list">
      {note ? (
        <p role="status" className="text-text-muted border-border border-b px-3 py-2 text-sm">
          {note}
        </p>
      ) : null}
      {state.status === "loading" ? (
        <Skeleton variant="table-rows" rows={4} columns={1} label={tr("Loading drafts")} />
      ) : state.status === "error" ? (
        <ErrorState
          title={tr("Could not read the drafts.")}
          description={state.message}
          action={
            <button type="button" className={BUTTON} onClick={onRetry}>
              {tr("Try again")}
            </button>
          }
        />
      ) : (
        <>
          {state.errors.map((e) => (
            <p key={e.accountId} role="status" className="text-terracotta px-3 py-2 text-sm">
              {e.label}: {e.message}
            </p>
          ))}
          {state.drafts.length === 0 ? (
            <EmptyState
              title={tr("No drafts")}
              description={tr("Drafts saved here, in Gmail or on your phone show in this list.")}
            />
          ) : (
            <InboxList
              messages={state.drafts}
              show="to"
              accountLabels={labels}
              selectedKey={selectedKey}
              onSelect={onSelect}
              hasMore={false}
              loadingMore={false}
              onLoadMore={() => {}}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Filter the list by one tag; rename or delete tags under "Gerir". */
function TagFilter({
  tags,
  selected,
  onSelect,
  onChanged,
  onDeleted,
}: {
  readonly tags: readonly MailTag[];
  readonly selected: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onChanged: () => void;
  readonly onDeleted: (id: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tr("Tags")}>
      <span className="text-text-muted text-sm">{tr("Tags")}</span>
      <Chip selected={selected === null} onClick={() => onSelect(null)}>
        {tr("All")}
      </Chip>
      {tags.map((tag) => (
        <Chip
          key={tag.id}
          selected={selected === tag.id}
          count={tag.count}
          onClick={() => onSelect(tag.id)}
        >
          {tag.name}
        </Chip>
      ))}
      <details className="text-sm">
        <summary className="text-text-muted cursor-pointer">{tr("Manage")}</summary>
        <ul className="mt-2 flex flex-col gap-1">
          {tags.map((tag) => (
            <li key={tag.id} className="flex items-center gap-2">
              <span className="text-text">{tag.name}</span>
              <button
                type="button"
                className={cx(BUTTON, "control-sm")}
                onClick={() => {
                  const name = window.prompt(tr("New name"), tag.name);
                  if (name === null || name.trim() === "" || name === tag.name) return;
                  void safeAction(() => renameMailTag(tag.id, name)).then((r) => {
                    setError(r.ok ? null : r.error.message);
                    if (r.ok) onChanged();
                  });
                }}
              >
                {tr("Rename")}
              </button>
              <button
                type="button"
                className={cx(BUTTON, "control-sm")}
                onClick={() => {
                  if (
                    !window.confirm(
                      tr('Delete the tag "{name}"? The messages stay where they are.', {
                        name: tag.name,
                      }),
                    )
                  )
                    return;
                  void safeAction(() => deleteMailTag(tag.id)).then((r) => {
                    setError(r.ok ? null : r.error.message);
                    if (r.ok) onDeleted(tag.id);
                  });
                }}
              >
                {tr("Delete")}
              </button>
            </li>
          ))}
        </ul>
        {error ? (
          <p role="alert" className="text-terracotta mt-1 text-xs">
            {error}
          </p>
        ) : null}
      </details>
    </div>
  );
}
