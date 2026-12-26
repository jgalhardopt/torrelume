"use client";

/**
 * "Saltar para o conteúdo": the first stop of the Tab order on every signed-in
 * page, so a keyboard user does not walk the nine stops of the bar before the content. Hidden
 * until it has the focus.
 *
 * A click handler rather than a bare `#conteudo` jump: a fragment navigation adds a history entry
 * the App Router does not own (it can reload the page on Back), and the content column is a
 * scroll box of its own. It focuses `<main id="conteudo" tabIndex={-1}>`, which `AdminShell`'s
 * layout and `Workspace` both render.
 */
import { tr } from "@/i18n/common";
import type { MouseEvent } from "react";
import { cx } from "@/components/ui";
import { CONTENT_ID } from "./content-id";

function skip(event: MouseEvent<HTMLAnchorElement>): void {
  const main = document.getElementById(CONTENT_ID);
  if (main === null) return;
  event.preventDefault();
  main.focus({ preventScroll: true });
  main.scrollIntoView?.({ block: "start" });
}

export function SkipLink() {
  return (
    <a
      href={`#${CONTENT_ID}`}
      onClick={skip}
      data-testid="skip-link"
      className={cx(
        "sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[80]",
        "panel rounded-control control text-text text-sm focus:inline-flex focus:items-center focus:px-3",
        "outline-none focus-visible:ring-2 focus-visible:ring-teal",
      )}
    >
      {tr("Skip to content")}
    </a>
  );
}
