"use client";

/**
 * The first-run checklist: project, task, agent key. It stands at the top of the Control room until
 * the three are done, and in the middle of the canvas while there is no project. "Hide" is kept in
 * this browser (`localStorage`); there is nothing to store on the server.
 */
import { tr } from "@/i18n/common";
import Link from "next/link";
import { useSyncExternalStore, type ReactNode } from "react";

import { NewProjectButton } from "@/components/projects";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx } from "@/components/ui";
import type { FirstStepsDone } from "@/lib/sala/first-steps";

import { INBOX_HREF } from "./nav-items";

const HIDDEN_KEY = "torrelume.first-steps.hidden";
const HIDDEN_EVENT = "torrelume:first-steps-hidden";

function readHidden(): boolean {
  try {
    return window.localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

let hiddenHere = false;

function hide(): void {
  hiddenHere = true;
  try {
    window.localStorage.setItem(HIDDEN_KEY, "1");
  } catch {
    // Private mode: hidden until the page is loaded again.
  }
  window.dispatchEvent(new Event(HIDDEN_EVENT));
}

const subscribe = (notify: () => void): (() => void) => {
  window.addEventListener(HIDDEN_EVENT, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(HIDDEN_EVENT, notify);
    window.removeEventListener("storage", notify);
  };
};

/**
 * Hidden on the server and until the browser has answered: whoever hid the list must not see it
 * flash on every page load.
 */
export function useFirstStepsHidden(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hiddenHere || readHidden(),
    () => true,
  );
}

/** For the tests: forget what "Hide" set in this module. */
export function resetFirstSteps(): void {
  hiddenHere = false;
}

function Step({
  number,
  done,
  title,
  text,
  action,
}: {
  readonly number: number;
  readonly done: boolean;
  readonly title: string;
  readonly text: ReactNode;
  readonly action: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3 py-3" data-done={done}>
      <span
        aria-hidden="true"
        className={cx(
          "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums",
          done ? "border-teal/60 bg-teal/10 text-teal" : "border-border text-text-muted",
        )}
      >
        {done ? "✓" : number}
      </span>
      <div className="min-w-0 flex-1">
        <p className={cx("text-sm font-medium", done ? "text-text-muted" : "text-text")}>
          {title}
          {done ? <span className="sr-only">{tr(", done")}</span> : null}
        </p>
        {done ? null : <p className="text-text-muted text-sm leading-relaxed">{text}</p>}
      </div>
      {done ? null : <div className="shrink-0">{action}</div>}
    </li>
  );
}

export interface FirstStepsProps {
  readonly done: FirstStepsDone;
  /** On the home page the new project opens over the canvas that is already there. */
  readonly home: boolean;
  readonly className?: string;
}

export function FirstSteps({ done, home, className }: FirstStepsProps) {
  const hidden = useFirstStepsHidden();
  if (hidden) return null;

  const next = !done.project ? "project" : !done.task ? "task" : "key";
  const button = (step: typeof next): string => (step === next ? BUTTON_PRIMARY : BUTTON);

  return (
    <section
      aria-labelledby="first-steps-title"
      data-testid="first-steps"
      className={cx("panel rounded-panel px-4 py-4 text-left sm:px-5", className)}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="first-steps-title" className="text-text text-base font-semibold">
            {tr("Get started with {app}")}
          </h2>
          <p className="text-text-muted text-sm">
            {tr("Three steps, and this page starts to fill up.")}
          </p>
        </div>
        <button
          type="button"
          onClick={hide}
          aria-label={tr("Hide the first steps")}
          className={cx(BUTTON_QUIET, "-mt-1 -mr-2 shrink-0")}
        >
          {tr("Hide")}
        </button>
      </header>

      <ol className="divide-border mt-2 divide-y">
        <Step
          number={1}
          done={done.project}
          title={tr("Create your first project")}
          text={tr("A project is a cloud on the canvas. Its tasks, notes and reports live in it.")}
          action={
            <NewProjectButton
              home={home}
              className={button("project")}
              testId="first-steps-project"
              labelled
            />
          }
        />
        <Step
          number={2}
          done={done.task}
          title={tr("Add your first task")}
          text={tr("Write it in Triage and file it later, or add it inside a project.")}
          action={
            <Link href={INBOX_HREF} prefetch={false} className={button("task")}>
              {tr("Open Triage")}
            </Link>
          }
        />
        <Step
          number={3}
          done={done.key}
          title={tr("Create your first agent key")}
          text={
            <>
              {tr("With it, an agent or a script reads and updates your tasks through the API.")}{" "}
              <Link
                href="/settings#agents"
                prefetch={false}
                className="text-teal focus-visible:ring-teal rounded-[2px] underline underline-offset-2 outline-none focus-visible:ring-2"
              >
                {tr("Add the agent first")}
              </Link>
            </>
          }
          action={
            <Link href="/settings#api-keys" prefetch={false} className={button("key")}>
              {tr("Create a key")}
            </Link>
          }
        />
      </ol>

      <p className="text-text-muted border-border border-t pt-3 text-sm">
        {tr("Everything else is in the")}{" "}
        <Link
          href="/manual"
          prefetch={false}
          className="text-teal focus-visible:ring-teal rounded-[2px] underline underline-offset-2 outline-none focus-visible:ring-2"
        >
          {tr("manual", undefined, "link")}
        </Link>
        .
      </p>
    </section>
  );
}
