import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EdgeEditor, type EdgeEditorTarget } from "./EdgeEditor";

/**
 * The panel itself, with no canvas around it: it is a controlled form whose whole job is
 * to turn clicks into the patch the two Server Actions take, and to paint every keystroke on the
 * way. The wire it describes is React Flow's business (`CanvasView.test.tsx` covers the
 * handlers, `e2e/admin-flow.spec.ts` the real gesture).
 */
const projectEdge = (over: Partial<EdgeEditorTarget> = {}): EdgeEditorTarget => ({
  id: "e1",
  family: "project",
  kind: "relates_to",
  label: "",
  style: {},
  ...over,
});

const setup = (target: EdgeEditorTarget = projectEdge()) => {
  const onPreview = vi.fn();
  const onSave = vi.fn();
  const onDelete = vi.fn();
  const onClose = vi.fn();

  render(
    <EdgeEditor
      target={target}
      onPreview={onPreview}
      onSave={onSave}
      onDelete={onDelete}
      onClose={onClose}
    />,
  );

  return { onPreview, onSave, onDelete, onClose, user: userEvent.setup() };
};

describe("EdgeEditor", () => {
  it("opens on the line's current state, in Portuguese", async () => {
    setup(projectEdge({ label: "fornece", kind: "blocks" }));

    expect(await screen.findByTestId("edge-editor")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Editar ligação" })).toBeInTheDocument();
    expect(screen.getByLabelText("Texto")).toHaveValue("fornece");
    expect(screen.getByLabelText("Mostrar texto")).toBeChecked();
    expect(screen.getByText("Tipo")).toBeInTheDocument();
    expect(screen.getByText("Traço")).toBeInTheDocument();
    expect(screen.getByText("Cor")).toBeInTheDocument();
    expect(screen.getByText("Espessura")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Bloqueia/ })).toBeChecked();
  });

  it("previews every keystroke before anything is written", async () => {
    const { onPreview, onSave, user } = setup();
    await screen.findByTestId("edge-editor");

    await user.type(screen.getByLabelText("Texto"), "ok");

    expect(onPreview).toHaveBeenLastCalledWith({
      kind: "relates_to",
      label: "ok",
      style: {},
    });
    // Preview is not a write.
    expect(onSave).not.toHaveBeenCalled();
  });

  it("saves the whole draft: text, kind and style", async () => {
    const { onSave, user } = setup();
    await screen.findByTestId("edge-editor");

    await user.type(screen.getByLabelText("Texto"), "fornece");
    await user.click(screen.getByRole("radio", { name: /Depende de/ }));
    await user.click(screen.getByRole("button", { name: "Laranja" }));
    await user.click(screen.getByRole("button", { name: "Pontilhado" }));
    await user.click(screen.getByRole("button", { name: "3" }));
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      kind: "depends_on",
      label: "fornece",
      style: { dash: "dotted", colour: "orange", width: 3 },
    });
  });

  it("turning 'Mostrar texto' off hides the text without discarding it", async () => {
    const { onSave, user } = setup(projectEdge({ label: "fornece" }));
    await screen.findByTestId("edge-editor");

    await user.click(screen.getByLabelText("Mostrar texto"));
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      kind: "relates_to",
      // The text is kept — only `show_label` says not to draw it.
      label: "fornece",
      style: { show_label: false },
    });
  });

  it("clearing the text saves null, the one spelling of 'no text'", async () => {
    const { onSave, user } = setup(projectEdge({ label: "fornece" }));
    await screen.findByTestId("edge-editor");

    await user.clear(screen.getByLabelText("Texto"));
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      kind: "relates_to",
      label: null,
      style: {},
    });
  });

  it("'Predefinido' puts a field back to the kind default by dropping the key", async () => {
    const { onSave, user } = setup(projectEdge({ style: { width: 3, colour: "muted" } }));
    await screen.findByTestId("edge-editor");

    const [, defaultColour] = screen.getAllByRole("button", { name: "Predefinido" });
    await user.click(defaultColour!);
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      kind: "relates_to",
      label: null,
      style: { width: 3 },
    });
  });

  it("offers no type for a board spoke — a membership means exactly one thing", async () => {
    const { onSave, user } = setup(
      projectEdge({ id: "board-edge:b:p", family: "board", label: "agrupa" }),
    );
    await screen.findByTestId("edge-editor");

    expect(screen.queryByText("Tipo")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Bloqueia/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ label: "agrupa", style: {} }),
    );
  });

  it("Cancel and Esc both close without saving", async () => {
    const { onSave, onClose, user } = setup();
    await screen.findByTestId("edge-editor");

    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("cuts the line through the caller's existing delete path", async () => {
    const { onDelete, onSave, user } = setup();
    await screen.findByTestId("edge-editor");

    await user.click(screen.getByRole("button", { name: "Cortar" }));

    expect(onDelete).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows a refused write and disables Save while one is in flight", async () => {
    const target = projectEdge();
    const { rerender } = render(
      <EdgeEditor
        target={target}
        pending
        error="Já existe uma ligação deste tipo entre estes projetos."
        onPreview={vi.fn()}
        onSave={vi.fn()}
        onDelete={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    void rerender;

    expect(await screen.findByRole("alert")).toHaveTextContent("Já existe uma ligação");
    expect(screen.getByRole("button", { name: "A guardar…" })).toBeDisabled();
  });
});
