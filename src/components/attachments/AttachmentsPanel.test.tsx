import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listTaskAttachments = vi.fn();
const signedAttachmentUrl = vi.fn();
const createAttachmentUploadUrl = vi.fn();
const commitAttachment = vi.fn();
const addUrlAttachment = vi.fn();
const deleteAttachment = vi.fn();

vi.mock("@/actions/attachments", () => ({
  listTaskAttachments,
  signedAttachmentUrl,
  createAttachmentUploadUrl,
  commitAttachment,
  addUrlAttachment,
  deleteAttachment,
}));

const uploadWithSignedUrl = vi.fn(async () => "ok");
vi.mock("@/lib/media/upload", () => ({ uploadWithSignedUrl }));

// jsdom has no image pipeline, so only `makeVariants` is faked; `MediaError` stays real.
const makeVariants = vi.fn();
vi.mock("@/lib/media/optimize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/media/optimize")>();
  return { ...actual, makeVariants };
});

const { AttachmentsPanel } = await import("./AttachmentsPanel");

const TASK = "22222222-2222-4222-8222-222222222222";

const row = (over: Record<string, unknown>) => ({
  id: "row",
  task_id: TASK,
  kind: "file",
  storage_path: null,
  thumb_path: null,
  url: null,
  mime: null,
  size_bytes: null,
  width: null,
  height: null,
  label: null,
  created_by: "admin",
  created_at: "2026-09-16T10:00:00Z",
  ...over,
});

const IMAGE = row({
  id: "img-1",
  kind: "image",
  storage_path: `tasks/${TASK}/img-1.webp`,
  thumb_path: `tasks/${TASK}/img-1.thumb.webp`,
  mime: "image/webp",
  size_bytes: 1536,
  label: "captura.png",
});

const FILE = row({
  id: "file-1",
  storage_path: `tasks/${TASK}/file-1.pdf`,
  mime: "application/pdf",
  size_bytes: 2048,
  label: "contrato.pdf",
});

const URL_ROW = row({
  id: "url-1",
  kind: "url",
  url: "https://www.example.com/brief",
  label: "Briefing",
});

beforeEach(() => {
  vi.clearAllMocks();
  listTaskAttachments.mockResolvedValue({ ok: true, attachments: [IMAGE, FILE, URL_ROW] });
  signedAttachmentUrl.mockImplementation(async (id: string) => ({
    ok: true,
    url: `https://signed.test/${id}`,
    thumbUrl: `https://signed.test/${id}.thumb`,
  }));
  createAttachmentUploadUrl.mockResolvedValue({
    ok: true,
    attachmentId: "new",
    path: "tasks/new.webp",
    token: "t",
    signedUrl: "https://storage.test/new",
    thumbPath: "tasks/new.thumb.webp",
    thumbToken: "t2",
    thumbSignedUrl: "https://storage.test/new-thumb",
  });
  commitAttachment.mockResolvedValue({ ok: true });
  addUrlAttachment.mockResolvedValue({ ok: true, id: "url-2" });
  deleteAttachment.mockResolvedValue({ ok: true });
  makeVariants.mockResolvedValue({
    full: {
      blob: new Blob(["x"], { type: "image/webp" }),
      width: 1600,
      height: 900,
      mime: "image/webp",
      optimized: true,
    },
    thumb: {
      blob: new Blob(["y"], { type: "image/webp" }),
      width: 320,
      height: 180,
      mime: "image/webp",
      optimized: true,
    },
  });
});

describe("AttachmentsPanel", () => {
  it("renders the three kinds: a signed thumb, a file row and a URL row", async () => {
    render(<AttachmentsPanel taskId={TASK} />);

    const thumb = await screen.findByRole("img", { name: "captura.png" });
    expect(thumb).toHaveAttribute("src", "https://signed.test/img-1.thumb");
    expect(thumb.closest("a")).toBeNull();
    expect(thumb.closest("button")).toHaveAttribute("aria-label", "Ver captura.png");

    const rows = within(screen.getByTestId("attachment-rows"));
    expect(rows.getByRole("link", { name: "contrato.pdf" })).toHaveAttribute(
      "href",
      "https://signed.test/file-1",
    );
    expect(screen.getByText("2,0 KB")).toBeInTheDocument();
    expect(screen.getByText("PDF")).toBeInTheDocument();

    expect(rows.getByRole("link", { name: "Briefing" })).toHaveAttribute(
      "href",
      "https://www.example.com/brief",
    );
    expect(screen.getByText("example.com")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Anexos (3)" })).toBeInTheDocument();
  });

  it("shows an empty state when the task has no attachments", async () => {
    listTaskAttachments.mockResolvedValue({ ok: true, attachments: [] });
    render(<AttachmentsPanel taskId={TASK} />);

    // The empty state says what goes here, not just "Sem anexos.".
    expect(await screen.findByText(/Ainda sem anexos/)).toBeInTheDocument();
    expect(signedAttachmentUrl).not.toHaveBeenCalled();
  });

  it("adds a URL through the inline form and reloads", async () => {
    const user = userEvent.setup();
    render(<AttachmentsPanel taskId={TASK} />);
    await screen.findByTestId("attachment-rows");

    await user.click(screen.getByRole("button", { name: "Adicionar URL" }));
    await user.type(screen.getByLabelText("URL"), "https://example.com/nota");
    await user.type(screen.getByLabelText("Etiqueta (opcional)"), "Nota");
    await user.click(screen.getByRole("button", { name: "Juntar" }));

    await waitFor(() =>
      expect(addUrlAttachment).toHaveBeenCalledWith(TASK, {
        url: "https://example.com/nota",
        label: "Nota",
      }),
    );
    expect(listTaskAttachments).toHaveBeenCalledTimes(2);
  });

  it("deletes only after a confirmation step", async () => {
    const user = userEvent.setup();
    render(<AttachmentsPanel taskId={TASK} />);
    await screen.findByTestId("attachment-rows");

    await user.click(screen.getByRole("button", { name: "Remover Briefing" }));
    expect(deleteAttachment).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(deleteAttachment).toHaveBeenCalledWith("url-1"));
  });

  it("optimises an image, uploads both variants and commits the dimensions", async () => {
    const user = userEvent.setup();
    render(<AttachmentsPanel taskId={TASK} />);
    await screen.findByTestId("attachment-rows");

    await user.upload(
      screen.getByLabelText("Ficheiros do anexo"),
      new File(["bytes"], "foto.png", { type: "image/png" }),
    );

    await waitFor(() => expect(commitAttachment).toHaveBeenCalled());
    expect(makeVariants).toHaveBeenCalled();
    expect(createAttachmentUploadUrl).toHaveBeenCalledWith(
      TASK,
      expect.objectContaining({ kind: "image", mime: "image/webp", label: "foto.png" }),
    );
    expect(uploadWithSignedUrl).toHaveBeenCalledTimes(2);
    expect(commitAttachment).toHaveBeenCalledWith(
      "new",
      expect.objectContaining({ width: 1600, height: 900 }),
    );
  });

  it("refuses a type the bucket does not accept, without calling the server", async () => {
    const user = userEvent.setup();
    render(<AttachmentsPanel taskId={TASK} />);
    await screen.findByTestId("attachment-rows");

    await user.upload(
      screen.getByLabelText("Ficheiros do anexo"),
      new File(["bytes"], "pacote.zip", { type: "application/zip" }),
    );

    expect(await screen.findByTestId("attachments-error")).toHaveTextContent(
      "Tipo de ficheiro não aceite.",
    );
    expect(createAttachmentUploadUrl).not.toHaveBeenCalled();
  });

  it("surfaces a failed load inline", async () => {
    listTaskAttachments.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "boom" },
    });
    render(<AttachmentsPanel taskId={TASK} />);

    expect(await screen.findByTestId("attachments-error")).toHaveTextContent("boom");
  });

  it("opens the lightbox on click, at the full signed URL, and closes it", async () => {
    const user = userEvent.setup();
    render(<AttachmentsPanel taskId={TASK} />);

    await user.click(await screen.findByRole("button", { name: "Ver captura.png" }));

    const image = await screen.findByTestId("lightbox-image");
    expect(image).toHaveAttribute("src", "https://signed.test/img-1");
    expect(image).toHaveAttribute("alt", "captura.png");
    // The task carries one image, so the gallery opens with no arrows and no counter.
    expect(screen.queryByTestId("lightbox-next")).not.toBeInTheDocument();
    expect(screen.queryByTestId("lightbox-index")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("lightbox-close"));
    expect(screen.queryByTestId("lightbox-image")).not.toBeInTheDocument();
  });
});
