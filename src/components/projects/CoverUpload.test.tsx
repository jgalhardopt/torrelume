import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, replace: vi.fn(), push: vi.fn() }),
}));

const createCoverUploadUrls = vi.fn();
const commitProjectCover = vi.fn();
const removeProjectCover = vi.fn();
const signedCoverUrl = vi.fn();
vi.mock("@/actions/covers", () => ({
  createCoverUploadUrls,
  commitProjectCover,
  removeProjectCover,
  signedCoverUrl,
}));

const uploadWithSignedUrl = vi.fn(async () => "ok");
vi.mock("@/lib/media/upload", () => ({ uploadWithSignedUrl }));

// Only `makeVariants` is faked — jsdom has no image pipeline — so `MediaError` stays real and
// the component's `instanceof` branch is the production one.
const makeVariants = vi.fn();
vi.mock("@/lib/media/optimize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/media/optimize")>();
  return { ...actual, makeVariants };
});

const { CoverUpload } = await import("./CoverUpload");
const { MediaError } = await import("@/lib/media/optimize");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const DIR = `projects/${PROJECT}`;
const FULL = `${DIR}/cover.webp`;
const THUMB = `${DIR}/cover.thumb.webp`;

const variant = (width: number, height: number) => ({
  blob: new Blob(["x"], { type: "image/webp" }),
  width,
  height,
  mime: "image/webp",
  optimized: true,
});

const pick = (): File => new File(["bytes"], "cover.png", { type: "image/png" });

/** What the server hands back: `project-covers` is private, so nothing is derivable client-side. */
const SIGNED = "https://project.supabase.co/storage/v1/object/sign/pc/thumb.webp?token=initial";
const SIGNED_AFTER_COMMIT =
  "https://project.supabase.co/storage/v1/object/sign/pc/thumb.webp?token=fresh";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  makeVariants.mockResolvedValue({ full: variant(1600, 900), thumb: variant(320, 180) });
  createCoverUploadUrls.mockResolvedValue({
    ok: true,
    targets: {
      full: { bucket: "project-covers", path: FULL, token: "t1", signedUrl: "https://s/1" },
      thumb: { bucket: "project-covers", path: THUMB, token: "t2", signedUrl: "https://s/2" },
    },
  });
  commitProjectCover.mockResolvedValue({ ok: true, thumbUrl: SIGNED_AFTER_COMMIT });
  removeProjectCover.mockResolvedValue({ ok: true });
  signedCoverUrl.mockResolvedValue({ ok: true, thumbUrl: SIGNED });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CoverUpload", () => {
  it("shows the drop zone with no cover, and never signs one", async () => {
    render(<CoverUpload projectId={PROJECT} coverThumbPath={null} />);

    expect(screen.getByTestId("cover-dropzone")).toBeInTheDocument();
    expect(screen.queryByTestId("cover-preview")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cover-remove")).not.toBeInTheDocument();
    await waitFor(() => expect(signedCoverUrl).not.toHaveBeenCalled());
  });

  it("fetches a signed URL on mount when the project has a cover path", async () => {
    render(<CoverUpload projectId={PROJECT} coverThumbPath={THUMB} />);

    await waitFor(() => expect(signedCoverUrl).toHaveBeenCalledWith(PROJECT));
    const preview = await screen.findByTestId("cover-preview");
    expect(preview).toHaveAttribute("src", SIGNED);
    expect(preview).toHaveAttribute("loading", "lazy");
    expect(screen.getByTestId("cover-remove")).toBeInTheDocument();

    // The preview sits in a square, framed box and is never cropped: a horizontal
    // cover must render entirely, letterboxed, not chopped top and bottom.
    expect(preview.className).toContain("object-contain");
    const frame = preview.parentElement;
    expect(frame?.className).toContain("aspect-square");
    expect(frame?.className).toContain("border-border");
  });

  it("shows no preview when signing the existing cover fails", async () => {
    signedCoverUrl.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "storage offline" },
    });
    render(<CoverUpload projectId={PROJECT} coverThumbPath={THUMB} />);

    await waitFor(() => expect(signedCoverUrl).toHaveBeenCalled());
    expect(screen.queryByTestId("cover-preview")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cover-error")).not.toBeInTheDocument();
  });

  it("optimises, signs, uploads both variants and commits", async () => {
    const user = userEvent.setup();
    render(<CoverUpload projectId={PROJECT} coverThumbPath={null} />);

    await user.upload(screen.getByLabelText("Capa do projeto"), pick());

    await waitFor(() => expect(commitProjectCover).toHaveBeenCalled());
    expect(makeVariants).toHaveBeenCalledTimes(1);
    expect(createCoverUploadUrls).toHaveBeenCalledWith(PROJECT, {
      full: "image/webp",
      thumb: "image/webp",
    });
    expect(uploadWithSignedUrl).toHaveBeenCalledTimes(2);
    expect(commitProjectCover).toHaveBeenCalledWith(PROJECT, {
      path: FULL,
      thumbPath: THUMB,
      width: 1600,
      height: 900,
    });
    expect(refresh).toHaveBeenCalled();
    // The preview is the URL the commit signed — no second round trip, no derived URL.
    const preview = await screen.findByTestId("cover-preview");
    expect(preview).toHaveAttribute("src", SIGNED_AFTER_COMMIT);
    expect(screen.queryByTestId("cover-error")).not.toBeInTheDocument();
  });

  it("accepts a dropped image the same way", async () => {
    render(<CoverUpload projectId={PROJECT} coverThumbPath={null} />);
    const file = pick();

    const zone = screen.getByTestId("cover-upload");
    const dataTransfer = { files: [file], items: [], types: ["Files"] };
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.drop(zone, { dataTransfer });

    await waitFor(() => expect(makeVariants).toHaveBeenCalledWith(file));
    await waitFor(() => expect(commitProjectCover).toHaveBeenCalled());
  });

  it("surfaces a rejected file inline and never uploads it", async () => {
    makeVariants.mockRejectedValue(new MediaError("too_large", "A imagem excede 10 MB."));
    const user = userEvent.setup();
    render(<CoverUpload projectId={PROJECT} coverThumbPath={null} />);

    await user.upload(screen.getByLabelText("Capa do projeto"), pick());

    expect(await screen.findByTestId("cover-error")).toHaveTextContent("A imagem excede 10 MB.");
    expect(uploadWithSignedUrl).not.toHaveBeenCalled();
    expect(commitProjectCover).not.toHaveBeenCalled();
  });

  it("surfaces a failed commit and keeps the previous cover", async () => {
    commitProjectCover.mockResolvedValue({
      ok: false,
      error: { code: "not_found", message: "A imagem não chegou ao armazenamento." },
    });
    const user = userEvent.setup();
    render(<CoverUpload projectId={PROJECT} coverThumbPath={null} />);

    await user.upload(screen.getByLabelText("Capa do projeto"), pick());

    expect(await screen.findByTestId("cover-error")).toHaveTextContent(
      "A imagem não chegou ao armazenamento.",
    );
    expect(screen.queryByTestId("cover-preview")).not.toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("removes a cover and drops the preview", async () => {
    const user = userEvent.setup();
    render(<CoverUpload projectId={PROJECT} coverThumbPath={THUMB} />);

    await screen.findByTestId("cover-preview");
    await user.click(screen.getByTestId("cover-remove"));

    await waitFor(() => expect(removeProjectCover).toHaveBeenCalledWith(PROJECT));
    await waitFor(() => expect(screen.queryByTestId("cover-preview")).not.toBeInTheDocument());
    expect(refresh).toHaveBeenCalled();
  });
});
