"use client";

/**
 * Top-bar "new project" control.
 *
 * The new cloud is created at the canvas's current viewport centre, published by `CanvasView`
 * through `./viewport-center` rather than imported directly — that keeps this component (and
 * `src/components/canvas/**`, owned by another agent right now) free of a cross-import. Until
 * the canvas starts publishing, `getViewportCenter()` answers the same `{ x: 0, y: 0 }` origin
 * new projects already default to.
 *
 * On success the URL gains `?project=<newId>` so the slide-over opens the new cloud immediately
 * (`SlideOver` reads the same param), and `router.refresh()` re-runs the server loader so the
 * canvas has the row before the panel needs it — `createProject` already calls
 * `revalidatePath('/')`, but that only marks the cache stale; a client-driven navigation still
 * needs its own refresh to pick it up on this render.
 */
import { tr } from "@/i18n/work";
import { useCallback, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { createProject } from "@/actions/projects";
import { useToast } from "@/components/shell/Toaster";
import { BUTTON_PRIMARY } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";
import { ProjectModal, type ProjectModalValues } from "./ProjectModal";
import { getViewportCenter } from "./viewport-center";

const PROJECT_PARAM = "project";

export interface NewProjectButtonProps {
  className?: string;
  /**
   * `false` off the home page (the shell's Novo menu on an `(admin)` page): the new
   * project then opens on a clean `/?project=<id>`. Carrying that page's query along turned
   * `/search?q=foo` into the list filtered by "foo" (`q` is the list's search param), and the
   * refresh re-rendered the page about to be left.
   */
  home?: boolean;
  /** The first-run checklist shows a second button beside the menu's. */
  testId?: string;
  /** Always the word, also on a phone, where the bar has room for a "+" only. */
  labelled?: boolean;
}

export function NewProjectButton({
  className,
  home = true,
  testId = "new-project-button",
  labelled = false,
}: NewProjectButtonProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const toast = useToast();

  const handleSubmit = useCallback(
    (values: ProjectModalValues): void => {
      setError(null);
      startTransition(async () => {
        const center = getViewportCenter();
        const result = await safeAction(() =>
          createProject({
            name: values.name,
            ...(values.slug.length > 0 ? { slug: values.slug } : {}),
            description: values.description,
            position: center,
          }),
        );

        if (!result.ok) {
          setError(result.error.message);
          return;
        }

        setOpen(false);
        toast.success(tr("Project created."));
        const params = new URLSearchParams(home ? searchParams.toString() : "");
        params.set(PROJECT_PARAM, result.id);
        // Off the home page the navigation itself renders the canvas fresh, new project included.
        if (home) router.refresh();
        router.replace(`/?${params.toString()}`, { scroll: false });
      });
    },
    [home, router, searchParams, toast],
  );

  return (
    <>
      <button
        type="button"
        className={className ?? `${BUTTON_PRIMARY} min-w-11 shrink-0 justify-center sm:min-w-0`}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tr("New project")}
        data-testid={testId}
      >
        {/* Below `sm` the bar has room for a `+` only; `aria-label` keeps the name. */}
        {labelled ? null : (
          <span aria-hidden="true" className="tb-glyph text-base leading-none">
            +
          </span>
        )}
        <span aria-hidden="true" className={labelled ? undefined : "tb-label"}>
          {tr("New project")}
        </span>
      </button>

      {open ? (
        <ProjectModal
          pending={isPending}
          error={error}
          onSubmit={handleSubmit}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
