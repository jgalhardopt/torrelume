"use client";

/**
 * ADR-0024 D3 — one message. The HTML body (already sanitised on the server) is shown
 * only inside `<iframe sandbox srcdoc>`: no `allow-scripts`, no `allow-same-origin`, no
 * `allow-forms` (`MAIL_IFRAME_SANDBOX`), so it runs no script, has an opaque origin and inherits
 * the app's CSP (`img-src 'self' data: …`) as a second wall. Remote images are held back; "Mostrar
 * imagens" asks the server to fetch them and gets the body back with them inlined as `data:` URLs.
 * A plain-text message is shown as text, outside any frame.
 *
 * The frame cannot be sized to its content (that would need script or same-origin access), so it
 * takes the pane's height and scrolls on its own.
 */
import { tr } from "@/i18n/mail";
import { useState, useTransition } from "react";

import {
  moveMailMessage,
  setMessageFlags,
  showRemoteImages,
  type MessageRef,
} from "@/actions/mail";
import type { MailTag } from "@/actions/mail-tags";
import { useToast } from "@/components/shell/Toaster";
import { BUTTON, BUTTON_QUIET, cx } from "@/components/ui";
import { formatDateTime } from "@/lib/format";
import { formatAddress } from "@/lib/mail/reply";
import { buildSrcdoc, MAIL_IFRAME_SANDBOX } from "@/lib/mail/srcdoc";
import type { MailAddress, MessageDetail } from "@/lib/mail/types";
import { safeAction } from "@/lib/safe-action";
import { markMailUnreadStale } from "@/components/shell/useMailUnread";

import type { ComposeMode } from "./draft";
import { formatBytes } from "./draft";
import { MessageProjects, type ProjectPickerMode } from "./MessageProjects";
import { MessageTags } from "./MessageTags";

export interface MessageViewProps {
  readonly message: MessageDetail;
  readonly accountLabel: string;
  readonly onBack: () => void;
  readonly onCompose: (mode: Exclude<ComposeMode, "new">) => void;
  /** The message left this folder (archived or deleted). */
  readonly onMoved: (ref: MessageRef) => void;
  readonly onFlagsChanged: (ref: MessageRef, flags: { seen?: boolean; flagged?: boolean }) => void;
  /** Every tag, the ones on this message, and a callback after a change. */
  readonly tags?: readonly MailTag[];
  readonly appliedTagIds?: readonly string[];
  readonly onTagsChanged?: () => void;
}

function Addresses({ label, list }: { label: string; list: readonly MailAddress[] }) {
  if (list.length === 0) return null;
  return (
    <div className="flex gap-2 text-sm">
      <dt className="text-text-muted shrink-0">{label}</dt>
      <dd className="text-text min-w-0 break-words">{list.map(formatAddress).join(", ")}</dd>
    </div>
  );
}

export function attachmentUrl(message: MessageDetail, index: number): string {
  const q = new URLSearchParams({
    account: message.accountId,
    mailbox: message.mailbox,
    uid: String(message.uid),
    index: String(index),
  });
  return `/api/mail/attachment?${q.toString()}`;
}

export function MessageView({
  message,
  accountLabel,
  onBack,
  onCompose,
  onMoved,
  onFlagsChanged,
  tags = [],
  appliedTagIds = [],
  onTagsChanged = () => {},
}: MessageViewProps) {
  const toast = useToast();
  const ref: MessageRef = {
    accountId: message.accountId,
    mailbox: message.mailbox,
    uid: message.uid,
  };
  const [html, setHtml] = useState(message.sanitizedHtml);
  const [held, setHeld] = useState(message.remoteImageCount);
  const [flagged, setFlagged] = useState(message.flagged);
  const [imagesError, setImagesError] = useState<string | null>(null);
  const [busy, startBusy] = useTransition();
  /** The project picker open under the toolbar ("Associar a projeto" / "Criar tarefa"). */
  const [picker, setPicker] = useState<ProjectPickerMode | null>(null);
  const [loadingImages, startImages] = useTransition();

  const run = (
    call: () => Promise<{ ok: boolean; error?: { message: string } }>,
    done: string,
    after?: () => void,
  ) =>
    startBusy(async () => {
      const result = await safeAction(call);
      if (!result.ok) {
        toast.error(("error" in result && result.error?.message) || tr("That did not work."));
        return;
      }
      toast.success(done);
      markMailUnreadStale(); // Read state or folder changed: the bar's figure follows.
      after?.();
    });

  const showImages = () =>
    startImages(async () => {
      setImagesError(null);
      const result = await safeAction(() => showRemoteImages(ref));
      if (!result.ok) {
        setImagesError(result.error.message);
        return;
      }
      setHtml(result.html);
      setHeld(result.remoteImageCount);
      if (result.remoteImageCount > 0) {
        setImagesError(
          result.remoteImageCount === 1
            ? tr("One image could not be shown (https only, up to 2 MB each).")
            : tr("{n} images could not be shown (https only, up to 2 MB each).", {
                n: result.remoteImageCount,
              }),
        );
      }
    });

  const regular = message.attachments.filter((a) => !a.inline);

  return (
    <article
      aria-label={message.subject || tr("Message without subject")}
      className="flex h-full flex-col"
    >
      <header className="border-border flex flex-col gap-3 border-b p-4">
        <button
          type="button"
          className={cx(BUTTON_QUIET, "self-start wide:hidden")}
          onClick={onBack}
        >
          {tr("← Back to list")}
        </button>
        <h2 className="text-text text-xl font-semibold break-words">
          {message.subject || tr("(no subject)")}
        </h2>
        <dl className="flex flex-col gap-1">
          <Addresses label={tr("From")} list={message.from} />
          <Addresses label={tr("To")} list={message.to} />
          <Addresses label="Cc" list={message.cc} />
          <div className="flex gap-2 text-sm">
            <dt className="text-text-muted shrink-0">{tr("Date")}</dt>
            <dd className="text-text font-mono text-xs leading-5 tabular-nums">
              {formatDateTime(message.date)}
            </dd>
          </div>
          <div className="flex gap-2 text-sm">
            <dt className="text-text-muted shrink-0">{tr("Account")}</dt>
            <dd className="text-text">{accountLabel}</dd>
          </div>
        </dl>
        <MessageTags
          message={message}
          tags={tags}
          applied={appliedTagIds}
          onChanged={onTagsChanged}
        />
        <div role="toolbar" aria-label={tr("Message actions")} className="flex flex-wrap gap-2">
          <button type="button" className={BUTTON} onClick={() => onCompose("reply")}>
            {tr("Reply")}
          </button>
          <button type="button" className={BUTTON} onClick={() => onCompose("replyAll")}>
            {tr("Reply all")}
          </button>
          <button type="button" className={BUTTON} onClick={() => onCompose("forward")}>
            {tr("Forward")}
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() =>
              run(
                () => moveMailMessage(ref, "archive"),
                tr("Message archived."),
                () => onMoved(ref),
              )
            }
          >
            {tr("Archive")}
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() =>
              run(
                () => moveMailMessage(ref, "trash"),
                tr("Message moved to trash."),
                () => onMoved(ref),
              )
            }
          >
            {tr("Delete")}
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() =>
              run(
                () => setMessageFlags(ref, { seen: false }),
                tr("Marked as unread."),
                () => onFlagsChanged(ref, { seen: false }),
              )
            }
          >
            {tr("Mark as unread")}
          </button>
          <button
            type="button"
            className={cx(BUTTON, flagged && "text-terracotta border-terracotta/60")}
            aria-pressed={flagged}
            disabled={busy}
            onClick={() => {
              const next = !flagged;
              run(
                () => setMessageFlags(ref, { flagged: next }),
                next ? tr("Message flagged.") : tr("Flag removed."),
                () => {
                  setFlagged(next);
                  onFlagsChanged(ref, { flagged: next });
                },
              );
            }}
          >
            {flagged ? tr("Remove flag") : tr("Flag")}
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            aria-expanded={picker === "task"}
            onClick={() => setPicker((p) => (p === "task" ? null : "task"))}
          >
            {tr("Create task from this email")}
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            aria-expanded={picker === "link"}
            onClick={() => setPicker((p) => (p === "link" ? null : "link"))}
          >
            {tr("Link to project")}
          </button>
        </div>
        <MessageProjects
          key={`${message.accountId} ${message.mailbox} ${message.uid}`}
          message={message}
          mode={picker}
          onClose={() => setPicker(null)}
        />
      </header>

      {message.formattingOmitted ? (
        <p role="status" className="text-text-muted border-border border-b px-4 py-2 text-sm">
          {tr("This message's formatting is too heavy to show here. This is its text only.")}
        </p>
      ) : null}
      {html !== null && held > 0 ? (
        <div
          className="border-orange/40 bg-orange/10 flex flex-wrap items-center gap-3 border-b px-4 py-2 text-sm"
          data-testid="images-bar"
        >
          <span className="text-text">
            {held === 1
              ? tr("A remote image was blocked.")
              : tr("{held} remote images were blocked.", { held })}{" "}
            {tr("Loading them tells the sender you opened the message.")}
          </span>
          <button type="button" className={BUTTON} onClick={showImages} disabled={loadingImages}>
            {loadingImages ? tr("Loading…") : tr("Show images")}
          </button>
        </div>
      ) : null}
      {imagesError ? (
        <p role="status" className="text-terracotta px-4 py-2 text-sm">
          {imagesError}
        </p>
      ) : null}

      <div className="flex min-h-[24rem] flex-1 flex-col">
        {html !== null ? (
          <iframe
            title={tr("Message content", undefined, "frame")}
            sandbox={MAIL_IFRAME_SANDBOX}
            srcDoc={buildSrcdoc(html)}
            referrerPolicy="no-referrer"
            className="min-h-[24rem] w-full flex-1 border-0"
          />
        ) : (
          <pre className="text-text p-4 font-sans text-sm break-words whitespace-pre-wrap">
            {message.text || tr("(message with no text)")}
          </pre>
        )}
      </div>

      {regular.length > 0 ? (
        <section aria-label={tr("Attachments")} className="border-border border-t p-4">
          <h3 className="label mb-2">{tr("Attachments")}</h3>
          <ul className="flex flex-col gap-1">
            {regular.map((a) => (
              <li key={a.index} className="flex items-center gap-2 text-sm">
                <a
                  href={attachmentUrl(message, a.index)}
                  download={a.filename}
                  className="text-teal underline-offset-2 hover:underline"
                >
                  {a.filename}
                </a>
                <span className="text-text-muted font-mono text-xs tabular-nums">
                  {formatBytes(a.size)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}
