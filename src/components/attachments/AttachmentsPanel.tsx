"use client";

/**
 * The "Anexos" section of a task's detail pane (ADR-0008 §4).
 *
 * Three kinds of row, one list, because that is how the table models them: an image (grid of
 * thumbs), a file (glyph + size + download) and a URL (host + label). The database check
 * constraint keeps "owns bytes" and "owns a URL" apart, so the panel can branch on `kind`
 * alone and never on "does this happen to have a path".
 *
 * Bytes never pass through the Next server. An image is resized and re-encoded in the browser
 * by `makeVariants` (the same pipeline as covers), the Server Action mints one-shot
 * signed upload URLs, and the blobs go straight to Supabase Storage. `task-media` is private, so
 * *reads* are signed too: `signedAttachmentUrl` returns a one-hour URL per attachment, fetched
 * once when the list loads.
 *
 * Colour, per docs/03 §1: Teal for idle and affordances, Orange while work is in flight,
 * `--color-danger` only on the destructive confirmation. ADR-0022: a section of the task
 * detail, not a card inside it; rows divided by a rule; a skeleton while the list loads, an
 * error with a retry when it fails, and an empty state that says what goes here. No favicons — CSP is `default-src
 * 'self'` plus Supabase, so a third-party favicon host would simply be blocked; every link gets
 * the same neutral glyph instead.
 */
import { tr } from "@/i18n/work";
import { useViewer } from "@/components/people/viewer-context";
import { makerOf } from "@/lib/people/viewer";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  addUrlAttachment,
  commitAttachment,
  createAttachmentUploadUrl,
  deleteAttachment,
  listTaskAttachments,
  signedAttachmentUrl,
  type AttachmentRow,
} from "@/actions/attachments";
import {
  MAX_ATTACHMENT_BYTES,
  attachmentLabel,
  formatBytes,
  glyphForMime,
  hostnameOf,
  isAllowedAttachmentMime,
  isImageMime,
  storedMime,
} from "@/lib/attachments";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  ErrorState,
  FIELD,
  SectionLabel,
  Skeleton,
} from "@/components/ui";
import { MediaError, makeVariants } from "@/lib/media/optimize";
import { TASK_MEDIA_BUCKET } from "@/lib/media/paths";
import { uploadWithSignedUrl } from "@/lib/media/upload";
import { safeAction } from "@/lib/safe-action";
import { Lightbox, type LightboxImage } from "./Lightbox";

export type AttachmentsPanelProps = {
  readonly taskId: string;
  /** Whether files and links may be added; removing also depends on whose they are. */
  readonly mayAdd?: boolean;
};

type SignedPair = { readonly url: string | null; readonly thumbUrl: string | null };

type Phase = "idle" | "loading" | "optimizing" | "uploading" | "saving" | "removing";

/** Re-sign at 45 minutes: comfortably inside the one-hour signed-URL window. */
const SIGN_RENEWAL_MS = 45 * 60_000;

const PHASE_LABEL: Record<Exclude<Phase, "idle">, string> = {
  loading: tr("Loading…"),
  optimizing: tr("Optimizing…"),
  uploading: tr("Uploading…"),
  saving: tr("Saving…"),
  removing: tr("Removing…"),
};

const messageOf = (cause: unknown): string => {
  if (cause instanceof MediaError) return cause.message;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return tr("Could not upload the attachment.");
};

export function AttachmentsPanel({ taskId, mayAdd = true }: AttachmentsPanelProps) {
  const maker = makerOf(useViewer());
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const [attachments, setAttachments] = useState<readonly AttachmentRow[]>([]);
  const [signed, setSigned] = useState<Readonly<Record<string, SignedPair>>>({});
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [dragging, setDragging] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  /** A failed read is an error state, never an empty list. */
  const [listFailed, setListFailed] = useState(false);

  const busy = phase !== "idle";

  /**
   * Reload the list and re-sign every byte-owning row. One round trip per attachment is fine
   * for the handful a task carries, and it keeps the URLs honest: they expire in an hour.
   */
  const refresh = useCallback(async (): Promise<void> => {
    const result = await safeAction(() => listTaskAttachments(taskId));
    if (!result.ok) {
      setError(result.error.message);
      setListFailed(true);
      return;
    }

    setListFailed(false);
    setAttachments(result.attachments);

    const owning = result.attachments.filter((row) => row.kind !== "url");
    const pairs = await Promise.all(
      owning.map(
        async (row) => [row.id, await safeAction(() => signedAttachmentUrl(row.id))] as const,
      ),
    );

    setSigned(
      Object.fromEntries(
        pairs.map(([id, outcome]) => [
          id,
          outcome.ok
            ? { url: outcome.url, thumbUrl: outcome.thumbUrl }
            : { url: null, thumbUrl: null },
        ]),
      ),
    );
  }, [taskId]);

  useEffect(() => {
    let live = true;
    // Wrapped rather than called straight from the effect body: a synchronous setState there
    // is a cascading render (`react-hooks/set-state-in-effect`), and this also lets a task
    // switched underneath the panel abandon its in-flight load.
    void (async () => {
      setPhase("loading");
      await refresh();
      if (live) setPhase("idle");
    })();
    return () => {
      live = false;
    };
  }, [refresh]);

  // The signed URLs expire after an hour; a panel left open past that used to show
  // dead thumbnails and 404 downloads. Re-sign quietly, well inside the window, while there is
  // anything to sign.
  useEffect(() => {
    if (attachments.length === 0) return;
    const timer = setInterval(() => {
      void refresh();
    }, SIGN_RENEWAL_MS);
    return () => clearInterval(timer);
  }, [attachments.length, refresh]);

  /* ------------------------------------------------------------- uploads */

  const handleFile = useCallback(
    async (file: File): Promise<void> => {
      const image = isImageMime(file.type);

      if (!image) {
        if (!isAllowedAttachmentMime(file.type)) {
          setError(tr("File type not accepted."));
          return;
        }
        if (file.size > MAX_ATTACHMENT_BYTES) {
          setError(tr("The file is larger than 10 MB."));
          return;
        }
      }

      try {
        // An image is resized and re-encoded first, so what crosses the wire — and what
        // Supabase bills for — is the optimised copy, plus a thumb for this very list.
        setPhase("optimizing");
        const variants = image ? await makeVariants(file) : null;

        const blob = variants === null ? file : variants.full.blob;
        const mime = variants === null ? file.type : variants.full.mime;

        const targets = await createAttachmentUploadUrl(taskId, {
          kind: image ? "image" : "file",
          mime,
          size: blob.size,
          ...(file.name.length > 0 ? { label: file.name.slice(0, 200) } : {}),
        });
        if (!targets.ok) {
          setError(targets.error.message);
          return;
        }

        setPhase("uploading");
        await uploadWithSignedUrl(
          {
            bucket: TASK_MEDIA_BUCKET,
            path: targets.path,
            token: targets.token,
            signedUrl: targets.signedUrl,
          },
          blob,
          { contentType: storedMime(mime) },
        );

        if (
          variants !== null &&
          targets.thumbPath !== undefined &&
          targets.thumbToken !== undefined
        ) {
          await uploadWithSignedUrl(
            {
              bucket: TASK_MEDIA_BUCKET,
              path: targets.thumbPath,
              token: targets.thumbToken,
              signedUrl: targets.thumbSignedUrl ?? "",
            },
            variants.thumb.blob,
            { contentType: storedMime(variants.thumb.mime) },
          );
        }

        setPhase("saving");
        const committed = await commitAttachment(targets.attachmentId, {
          size_bytes: blob.size,
          ...(variants === null
            ? {}
            : { width: variants.full.width, height: variants.full.height }),
        });
        if (!committed.ok) {
          setError(committed.error.message);
          return;
        }

        await refresh();
      } catch (cause) {
        setError(messageOf(cause));
      } finally {
        setPhase("idle");
      }
    },
    [refresh, taskId],
  );

  const handleFiles = useCallback(
    async (files: readonly File[]): Promise<void> => {
      setError(null);
      // Sequential: two simultaneous decodes of a 12 MP photo is the one thing that makes this
      // pipeline expensive on a phone (see `src/lib/media/optimize.ts`).
      for (const file of files) await handleFile(file);
    },
    [handleFile],
  );

  /* ---------------------------------------------------------------- urls */

  const handleAddUrl = useCallback(async (): Promise<void> => {
    setError(null);
    setPhase("saving");
    try {
      const result = await addUrlAttachment(taskId, {
        url: url.trim(),
        ...(label.trim().length > 0 ? { label: label.trim() } : {}),
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setUrl("");
      setLabel("");
      setAdding(false);
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPhase("idle");
    }
  }, [label, refresh, taskId, url]);

  const handleDelete = useCallback(
    async (id: string): Promise<void> => {
      setError(null);
      setConfirming(null);
      setPhase("removing");
      try {
        const result = await deleteAttachment(id);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        await refresh();
      } catch (cause) {
        setError(messageOf(cause));
      } finally {
        setPhase("idle");
      }
    },
    [refresh],
  );

  /* -------------------------------------------------------------- render */

  const images = attachments.filter((row) => row.kind === "image");
  const others = attachments.filter((row) => row.kind !== "image");

  // The gallery `Lightbox` opens over: only the images that actually have a signed
  // full URL, in the same order the grid renders them, so a click at grid position N opens the
  // lightbox at gallery position N too.
  const galleryImages: readonly LightboxImage[] = useMemo(
    () =>
      images.flatMap((row) => {
        const full = signed[row.id]?.url ?? null;
        if (full === null) return [];
        return [{ id: row.id, url: full, label: attachmentLabel(row.label, tr("Image")) }];
      }),
    [images, signed],
  );

  // Another person removes only the files they added (a file is removed for good).
  const removeButton = (row: AttachmentRow) =>
    !mayAdd || (maker !== null && row.created_by !== maker) ? null : confirming === row.id ? (
      <span className="flex items-center gap-1">
        <button
          type="button"
          className={BUTTON_DANGER}
          disabled={busy}
          onClick={() => void handleDelete(row.id)}
        >
          {tr("Confirm")}
        </button>
        <button type="button" className={BUTTON_QUIET} onClick={() => setConfirming(null)}>
          {tr("No")}
        </button>
      </span>
    ) : (
      <button
        type="button"
        className={BUTTON_QUIET}
        disabled={busy}
        aria-label={tr("Remove {label}", { label: attachmentLabel(row.label, tr("attachment")) })}
        onClick={() => setConfirming(row.id)}
      >
        {tr("Remove")}
      </button>
    );

  return (
    <section data-testid="attachments-panel" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h4">
          {tr("Attachments ({count})", { count: attachments.length })}
        </SectionLabel>
        {busy ? (
          <span role="status" data-testid="attachments-phase" className="text-orange text-xs">
            {PHASE_LABEL[phase]}
          </span>
        ) : null}
      </div>

      {phase === "loading" && attachments.length === 0 ? (
        <Skeleton lines={2} label={tr("Loading the attachments")} />
      ) : null}

      {listFailed && !busy ? (
        <ErrorState
          data-testid="attachments-error"
          title={tr("Could not read the attachments.")}
          description={error ?? tr("Try again; your files are still saved.")}
          action={
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                setError(null);
                setPhase("loading");
                void refresh().finally(() => setPhase("idle"));
              }}
            >
              {tr("Try again")}
            </button>
          }
        />
      ) : null}

      {attachments.length === 0 && !busy && !listFailed ? (
        <p className="text-text-muted text-sm">
          {mayAdd
            ? tr(
                "No attachments yet. Images, files and links for this task show up here; add the first one below.",
              )
            : tr("No attachments.")}
        </p>
      ) : null}

      {images.length === 0 ? null : (
        <ul data-testid="attachment-images" className="grid grid-cols-3 gap-2">
          {images.map((row) => {
            const pair = signed[row.id];
            const thumb = pair?.thumbUrl ?? pair?.url ?? null;
            const full = pair?.url ?? null;
            const name = attachmentLabel(row.label, tr("Image"));
            // Aligns a grid click with the right `Lightbox` slide: `galleryImages` skips rows
            // that never signed, so the index here is not simply this row's position in `images`.
            const galleryIndex = galleryImages.findIndex((entry) => entry.id === row.id);

            return (
              <li key={row.id} className="space-y-1">
                {full === null || thumb === null || galleryIndex === -1 ? (
                  <span className="rounded-control border-border text-text-muted flex aspect-square w-full items-center justify-center border border-dashed p-1 text-center text-xs">
                    {tr("No preview")}
                  </span>
                ) : (
                  // Square, `object-contain`: the thumb is a letterboxed square canvas
                  // already (`makeVariants`), so this only has to not crop it again. Opens the
                  // gallery instead of a new tab, so several images can be paged through.
                  <button
                    type="button"
                    title={name}
                    aria-label={tr("View {name}", { name })}
                    data-testid="attachment-image-thumb"
                    className="rounded-control border-border hover:border-teal focus-visible:ring-teal aspect-square block w-full overflow-hidden border bg-black/20 outline-none focus-visible:ring-2"
                    onClick={() => setLightboxIndex(galleryIndex)}
                  >
                    {/* Not `next/image`: a signed Supabase URL is not in `images.remotePatterns`
                        and a thumb needs no optimiser. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={thumb}
                      alt={name}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-contain"
                    />
                  </button>
                )}
                <div className="flex items-center justify-between gap-1">
                  <span className="text-text-muted truncate text-xs tabular-nums">
                    {formatBytes(row.size_bytes)}
                  </span>
                  {removeButton(row)}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {others.length === 0 ? null : (
        <ul data-testid="attachment-rows" className="divide-border/70 divide-y">
          {others.map((row) => {
            const isUrl = row.kind === "url";
            const href = isUrl ? (row.url ?? "#") : (signed[row.id]?.url ?? null);
            const host = isUrl ? hostnameOf(row.url ?? "") : "";
            const name = attachmentLabel(row.label, isUrl ? host : tr("File"));

            return (
              <li key={row.id} className="flex items-center gap-3 py-2">
                <span
                  aria-hidden="true"
                  className="text-text-muted border-border rounded-control shrink-0 border px-1.5 font-mono text-xs leading-5"
                >
                  {isUrl ? "↗" : glyphForMime(row.mime)}
                </span>

                <span className="min-w-0 flex-1">
                  {href === null ? (
                    <span className="text-text-muted text-data block truncate">{name}</span>
                  ) : (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      {...(isUrl ? {} : { download: name })}
                      className="text-text hover:text-teal focus-visible:ring-teal text-data block truncate rounded-[2px] outline-none focus-visible:ring-2"
                    >
                      {name}
                    </a>
                  )}
                  <span className="text-text-muted block truncate text-xs tabular-nums">
                    {isUrl ? host : formatBytes(row.size_bytes)}
                  </span>
                </span>

                {removeButton(row)}
              </li>
            );
          })}
        </ul>
      )}

      {/* --------------------------------------------------------- add */}

      {mayAdd ? (
        <>
          <label
            htmlFor={inputId}
            data-testid="attachment-dropzone"
            data-dragging={dragging ? "true" : undefined}
            onDragOver={(event) => {
              if (busy) return;
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              if (busy) return;
              const files = Array.from(event.dataTransfer?.files ?? []);
              if (files.length > 0) void handleFiles(files);
            }}
            className={`rounded-control control flex cursor-pointer items-center justify-center border border-dashed px-3 py-3 text-center text-xs leading-relaxed transition-colors ${
              dragging
                ? "border-teal bg-teal/10 text-teal"
                : "border-border text-text-muted hover:border-teal/60"
            }`}
          >
            {tr("Drag files or choose them. Images ≤ 1600 px, max 10 MB.")}
          </label>

          <input
            id={inputId}
            ref={inputRef}
            type="file"
            multiple
            className="sr-only"
            aria-label={tr("Attachment files")}
            disabled={busy}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (files.length > 0) void handleFiles(files);
            }}
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              data-testid="attachment-choose"
              onClick={() => inputRef.current?.click()}
            >
              {tr("Choose file")}
            </button>
            <button
              type="button"
              className={BUTTON}
              aria-expanded={adding}
              disabled={busy}
              onClick={() => setAdding((open) => !open)}
            >
              {adding ? tr("Cancel") : tr("Add URL")}
            </button>
          </div>
        </>
      ) : null}

      {adding ? (
        <form
          aria-label={tr("Add URL")}
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleAddUrl();
          }}
        >
          <input
            className={FIELD}
            type="url"
            aria-label="URL"
            placeholder="https://…"
            value={url}
            maxLength={2048}
            onChange={(event) => setUrl(event.target.value)}
          />
          <input
            className={FIELD}
            aria-label={tr("Label (optional)")}
            placeholder={tr("Label (optional)")}
            value={label}
            maxLength={200}
            onChange={(event) => setLabel(event.target.value)}
          />
          <button
            type="submit"
            className={BUTTON_PRIMARY}
            disabled={busy || url.trim().length === 0}
          >
            {tr("Add", undefined, "attach")}
          </button>
        </form>
      ) : null}

      {error === null || listFailed ? null : (
        <p
          role="alert"
          data-testid="attachments-error"
          className="text-danger text-xs leading-relaxed"
        >
          {error}
        </p>
      )}

      {lightboxIndex === null || galleryImages.length === 0 ? null : (
        <Lightbox
          images={galleryImages}
          index={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onIndexChange={setLightboxIndex}
        />
      )}
    </section>
  );
}
