"use client";

/**
 * The cover control for a project's slide-over (ADR-0008 §1).
 *
 * One sequence, four visible steps, all of them client-side until the very end:
 *
 *   optimizar → assinar → enviar → guardar
 *
 * `makeVariants` resizes and re-encodes in the browser, the Server Action mints two one-shot
 * signed upload URLs, the bytes go straight to Supabase Storage (never through the Next server),
 * and only then is the row updated. A failure at any step leaves the previous cover intact.
 *
 * Three ways in, because a cover normally arrives from three places: a file picker, a drag from
 * Finder, and ⌘V from a screenshot.
 *
 * Colour, per docs/03 §1: Teal while idle and on success, Orange while work is in flight
 * (the same "AI/urgency is warm" rule the canvas uses), `--color-danger` only on the
 * destructive confirmation.
 */
import { tr } from "@/i18n/work";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  commitProjectCover,
  createCoverUploadUrls,
  removeProjectCover,
  signedCoverUrl,
} from "@/actions/covers";
import { BUTTON, BUTTON_QUIET, SectionLabel } from "@/components/ui";
import { MediaError, makeVariants } from "@/lib/media/optimize";
import { uploadWithSignedUrl } from "@/lib/media/upload";
import { safeAction } from "@/lib/safe-action";

export type CoverUploadProps = {
  readonly projectId: string;
  /**
   * `projects.cover_thumb_path` — the object name, *not* a URL. `project-covers` is private
   * (`20260916000020_covers_private.sql`), so the preview URL is fetched on mount and refreshed
   * from the commit result; a path on its own renders nothing.
   */
  readonly coverThumbPath: string | null;
};

type Phase = "idle" | "optimizing" | "signing" | "uploading" | "saving" | "removing";

const PHASE_LABEL: Record<Exclude<Phase, "idle">, string> = {
  optimizing: tr("Optimizing…"),
  signing: tr("Signing…"),
  uploading: tr("Uploading…"),
  saving: tr("Saving…"),
  removing: tr("Removing…"),
};

const messageOf = (cause: unknown): string => {
  if (cause instanceof MediaError) return cause.message;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return tr("Could not upload the cover.");
};

const firstImage = (items: readonly File[]): File | null =>
  items.find((file) => file.type.startsWith("image/")) ?? null;

export function CoverUpload({ projectId, coverThumbPath }: CoverUploadProps) {
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const [thumbPath, setThumbPath] = useState<string | null>(coverThumbPath);
  // The signature *and* the object it was minted for. Pairing them is what lets the preview be
  // derived during render: a URL for a path the project no longer points at is simply not shown,
  // so removing a cover needs no second state update and no effect to clean up after it.
  const [signed, setSigned] = useState<{ path: string; url: string | null } | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const busy = phase !== "idle";
  const previewUrl =
    thumbPath !== null && signed !== null && signed.path === thumbPath ? signed.url : null;

  // The initial preview: one signed URL for the path the server rendered. `handleFile` records
  // the one `commitProjectCover` returns, so this only fires when the panel opens on a project
  // that already had a cover. A failure is silent — no preview beats an error on a decoration.
  useEffect(() => {
    if (coverThumbPath === null || coverThumbPath.length === 0) return;

    let cancelled = false;
    void safeAction(() => signedCoverUrl(projectId)).then((result) => {
      if (cancelled) return;
      setSigned({ path: coverThumbPath, url: result.ok ? result.thumbUrl : null });
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, coverThumbPath]);

  const handleFile = useCallback(
    async (file: File) => {
      setError(null);
      try {
        setPhase("optimizing");
        const variants = await makeVariants(file);

        setPhase("signing");
        const signedUpload = await createCoverUploadUrls(projectId, {
          full: variants.full.mime,
          thumb: variants.thumb.mime,
        });
        if (!signedUpload.ok) {
          setError(signedUpload.error.message);
          return;
        }

        setPhase("uploading");
        await Promise.all([
          uploadWithSignedUrl(signedUpload.targets.full, variants.full.blob, {
            contentType: variants.full.mime,
          }),
          uploadWithSignedUrl(signedUpload.targets.thumb, variants.thumb.blob, {
            contentType: variants.thumb.mime,
          }),
        ]);

        setPhase("saving");
        const committed = await commitProjectCover(projectId, {
          path: signedUpload.targets.full.path,
          thumbPath: signedUpload.targets.thumb.path,
          width: variants.full.width,
          height: variants.full.height,
        });
        if (!committed.ok) {
          setError(committed.error.message);
          return;
        }

        // `commitProjectCover` hands back a freshly signed URL for the bytes just uploaded, so
        // the preview swaps immediately; `router.refresh()` re-runs the loader so the canvas
        // snapshot picks up the new `coverUrls` entry.
        setThumbPath(signedUpload.targets.thumb.path);
        setSigned({ path: signedUpload.targets.thumb.path, url: committed.thumbUrl });
        router.refresh();
      } catch (cause) {
        setError(messageOf(cause));
      } finally {
        setPhase("idle");
      }
    },
    [projectId, router],
  );

  const handleRemove = useCallback(async () => {
    setError(null);
    setPhase("removing");
    try {
      const result = await removeProjectCover(projectId);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      // `previewUrl` is derived from `thumbPath`, so dropping the path drops the preview.
      setThumbPath(null);
      router.refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setPhase("idle");
    }
  }, [projectId, router]);

  return (
    <section
      data-testid="cover-upload"
      onPaste={(event) => {
        if (busy) return;
        const file = firstImage(Array.from(event.clipboardData?.files ?? []));
        if (file === null) return;
        event.preventDefault();
        void handleFile(file);
      }}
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
        const file = firstImage(Array.from(event.dataTransfer?.files ?? []));
        if (file !== null) void handleFile(file);
      }}
      className="flex flex-col gap-2"
    >
      <SectionLabel as="h4">{tr("Cover")}</SectionLabel>

      <label
        htmlFor={inputId}
        data-testid="cover-dropzone"
        data-dragging={dragging ? "true" : undefined}
        className={`rounded-control relative flex min-h-[7rem] cursor-pointer items-center justify-center overflow-hidden border border-dashed transition-colors ${
          dragging ? "border-teal bg-teal/10" : "border-border hover:border-teal/60 bg-bg"
        }`}
      >
        {previewUrl === null ? (
          <span className="text-text-muted px-3 py-6 text-center text-sm leading-relaxed">
            {tr("Drag an image, paste (⌘V) or choose a file.")}
            <span className="block text-xs">{tr("Saved as WebP up to 1600 px; max 10 MB.")}</span>
          </span>
        ) : (
          // A square frame, `object-contain`: the thumb is already a square canvas
          // (`makeVariants`) with the source letterboxed inside it, so the preview only has to
          // not crop it again. `border-border` gives the frame the same subtle line every glass
          // panel uses (docs/03 §1).
          <span className="border-border bg-bg rounded-control relative my-2 aspect-square w-28 shrink-0 overflow-hidden border">
            {/* Not `next/image`: the Supabase storage host is not in `next.config.ts`
                `images.remotePatterns`, and a 320 px thumb needs no optimiser. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewUrl}
              alt={tr("Project cover")}
              data-testid="cover-preview"
              loading="lazy"
              decoding="async"
              className="h-full w-full object-contain"
            />
          </span>
        )}

        {busy ? (
          <span
            role="status"
            data-testid="cover-phase"
            className="text-orange bg-bg/80 absolute inset-0 flex items-center justify-center text-sm"
          >
            {PHASE_LABEL[phase]}
          </span>
        ) : null}
      </label>

      <input
        id={inputId}
        ref={inputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label={tr("Project cover")}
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
          data-testid="cover-choose"
          onClick={() => inputRef.current?.click()}
        >
          {thumbPath === null ? tr("Choose") : tr("Replace")}
        </button>

        {thumbPath === null ? null : (
          <button
            type="button"
            className={BUTTON_QUIET}
            disabled={busy}
            data-testid="cover-remove"
            onClick={() => void handleRemove()}
          >
            {tr("Remove")}
          </button>
        )}
      </div>

      {error === null ? null : (
        <p
          role="alert"
          data-testid="cover-error"
          className="text-terracotta text-sm leading-relaxed"
        >
          {error}
        </p>
      )}
    </section>
  );
}
