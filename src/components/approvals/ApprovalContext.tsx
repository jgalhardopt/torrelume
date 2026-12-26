"use client";

/** What the agent wrote to explain its request: markdown, cut to a few lines when it is long. */
import { tr } from "@/i18n/work";
import { useId, useState } from "react";

import { BUTTON_QUIET, cx } from "@/components/ui";
import { Markdown } from "@/lib/markdown";

/** About what the cut height shows; shorter text is never cut. */
const isLong = (source: string): boolean =>
  source.length > 600 || source.trim().split("\n").length > 10;

export function ApprovalContext({ source }: { readonly source: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (source.trim() === "") return null;
  const cut = isLong(source) && !open;

  return (
    <div data-testid="approval-context">
      <div
        id={id}
        className={cx(
          "min-w-0 overflow-x-auto",
          cut && "max-h-44 overflow-y-hidden [mask-image:linear-gradient(black_70%,transparent)]",
        )}
      >
        <Markdown source={source} />
      </div>
      {isLong(source) ? (
        <button
          type="button"
          className={cx(BUTTON_QUIET, "mt-1")}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? tr("Show less") : tr("Show all the context")}
        </button>
      ) : null}
    </div>
  );
}
