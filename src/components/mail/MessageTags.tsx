"use client";

/**
 * ADR-0028 D5 — the tags of one open message: neutral chips with ×, and "Etiquetar"
 * (an existing tag or a new one). Tags are torrelume's, keyed by the message's account and
 * Message-ID; a message without a Message-ID cannot be tagged.
 */
import { tr } from "@/i18n/mail";
import { useId, useState } from "react";

import { createMailTag, tagMessage, untagMessage, type MailTag } from "@/actions/mail-tags";
import { cx, FIELD } from "@/components/ui";
import type { MessageDetail } from "@/lib/mail/types";
import { safeAction } from "@/lib/safe-action";

export interface MessageTagsProps {
  readonly message: MessageDetail;
  readonly tags: readonly MailTag[];
  readonly applied: readonly string[];
  /** After any change: the caller reloads the tag list and the inbox's tag map. */
  readonly onChanged: () => void;
}

const NEW = "__new__";

export function MessageTags({ message, tags, applied, onChanged }: MessageTagsProps) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (message.messageId === null) {
    return (
      <p className="text-text-muted text-xs">
        {tr("This message has no Message-ID: it cannot have tags.")}
      </p>
    );
  }
  const messageId = message.messageId;
  const first = message.from[0];
  const target = {
    accountId: message.accountId,
    messageId,
    mailbox: message.mailbox,
    uid: message.uid,
    fromAddr: first?.address ?? null,
    fromName: first?.name || null,
    subject: message.subject || null,
    sentAt: message.date,
  };

  const run = async (action: () => Promise<{ ok: boolean; error?: { message: string } }>) => {
    setBusy(true);
    setError(null);
    const result = await safeAction(action);
    setBusy(false);
    if (!result.ok) {
      setError(("error" in result && result.error?.message) || tr("That did not work."));
      return;
    }
    onChanged();
  };

  const add = (value: string) => {
    if (value === "") return;
    if (value === NEW) {
      const name = window.prompt(tr("New tag name"));
      if (name === null || name.trim() === "") return;
      void run(async () => {
        const created = await createMailTag(name);
        if (!created.ok) return created;
        return tagMessage(target, created.tag.id);
      });
      return;
    }
    void run(() => tagMessage(target, value));
  };

  const appliedTags = tags.filter((t) => applied.includes(t.id));
  const free = tags.filter((t) => !applied.includes(t.id));

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="message-tags">
      <span className="text-text-muted text-sm">{tr("Tags")}</span>
      {appliedTags.map((tag) => (
        <span
          key={tag.id}
          className="border-border text-text inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
        >
          {tag.name}
          <button
            type="button"
            className="text-text-muted hover:text-text"
            aria-label={tr("Remove the tag {name}", { name: tag.name })}
            disabled={busy}
            onClick={() => void run(() => untagMessage(message.accountId, messageId, tag.id))}
          >
            ×
          </button>
        </span>
      ))}
      <label htmlFor={`${id}-add`} className="sr-only">
        {tr("Add tag")}
      </label>
      <select
        id={`${id}-add`}
        className={cx(FIELD, "control-sm h-8 w-auto py-0 text-xs")}
        value=""
        disabled={busy}
        onChange={(e) => add(e.target.value)}
      >
        <option value="">{tr("Add tag…")}</option>
        {free.map((tag) => (
          <option key={tag.id} value={tag.id}>
            {tag.name}
          </option>
        ))}
        <option value={NEW}>{tr("New tag…")}</option>
      </select>
      {error ? (
        <span role="alert" className="text-terracotta text-xs">
          {error}
        </span>
      ) : null}
    </div>
  );
}
