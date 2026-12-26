"use client";

/**
 * Everything you can do to one board, in one dialog: rename, recolour, set the image,
 * choose which projects it groups, delete it.
 *
 * Opened from the canvas (double-click a board card, or the edit glyph that appears on hover)
 * and from the settings manager. It portals to `document.body` for the reason
 * `src/components/portal.tsx` documents: the canvas pane creates its own stacking context and a
 * `fixed z-50` panel mounted inside it ends up *under* React Flow.
 *
 * The image reuses the cover pipeline verbatim (`makeVariants` → signed upload → commit), so a
 * 4 MB phone photo leaves the browser as a ~150 KB WebP and the canvas paints the ~10 KB thumb.
 * Colour, per docs/03 §1: Teal idle, Orange while work is in flight, `--color-danger` only on
 * the destructive confirmation.
 *
 * Membership is optimistic the same way `TagPicker` is: the whole desired set goes to
 * `setBoardProjects` (which diffs server-side), the local override paints immediately and is
 * retired as soon as the snapshot agrees.
 */
import { tr } from "@/i18n/canvas";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  commitBoardImage,
  createBoardImageUploadUrls,
  deleteBoard,
  removeBoardImage,
  setBoardProjects,
  updateBoard,
} from "@/actions/boards";
import { NodeStyleControls } from "@/components/canvas/NodeStyleControls";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, FIELD, FIELD_LABEL } from "@/components/ui";
import { TAG_COLOURS, TAG_COLOUR_LABEL, type TagColour } from "@/components/tags/tag-colour";
import type { BoardProjectRow, BoardRow, ProjectRow } from "@/lib/data/types";
import { MediaError, makeVariants } from "@/lib/media/optimize";
import { uploadWithSignedUrl } from "@/lib/media/upload";
import { safeAction } from "@/lib/safe-action";

export type BoardDialogProps = {
  readonly boardId: string;
  readonly boards: readonly BoardRow[];
  /** Non-archived projects from the live snapshot — the member checkbox list. */
  readonly projects: readonly ProjectRow[];
  readonly boardProjects: readonly BoardProjectRow[];
  /** The signed image thumb from `GraphSnapshot.boardImageUrls`, if the loader had one. */
  readonly imageUrl?: string | null;
  readonly onClose: () => void;
};

type Phase = "idle" | "optimizing" | "signing" | "uploading" | "saving" | "removing";

const PHASE_LABEL: Record<Exclude<Phase, "idle">, string> = {
  optimizing: tr("optimizing…"),
  signing: tr("signing…"),
  uploading: tr("uploading…"),
  saving: tr("saving…"),
  removing: tr("removing…"),
};

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const messageOf = (cause: unknown): string => {
  if (cause instanceof MediaError) return cause.message;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return tr("Could not save the board.");
};

export function BoardDialog({
  boardId,
  boards,
  projects,
  boardProjects,
  imageUrl = null,
  onClose,
}: BoardDialogProps) {
  const router = useRouter();
  const ids = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const board = useMemo(
    () => boards.find((candidate) => candidate.id === boardId) ?? null,
    [boards, boardId],
  );

  const [title, setTitle] = useState(board?.title ?? "");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [override, setOverride] = useState<ReadonlySet<string> | null>(null);
  // Paired with the path it was minted for, like `CoverUpload`: a preview for an image the board
  // no longer points at is simply not painted, so removing needs no second state update.
  const [preview, setPreview] = useState<string | null>(imageUrl);

  const serverMembers = useMemo(
    () =>
      new Set(
        boardProjects.filter((link) => link.board_id === boardId).map((link) => link.project_id),
      ),
    [boardProjects, boardId],
  );

  // The override is dropped the moment the server agrees, so a stale one can never pin a box.
  const sameAsServer =
    override !== null &&
    override.size === serverMembers.size &&
    [...override].every((id) => serverMembers.has(id));
  if (sameAsServer) setOverride(null);

  const members = override ?? serverMembers;
  const busy = phase !== "idle";

  // `Esc` closes, matching the slide-over and the project modal (docs/03 §5). Only the
  // top-most overlay reacts.
  useEscapeOverlay(onClose);

  // Move focus into the dialog on open, so Tab cycles here and not through the canvas behind it.
  // A callback ref rather than an effect: `Portal` only renders its children after
  // *its own* mount effect, so on this component's first commit the panel does not exist yet
  // and an effect would find `null`.
  const attachDialog = useCallback((node: HTMLDivElement | null): void => {
    dialogRef.current = node;
    if (node === null) return;
    const first = node.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node).focus();
  }, []);

  const commitMembers = useCallback(
    (next: ReadonlySet<string>): void => {
      setOverride(next);
      setError(null);
      void safeAction(() => setBoardProjects(boardId, [...next])).then((result) => {
        if (result.ok) {
          router.refresh();
          return;
        }
        setOverride(null);
        setError(result.error.message);
      });
    },
    [boardId, router],
  );

  const toggleMember = (projectId: string): void => {
    const next = new Set(members);
    if (!next.delete(projectId)) next.add(projectId);
    commitMembers(next);
  };

  const saveTitle = (): void => {
    const trimmed = title.trim();
    if (board === null || trimmed.length === 0 || trimmed === board.title) return;
    setError(null);
    void safeAction(() => updateBoard(boardId, { title: trimmed })).then((result) => {
      if (!result.ok) setError(result.error.message);
    });
  };

  const saveColour = (colour: TagColour): void => {
    setError(null);
    void safeAction(() => updateBoard(boardId, { colour })).then((result) => {
      if (!result.ok) setError(result.error.message);
    });
  };

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      try {
        setPhase("optimizing");
        const variants = await makeVariants(file);

        setPhase("signing");
        const signed = await createBoardImageUploadUrls(boardId, {
          full: variants.full.mime,
          thumb: variants.thumb.mime,
        });
        if (!signed.ok) {
          setError(signed.error.message);
          return;
        }

        setPhase("uploading");
        await Promise.all([
          uploadWithSignedUrl(signed.targets.full, variants.full.blob, {
            contentType: variants.full.mime,
          }),
          uploadWithSignedUrl(signed.targets.thumb, variants.thumb.blob, {
            contentType: variants.thumb.mime,
          }),
        ]);

        setPhase("saving");
        const committed = await commitBoardImage(boardId, {
          path: signed.targets.full.path,
          thumbPath: signed.targets.thumb.path,
          width: variants.full.width,
          height: variants.full.height,
        });
        if (!committed.ok) {
          setError(committed.error.message);
          return;
        }

        // `commitBoardImage` hands back a freshly signed URL, so the preview swaps immediately;
        // `router.refresh()` re-runs the loader so the canvas card picks up `boardImageUrls`.
        setPreview(committed.thumbUrl);
        router.refresh();
      } catch (cause) {
        setError(messageOf(cause));
      } finally {
        setPhase("idle");
      }
    },
    [boardId, router],
  );

  const handleRemoveImage = useCallback(async () => {
    setError(null);
    setPhase("removing");
    try {
      const result = await removeBoardImage(boardId);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setPreview(null);
      router.refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPhase("idle");
    }
  }, [boardId, router]);

  const handleDelete = (): void => {
    setArmed(false);
    setError(null);
    void safeAction(() => deleteBoard(boardId)).then((result) => {
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      router.refresh();
      onClose();
    });
  };

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const node = dialogRef.current;
    if (node === null) return;

    const focusable = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;

    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <Portal>
      <div
        className="torrelume-dialog-backdrop fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
        data-testid="board-dialog-backdrop"
        onClick={onClose}
      >
        <div
          ref={attachDialog}
          role="dialog"
          aria-modal="true"
          aria-label={board === null ? tr("Board") : tr("Board {title}", { title: board.title })}
          tabIndex={-1}
          data-testid="board-dialog"
          onKeyDown={handleKeyDown}
          onClick={(event) => event.stopPropagation()}
          className="glass border-border shadow-glass torrelume-dialog-panel w-full max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-[var(--radius-panel)] border p-4 sm:p-5"
        >
          {board === null ? (
            <p className="text-text-muted text-xs">{tr("Board not found.")}</p>
          ) : (
            <>
              <h2 className="text-text text-sm font-semibold">{tr("Board")}</h2>

              <div>
                <label className={FIELD_LABEL} htmlFor={`${ids}-title`}>
                  {tr("Title")}
                </label>
                <input
                  id={`${ids}-title`}
                  className={FIELD}
                  value={title}
                  maxLength={80}
                  autoComplete="off"
                  disabled={busy}
                  onChange={(event) => setTitle(event.target.value)}
                  onBlur={saveTitle}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    saveTitle();
                  }}
                />
              </div>

              <div>
                <label className={FIELD_LABEL} htmlFor={`${ids}-colour`}>
                  {tr("Color")}
                </label>
                <select
                  id={`${ids}-colour`}
                  className={FIELD}
                  value={board.colour}
                  disabled={busy}
                  onChange={(event) => saveColour(event.target.value as TagColour)}
                >
                  {TAG_COLOURS.map((colour) => (
                    <option key={colour} value={colour}>
                      {TAG_COLOUR_LABEL[colour]}
                    </option>
                  ))}
                </select>
              </div>

              <section className="flex flex-col gap-2">
                <p className={FIELD_LABEL}>{tr("Image")}</p>

                <div
                  data-testid="board-dialog-dropzone"
                  className="rounded-control border-border relative flex min-h-[6rem] items-center justify-center overflow-hidden border border-dashed bg-black/20"
                >
                  {preview === null ? (
                    <span className="text-text-muted px-3 py-5 text-center text-xs leading-relaxed">
                      {tr("No image")}
                      <span className="block opacity-70">
                        {tr("WebP up to 1600 px, max. 10 MB")}
                      </span>
                    </span>
                  ) : (
                    // Same square frame + `object-contain` as `CoverUpload`: the thumb
                    // is already a square canvas, so the preview only has to not crop it again.
                    <span className="border-border bg-black/30 relative my-2 aspect-square w-24 shrink-0 overflow-hidden rounded-[6px] border">
                      {/* Not `next/image`: the Supabase storage host is not in `next.config.ts`
                          `images.remotePatterns`, and a 320 px thumb needs no optimiser. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={preview}
                        alt={tr("Board image")}
                        data-testid="board-dialog-preview"
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-contain"
                      />
                    </span>
                  )}

                  {busy ? (
                    <span
                      role="status"
                      data-testid="board-dialog-phase"
                      className="text-orange absolute inset-0 flex items-center justify-center bg-black/70 text-xs font-medium"
                    >
                      {PHASE_LABEL[phase]}
                    </span>
                  ) : null}
                </div>

                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  aria-label={tr("Board image")}
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    event.target.value = "";
                    if (file !== null) void handleFile(file);
                  }}
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={BUTTON}
                    disabled={busy}
                    data-testid="board-dialog-choose"
                    onClick={() => fileRef.current?.click()}
                  >
                    {preview === null ? tr("Choose") : tr("Replace")}
                  </button>

                  {preview === null ? null : (
                    <button
                      type="button"
                      className={BUTTON}
                      disabled={busy}
                      data-testid="board-dialog-remove-image"
                      onClick={() => void handleRemoveImage()}
                    >
                      {tr("Remove image")}
                    </button>
                  )}
                </div>
              </section>

              {/* The card's paint controls: active/inactive, the image dial and
                  "back to the automatic size". Directly under the image controls because the
                  opacity slider is about the image that was just chosen. The resize itself is a
                  corner drag on the canvas, so nothing here sets a size, only clears one. */}
              <NodeStyleControls
                kind="board"
                id={boardId}
                status={board.status}
                coverOpacity={board.image_opacity}
                hasSizeOverride={
                  typeof board.node_width === "number" || typeof board.node_height === "number"
                }
                hasCover={board.image_path !== null}
              />

              <section>
                <p className={FIELD_LABEL} id={`${ids}-members`}>
                  {tr("Projects")}
                </p>
                <div
                  role="group"
                  aria-labelledby={`${ids}-members`}
                  className="border-border max-h-52 overflow-y-auto rounded-[var(--radius-control)] border p-2"
                >
                  {projects.length === 0 ? (
                    <p className="text-text-muted text-xs">{tr("No projects yet")}</p>
                  ) : null}

                  {projects.map((project) => (
                    <label
                      key={project.id}
                      className="text-text flex min-h-11 items-center gap-2 text-xs sm:min-h-0 sm:py-1"
                    >
                      <input
                        type="checkbox"
                        className="accent-teal"
                        checked={members.has(project.id)}
                        onChange={() => toggleMember(project.id)}
                      />
                      <span className="truncate">{project.name}</span>
                    </label>
                  ))}
                </div>
              </section>

              {error === null ? null : (
                <p role="alert" className="text-terracotta text-xs">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button type="button" className={BUTTON_PRIMARY} onClick={onClose}>
                  {tr("Close")}
                </button>

                {armed ? (
                  <>
                    <button
                      type="button"
                      className={BUTTON_DANGER}
                      data-testid="board-dialog-confirm-delete"
                      onClick={handleDelete}
                    >
                      {tr("confirm")}
                    </button>
                    <button type="button" className={BUTTON} onClick={() => setArmed(false)}>
                      {tr("cancel")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className={BUTTON}
                    data-testid="board-dialog-delete"
                    onClick={() => setArmed(true)}
                    aria-label={tr("Delete board {title}", { title: board.title })}
                  >
                    {tr("delete")}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </Portal>
  );
}
