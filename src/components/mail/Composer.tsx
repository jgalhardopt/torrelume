"use client";

/**
 * ADR-0024 D4 — Nova mensagem / Responder / Responder a todos / Reencaminhar.
 * ADR-0028 D1–D2 — a formatted editor; the server adds the account's signature and the
 * quoted original and writes the plain-text twin. Sends through `POST /api/mail/send` as multipart form data,
 * not a Server Action: attachments go up to 20 MB together and an action body stops at 1 MB. A
 * forward lists the original's attachments, ticked; the server attaches them from the original.
 * ADR-0028 D4 — "Agendar envio" sends the same request with `sendAt` (a date and time in
 * the instance's zone); the server builds the message now and the outbox timer sends it then.
 */
import { tr } from "@/i18n/mail";
import { useEffect, useId, useRef, useState } from "react";

import { getScheduleWarning } from "@/actions/mail-outbox";
import { BUTTON, BUTTON_PRIMARY, FIELD, FIELD_LABEL } from "@/components/ui";
import { timeZone } from "@/i18n/config";
import { localDate, localTime, zoneCity, zonedDateTime } from "@/lib/calendar/time";
import {
  MAX_SEND_ATTACHMENT_BYTES,
  MAX_SEND_FILES,
  type DraftRef,
  type DraftRequest,
  type DraftResponse,
  type SendRequest,
  type SendResponse,
} from "@/lib/mail/send-contract";
import type { MailAccount } from "@/lib/mail/types";
import { momentPhrase } from "@/lib/mail/when";
import { safeAction } from "@/lib/safe-action";

import { formatBytes, splitAddresses, type ComposeMode, type Draft } from "./draft";
import { RichEditor } from "./RichEditor";
import { defaultWhen } from "./schedule";

export interface ComposerProps {
  readonly mode: ComposeMode;
  readonly accounts: readonly MailAccount[];
  readonly initial: Draft;
  readonly onClose: () => void;
  /** The message went out; `note` is what to tell the user (and whom the server refused). */
  readonly onSent: (note: string) => void;
}

const TITLES: Record<ComposeMode, string> = {
  new: tr("New message"),
  reply: tr("Reply"),
  replyAll: tr("Reply all"),
  forward: tr("Forward"),
  draft: tr("Draft"),
};

/** ADR-0028 D3 — save after this long without a change. */
export const AUTOSAVE_MS = 5000;
/** Above this much in attachments, save only on request and on close. */
export const AUTOSAVE_MAX_BYTES = 5 * 1024 * 1024;

async function postJson<T>(
  url: string,
  init: RequestInit,
): Promise<T | { ok: false; error: { code: string; message: string } }> {
  try {
    const res = await fetch(url, { ...init, credentials: "same-origin" });
    const body = (await res.json().catch(() => null)) as T | null;
    if (body && typeof body === "object" && "ok" in body) return body;
    return {
      ok: false,
      error: {
        code: "internal_error",
        message: tr("The server responded {status}.", { status: res.status }),
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "internal_error", message: tr("No connection to the server. Try again.") },
    };
  }
}

/** `POST /api/mail/draft` (ADR-0028 D3): the same multipart body as a send. */
export function postDraft(request: DraftRequest, files: readonly File[]) {
  const form = new FormData();
  form.set("message", JSON.stringify(request));
  for (const file of files) form.append("files", file);
  return postJson<DraftResponse>("/api/mail/draft", { method: "POST", body: form });
}

/** `DELETE /api/mail/draft`: discard a saved draft. */
export function discardDraft(accountId: string, ref: DraftRef) {
  return postJson<{ ok: true }>("/api/mail/draft", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId, ...ref }),
  });
}

const timeNow = () => localTime(new Date(), timeZone());

export async function postSend(
  request: SendRequest,
  files: readonly File[],
): Promise<SendResponse> {
  const form = new FormData();
  form.set("message", JSON.stringify(request));
  for (const file of files) form.append("files", file);
  try {
    const res = await fetch("/api/mail/send", {
      method: "POST",
      body: form,
      credentials: "same-origin",
    });
    const body = (await res.json().catch(() => null)) as SendResponse | null;
    if (body && typeof body === "object" && "ok" in body) return body;
    return {
      ok: false,
      error: {
        code: "internal_error",
        message: tr("The server responded {status}.", { status: res.status }),
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "internal_error", message: tr("No connection to the server. Try again.") },
    };
  }
}

export function Composer({ mode, accounts, initial, onClose, onSent }: ComposerProps) {
  const id = useId();
  const [draft, setDraft] = useState<Draft>(initial);
  const [showCopies, setShowCopies] = useState(initial.cc !== "" || initial.bcc !== "");
  const [files, setFiles] = useState<File[]>(() => [...(initial.files ?? [])]);
  const [forwarded, setForwarded] = useState<ReadonlySet<number>>(
    new Set(initial.forward?.attachments.map((a) => a.index) ?? []),
  );
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** ADR-0028 D4 — the "Agendar envio" row, and the date and time it holds. */
  const [scheduling, setScheduling] = useState(false);
  const [when, setWhen] = useState(defaultWhen);
  /** Said in the "Agendar envio" row while nothing on the server sends scheduled messages. */
  const [runnerWarning, setRunnerWarning] = useState<string | null>(null);
  /**
   * ADR-0028 D2 — the "De" account's signature goes under the message unless the owner unticks it. A
   * continued draft already holds its signature in the body, so it starts unticked.
   */
  const [withSignature, setWithSignature] = useState(mode !== "draft");
  /** ADR-0028 D3 — the saved copy in the Drafts folder, and what the composer says about it. */
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const draftRef = useRef<DraftRef | null>(initial.draftRef ?? null);
  /** The draft this composer was opened from; one made in Gmail or on the phone is never replaced by a save. */
  const origin = useRef<DraftRef | null>(initial.draftRef ?? null);
  /** Autosave stops when the server cannot say where the copy went (each save would add one). */
  const [autoOff, setAutoOff] = useState(false);
  const [changes, setChanges] = useState(0);
  const saving = useRef<Promise<void> | null>(null);
  const saveAgain = useRef(false);
  const finished = useRef(false);
  const account = accounts.find((a) => a.id === draft.accountId);
  const signature = account?.signatureHtml ?? null;
  const fileInput = useRef<HTMLInputElement>(null);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setChanges((n) => n + 1);
  };

  const total = files.reduce((n, f) => n + f.size, 0);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files, ...Array.from(list)];
    if (next.length + forwarded.size > MAX_SEND_FILES) {
      setError(tr("Up to {MAX_SEND_FILES} attachments.", { MAX_SEND_FILES }));
      return;
    }
    if (next.reduce((n, f) => n + f.size, 0) > MAX_SEND_ATTACHMENT_BYTES) {
      setError(tr("Attachments exceed 20 MB."));
      return;
    }
    setError(null);
    setFiles(next);
    setChanges((n) => n + 1);
    if (fileInput.current) fileInput.current.value = "";
  };

  /** What a send or a draft carries, from the current state. */
  const buildRequest = (): SendRequest => ({
    accountId: draft.accountId,
    to: splitAddresses(draft.to),
    cc: splitAddresses(draft.cc),
    bcc: splitAddresses(draft.bcc),
    subject: draft.subject,
    text: "",
    html: draft.html,
    signature: withSignature && signature !== null,
    ...(draft.quote ? { quote: draft.quote } : {}),
    ...(draft.inReplyTo ? { inReplyTo: draft.inReplyTo } : {}),
    ...(draft.references && draft.references.length > 0 ? { references: draft.references } : {}),
    ...(draft.forward
      ? {
          forward: {
            mailbox: draft.forward.mailbox,
            uid: draft.forward.uid,
            attachments: [...forwarded],
          },
        }
      : {}),
  });

  const isEmpty =
    draft.to.trim() === "" &&
    draft.cc.trim() === "" &&
    draft.bcc.trim() === "" &&
    draft.subject.trim() === "" &&
    draft.html.replace(/<[^>]*>/g, "").trim() === "" &&
    files.length === 0;

  // The latest request and files, for the save that runs when the composer closes.
  const latest = useRef({ build: buildRequest, files, isEmpty });
  latest.current = { build: buildRequest, files, isEmpty };

  const pendingChanges = useRef(0);
  pendingChanges.current = changes;
  /** The change count the last save started from. */
  const savedAt = useRef(0);

  /** Save to Drafts; one save at a time, and one more after it when something changed meanwhile. */
  const saveDraftNow = async (): Promise<void> => {
    if (finished.current) return;
    if (saving.current) {
      saveAgain.current = true;
      return saving.current;
    }
    const run = (async () => {
      savedAt.current = pendingChanges.current;
      setSaveNote(tr("Saving draft…"));
      const { build, files: attached } = latest.current;
      const result = await postDraft(
        { ...build(), ...(draftRef.current ? { replaces: draftRef.current } : {}) },
        attached,
      );
      if (result.ok) {
        if (result.uid !== null) {
          draftRef.current = { mailbox: result.mailbox, uid: result.uid };
          setSaveNote(tr("Draft saved at {value}.", { value: timeNow() }));
        } else {
          setAutoOff(true);
          setSaveNote(
            tr('Draft saved at {value}. Autosave stopped: use "Save draft".', { value: timeNow() }),
          );
        }
      } else {
        setSaveNote(tr("Draft not saved: {message}", { message: result.error.message }));
      }
    })();
    saving.current = run;
    await run;
    saving.current = null;
    if (saveAgain.current) {
      saveAgain.current = false;
      await saveDraftNow();
    }
  };
  const saveRef = useRef(saveDraftNow);
  saveRef.current = saveDraftNow;

  // Autosave: AUTOSAVE_MS after the last change, unless there is nothing to keep, the server lost
  // track of the copy, or the attachments are big (each save uploads them all again).
  const heavy = total > AUTOSAVE_MAX_BYTES;
  useEffect(() => {
    if (changes === 0 || isEmpty || autoOff || heavy) return;
    const timer = setTimeout(() => void saveRef.current(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [changes, isEmpty, autoOff, heavy]);

  /** Best effort: the original draft from Gmail or the phone, once its message is sent or discarded. */
  const dropOrigin = async () => {
    const first = origin.current;
    const current = draftRef.current;
    if (first && !(current && first.mailbox === current.mailbox && first.uid === current.uid)) {
      await discardDraft(draft.accountId, first).catch(() => undefined);
    }
  };

  // Closing the composer with unsaved changes saves them once more (fire and forget).
  useEffect(
    () => () => {
      if (finished.current || latest.current.isEmpty || pendingChanges.current === savedAt.current)
        return;
      void saveRef.current();
    },
    [],
  );

  const discard = async () => {
    if (draftRef.current) {
      if (!window.confirm(tr("Delete this draft from the Drafts folder?"))) return;
      finished.current = true; // no autosave from here on
      if (saving.current) await saving.current;
      const ref = draftRef.current;
      const result = await discardDraft(draft.accountId, ref);
      if (!result.ok) {
        finished.current = false;
        setError(result.error.message);
        return;
      }
      await dropOrigin();
    } else if (!isEmpty && !window.confirm(tr("Discard this message?"))) {
      return;
    }
    finished.current = true;
    onClose();
  };

  /** Sends now, or with `sendAt` puts the message in the outbox (ADR-0028 D4). */
  const submit = async (sendAt?: string) => {
    const request = buildRequest();
    if (request.to.length + (request.cc?.length ?? 0) + (request.bcc?.length ?? 0) === 0) {
      setError(tr("Add at least one recipient."));
      return;
    }
    setError(null);
    setSending(true);
    finished.current = true; // no autosave while sending, nor after
    // A save in flight finishes first, so the copy deleted after sending is the newest one.
    if (saving.current) await saving.current;
    const result = await postSend(
      {
        ...request,
        ...(draftRef.current ? { draft: draftRef.current } : {}),
        ...(sendAt ? { sendAt, ...(runnerWarning ? { withoutRunner: true } : {}) } : {}),
      },
      files,
    );
    setSending(false);
    if (!result.ok) {
      finished.current = false;
      const details = result.error.details as { reason?: string } | undefined;
      if (details?.reason === "no_runner") setRunnerWarning(result.error.message);
      else setError(result.error.message);
      return;
    }
    await dropOrigin();
    if (result.scheduledAt) {
      onSent(
        tr("Message scheduled for {scheduledAt}. It is in Scheduled.", {
          scheduledAt: momentPhrase(result.scheduledAt),
        }),
      );
      return;
    }
    const rejected = result.rejected ?? [];
    onSent(
      rejected.length > 0
        ? tr("Message sent, but the server refused: {value}.", { value: rejected.join(", ") })
        : tr("Message sent."),
    );
  };

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    void submit();
  };

  const toggleSchedule = () => {
    const opening = !scheduling;
    setScheduling(opening);
    if (!opening) return;
    // The server checks again when the message arrives; an unanswered question warns of nothing.
    void safeAction(() => getScheduleWarning()).then((r) => {
      if (r.ok) setRunnerWarning(r.warning);
    });
  };

  const schedule = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(when.date) || !/^\d{2}:\d{2}$/.test(when.time)) {
      setError(tr("Enter the send date and time."));
      return;
    }
    const at = zonedDateTime(when.date, when.time, timeZone());
    if (at.getTime() <= Date.now()) {
      setError(tr("That time has passed."));
      return;
    }
    void submit(at.toISOString());
  };

  const input = (key: "to" | "cc" | "bcc" | "subject", label: string) => (
    <div>
      <label htmlFor={`${id}-${key}`} className={FIELD_LABEL}>
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        className={FIELD}
        value={draft[key]}
        onChange={(e) => set(key, e.target.value)}
        autoComplete="off"
        {...(key === "subject" ? {} : { inputMode: "email" as const })}
      />
    </div>
  );

  return (
    <form onSubmit={send} aria-label={TITLES[mode]} className="flex flex-col gap-3 p-4" noValidate>
      <h2 className="text-text text-xl font-semibold">{TITLES[mode]}</h2>

      <div>
        <label htmlFor={`${id}-account`} className={FIELD_LABEL}>
          {tr("From")}
        </label>
        <select
          id={`${id}-account`}
          className={FIELD}
          value={draft.accountId}
          // A reply or a forward goes out from the account it came to.
          disabled={mode !== "new"}
          onChange={(e) => set("accountId", e.target.value)}
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label} ({a.email})
            </option>
          ))}
        </select>
      </div>

      {input("to", tr("To"))}
      {showCopies ? (
        <>
          {input("cc", "Cc")}
          {input("bcc", "Bcc")}
        </>
      ) : (
        <button
          type="button"
          className="text-teal self-start text-sm underline-offset-2 hover:underline"
          onClick={() => setShowCopies(true)}
        >
          {tr("Add Cc and Bcc")}
        </button>
      )}
      {input("subject", tr("Subject"))}

      <div>
        <p className={FIELD_LABEL} id={`${id}-text-label`}>
          {tr("Message")}
        </p>
        <RichEditor
          label={tr("Message")}
          initialHtml={initial.html}
          disabled={sending}
          onChange={(html) => set("html", html)}
        />
      </div>

      {signature !== null ? (
        <div className="flex flex-col gap-1" data-testid="composer-signature">
          <label className="text-text flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={withSignature}
              onChange={(e) => {
                setWithSignature(e.target.checked);
                setChanges((n) => n + 1);
              }}
            />
            {tr("Include the signature of")} {account?.label}
          </label>
          {withSignature ? (
            <div
              className="mail-signature text-text-muted border-border border-l-2 pl-3 text-sm"
              // Sanitised by the server with the outgoing allowlist before it was stored (D2).
              dangerouslySetInnerHTML={{ __html: signature }}
            />
          ) : null}
        </div>
      ) : null}

      {draft.quote ? (
        <details className="text-sm" data-testid="composer-quote">
          <summary className="text-text-muted cursor-pointer">
            {draft.quote.kind === "reply"
              ? tr("Quoted message (goes at the end)")
              : tr("Forwarded message (goes at the end)")}
          </summary>
          <pre className="text-text-muted mt-2 max-h-60 overflow-auto font-sans whitespace-pre-wrap">
            {draft.quote.intro}
            {"\n"}
            {draft.quote.text}
          </pre>
        </details>
      ) : null}

      {draft.forward && draft.forward.attachments.length > 0 ? (
        <fieldset className="flex flex-col gap-1">
          <legend className={FIELD_LABEL}>{tr("Attachments from the original message")}</legend>
          {draft.forward.attachments.map((a) => (
            <label key={a.index} className="text-text flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={forwarded.has(a.index)}
                onChange={(e) => {
                  const next = new Set(forwarded);
                  if (e.target.checked) next.add(a.index);
                  else next.delete(a.index);
                  setForwarded(next);
                  setChanges((n) => n + 1);
                }}
              />
              {a.filename}
            </label>
          ))}
        </fieldset>
      ) : null}

      <div className="flex flex-col gap-2">
        <label htmlFor={`${id}-files`} className={FIELD_LABEL}>
          {tr("Attachments (up to 20 MB total)")}
        </label>
        <input
          id={`${id}-files`}
          ref={fileInput}
          type="file"
          multiple
          className="text-text-muted text-sm"
          onChange={(e) => addFiles(e.target.files)}
        />
        {files.length > 0 ? (
          <ul className="flex flex-col gap-1" aria-label={tr("Attachments to send")}>
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center gap-2 text-sm">
                <span className="text-text truncate">{f.name}</span>
                <span className="text-text-muted font-mono text-xs tabular-nums">
                  {formatBytes(f.size)}
                </span>
                <button
                  type="button"
                  className="text-text-muted hover:text-terracotta text-xs"
                  aria-label={tr("Remove {name}", { name: f.name })}
                  onClick={() => {
                    setFiles(files.filter((_, j) => j !== i));
                    setChanges((n) => n + 1);
                  }}
                >
                  {tr("Remove", undefined, "detach")}
                </button>
              </li>
            ))}
            <li className="text-text-muted text-xs">
              {tr("Total: {size}", { size: formatBytes(total) })}
            </li>
          </ul>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      ) : null}

      {scheduling ? (
        <fieldset
          className="border-border flex flex-wrap items-end gap-3 rounded-md border p-3"
          data-testid="composer-schedule"
        >
          <legend className={FIELD_LABEL}>
            {tr("Send on ({city} time)", { city: zoneCity() })}
          </legend>
          <div>
            <label htmlFor={`${id}-send-date`} className={FIELD_LABEL}>
              {tr("Day")}
            </label>
            <input
              id={`${id}-send-date`}
              type="date"
              className={FIELD}
              value={when.date}
              min={localDate(new Date(), timeZone())}
              onChange={(e) => setWhen((w) => ({ ...w, date: e.target.value }))}
            />
          </div>
          <div>
            <label htmlFor={`${id}-send-time`} className={FIELD_LABEL}>
              {tr("Time")}
            </label>
            <input
              id={`${id}-send-time`}
              type="time"
              className={FIELD}
              value={when.time}
              onChange={(e) => setWhen((w) => ({ ...w, time: e.target.value }))}
            />
          </div>
          <button type="button" className={BUTTON_PRIMARY} disabled={sending} onClick={schedule}>
            {sending ? tr("Scheduling…") : runnerWarning ? tr("Schedule anyway") : tr("Schedule")}
          </button>
          {runnerWarning ? (
            <p role="alert" className="text-terracotta basis-full text-sm">
              {runnerWarning}
            </p>
          ) : null}
        </fieldset>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={sending}>
          {sending ? tr("Sending…") : tr("Send")}
        </button>
        <button
          type="button"
          className={BUTTON}
          aria-expanded={scheduling}
          disabled={sending}
          onClick={toggleSchedule}
        >
          {tr("Schedule send")}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={sending || isEmpty}
          onClick={() => void saveDraftNow()}
        >
          {tr("Save draft")}
        </button>
        <button type="button" className={BUTTON} onClick={() => void discard()} disabled={sending}>
          {tr("Discard")}
        </button>
        {saveNote ? (
          <span role="status" className="text-text-muted self-center text-xs">
            {saveNote}
          </span>
        ) : null}
      </div>
    </form>
  );
}
