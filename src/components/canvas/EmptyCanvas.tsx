"use client";

/**
 * The canvas with no project on it. A new owner sees the first steps; somebody who hid them, or who
 * is past them and has archived every project, sees the dim cloud and the way to a new one. The
 * layer lets the pointer through to the canvas; only its controls take it.
 */
import { tr } from "@/i18n/canvas";

import { NewProjectButton } from "@/components/projects";
import { FirstSteps, useFirstStepsHidden } from "@/components/shell/FirstSteps";
import { BUTTON } from "@/components/ui";
import type { FirstStepsDone } from "@/lib/sala/first-steps";

export function EmptyCanvas({
  firstSteps,
  owner = true,
}: {
  readonly firstSteps: FirstStepsDone | null;
  readonly owner?: boolean;
}) {
  const hidden = useFirstStepsHidden();
  return (
    <div className="torrelume-canvas__empty" data-testid="canvas-empty">
      {firstSteps !== null && !hidden ? (
        <FirstSteps
          done={firstSteps}
          home
          className="pointer-events-auto w-[calc(100%-2rem)] max-w-lg"
        />
      ) : (
        <>
          <div aria-hidden className="torrelume-canvas__empty-cloud pulse-low" />
          {owner ? (
            <>
              <p className="text-text-muted text-sm">{tr("Create your first project")}</p>
              <NewProjectButton
                className={`${BUTTON} pointer-events-auto`}
                testId="canvas-empty-project"
                labelled
              />
            </>
          ) : (
            <p
              className="text-text-muted max-w-sm px-4 text-center text-sm"
              data-testid="no-projects"
            >
              {tr("You have no projects yet. {owner} decides which ones you can open.")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
