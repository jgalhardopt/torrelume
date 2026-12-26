"use client";

/**
 * One "Novo" menu instead of three top-bar buttons of equal weight.
 *
 * New task and New project are offered on every page. A task is written in Triage, whose drawer opens
 * here or, on a page without it, after the way to the list. Novo board and Nova região only make sense where they
 * land: on the canvas, at its viewport centre. So they are offered on the home page's canvas view
 * from 40rem up, and not in the list, on a secondary page, or on a phone (no canvas editing on the
 * phone; the canvas hides the same tools there).
 *
 * The three buttons are the same components as before (`data-testid` kept); each owns its dialog,
 * which is why the menu stays mounted while closed (`NavMenu`).
 */
import { tr } from "@/i18n/common";
import Link from "next/link";
import { useId } from "react";
import { NewBoardButton } from "@/components/boards";
import { askForNewTask } from "@/components/inbox";
import { NewProjectButton } from "@/components/projects";
import { NewRegionButton } from "@/components/regions";
import { BUTTON_PRIMARY, cx } from "@/components/ui";
import { usePhone } from "@/hooks/usePhone";
import { NavIcon } from "./nav-icons";
import { INBOX_HREF } from "./nav-items";
import { MENU_ITEM, MenuPopover, useMenu } from "./NavMenu";
import type { ShellNavValue } from "./ShellNav";

export function NewMenu({ nav }: { readonly nav: ShellNavValue }) {
  const phone = usePhone();
  const id = useId();
  const menu = useMenu();
  const canvasTools = nav.home && nav.view === "canvas" && !phone;

  return (
    <>
      <button
        type="button"
        onClick={(event) => menu.toggle(event.currentTarget, "below-end")}
        aria-expanded={menu.open}
        aria-controls={id}
        aria-label={tr("New")}
        title={tr("New")}
        data-testid="new-menu"
        className={cx(BUTTON_PRIMARY, "gap-1 px-2.5 wide:px-3")}
      >
        <NavIcon name="plus" />
        {/* Under 60rem the bar needs the room (the phone bar now carries the comms
            icons and Ligar too): the "+" says it there. */}
        <span aria-hidden="true" className="hidden wide:inline">
          {tr("New")}
        </span>
        <NavIcon name="chevron" className="hidden size-3.5 opacity-70 wide:block" />
      </button>

      <MenuPopover id={id} menu={menu} label={tr("New")} testId="new-menu-panel">
        {nav.openInbox === null ? (
          <Link
            href={INBOX_HREF}
            prefetch={false}
            className={MENU_ITEM}
            data-testid="new-task"
            onClick={() => {
              askForNewTask();
              menu.close();
            }}
          >
            {tr("New task")}
          </Link>
        ) : (
          <button
            type="button"
            className={MENU_ITEM}
            data-testid="new-task"
            onClick={() => {
              askForNewTask();
              menu.close();
              nav.openInbox?.();
            }}
          >
            {tr("New task")}
          </button>
        )}
        {/* Off the home page the new project opens on a clean URL. */}
        <NewProjectButton className={MENU_ITEM} home={nav.home} />
        {canvasTools ? (
          <>
            <NewBoardButton className={MENU_ITEM} />
            <NewRegionButton className={MENU_ITEM} />
          </>
        ) : null}
      </MenuPopover>
    </>
  );
}
