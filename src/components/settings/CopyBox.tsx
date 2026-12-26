"use client";

import { tr } from "@/i18n/pages";
import { useState } from "react";

import { BUTTON } from "@/components/ui";

/**
 * Shows a secret exactly once, with a copy button and the sentence that fits what it is: an API
 * key ("não voltará a ser mostrada") or a share link (anyone holding it gets in; revocable). Used
 * for a freshly minted API key (`createApiKey`'s plaintext return), a mandate key and a share
 * link; the value never reaches this component a second time because the server never stores or
 * re-reads it.
 */
export function CopyBox({
  value,
  kind = "key",
  englishNote = true,
}: {
  readonly value: string;
  /** What is being shown: picks the heading and the sentence under the box. */
  readonly kind?: "key" | "link";
  /**
   * Keys only. The settings page keeps its English sentence (the key may be handed to
   * someone who does not read Portuguese). The Sentinela key dialog is in the instance's language.
   */
  readonly englishNote?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API can be unavailable (insecure context, permission denied); the value is
      // still selectable text, so this is a degraded experience, not a broken one.
    }
  }

  const isKey = kind === "key";

  return (
    <div
      role="alert"
      className="rounded-control border-orange/40 bg-orange/10 mt-3 flex flex-col gap-2 border p-3"
    >
      <p className="text-orange text-sm font-medium">{isKey ? tr("Copy now") : tr("Share link")}</p>
      <div className="flex items-center gap-2">
        <code className="text-text flex-1 overflow-x-auto rounded bg-black/60 px-2 py-1.5 font-mono text-xs break-all">
          {value}
        </code>
        <button type="button" onClick={handleCopy} className={BUTTON}>
          {copied ? tr("Copied") : tr("Copy")}
        </button>
      </div>
      <p className="text-text-muted text-xs leading-relaxed">
        {isKey
          ? tr("This key will not be shown again. Store it in a secrets manager.")
          : tr(
              "Anyone with this link gets in without signing in. You can revoke it whenever you want.",
            )}
        {isKey && englishNote ? (
          <span className="block">
            This key will not be shown again. Store it in a secrets manager.
          </span>
        ) : null}
      </p>
    </div>
  );
}
