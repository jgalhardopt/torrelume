"use client";

/**
 * The top bar's search control. It opens the ⌘K palette (projects, tasks,
 * boards, tags and every page) instead of leaving for `/search`. Whatever is typed,
 * the palette ends with "Pesquisar «q» em tudo", the full search page, so the button searches on
 * every page (on the `(admin)` pages it has no names of its own to match). From 60rem it carries
 * its word and its key.
 */
import { tr } from "@/i18n/common";
import { BUTTON_QUIET, Kbd, cx } from "@/components/ui";
import { openCommandPalette } from "./CommandPalette";
import { NavIcon } from "./nav-icons";

export function SearchButton() {
  return (
    <button
      type="button"
      onClick={(event) => {
        // Safari does not focus a clicked button; focusing it first makes it the element
        // the palette returns focus to when it closes, in every browser.
        event.currentTarget.focus();
        openCommandPalette();
      }}
      aria-haspopup="dialog"
      aria-keyshortcuts="Meta+K Control+K"
      aria-label={tr("Search", undefined, "verb")}
      title={tr("Search (⌘K)")}
      data-testid="search-button"
      className={cx(BUTTON_QUIET, "px-2.5 pointer-coarse:min-w-11 wide:px-3")}
    >
      <NavIcon name="search" />
      <span aria-hidden="true" className="hidden wide:inline">
        {tr("Search", undefined, "verb")}
      </span>
      <span aria-hidden="true" className="hidden wide:inline-flex">
        <Kbd>⌘K</Kbd>
      </span>
    </button>
  );
}
