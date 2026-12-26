import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setProjectTags = vi.fn();
const createTag = vi.fn();

vi.mock("@/actions/tags", () => ({ setProjectTags, createTag }));

const { TagPicker } = await import("./TagPicker");
const { makeProjectTag, makeTag, projectId, tagId } = await import("@/lib/data/fixtures");

const PROJECT = projectId(1);
const OTHER = projectId(2);
const TAG_A = tagId(1);
const TAG_B = tagId(2);

const TAGS = [
  makeTag({ id: TAG_A, name: "Cliente", slug: "cliente" }),
  makeTag({ id: TAG_B, name: "Interno", slug: "interno", colour: "orange" }),
];

const renderPicker = (links = [makeProjectTag(PROJECT, TAG_A)]) =>
  render(<TagPicker projectId={PROJECT} tags={TAGS} projectTags={links} />);

beforeEach(() => {
  vi.clearAllMocks();
  setProjectTags.mockResolvedValue({ ok: true });
  createTag.mockResolvedValue({ ok: true, id: "created" });
});

describe("TagPicker", () => {
  it("shows only this project's tags as pressed", () => {
    renderPicker([makeProjectTag(PROJECT, TAG_A), makeProjectTag(OTHER, TAG_B)]);

    expect(screen.getByRole("button", { name: "Cliente" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Interno" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("sends the whole desired set when a tag is assigned", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Interno" }));

    expect(setProjectTags).toHaveBeenCalledTimes(1);
    const [projectArg, idsArg] = setProjectTags.mock.calls[0] as [string, string[]];
    expect(projectArg).toBe(PROJECT);
    expect([...idsArg].sort()).toEqual([TAG_A, TAG_B].sort());
    expect(screen.getByRole("button", { name: "Interno" })).toHaveAttribute("aria-pressed", "true");
  });

  it("unassigns by sending the set without that tag", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Cliente" }));

    expect(setProjectTags).toHaveBeenCalledWith(PROJECT, []);
  });

  it("restores the previous set and reports a rejected write", async () => {
    setProjectTags.mockResolvedValue({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Interno" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sessão de administrador necessária.",
    );
    expect(screen.getByRole("button", { name: "Interno" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("creates a tag with the chosen colour and links it straight away", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.type(screen.getByLabelText("Nova etiqueta"), "Urgente");
    await user.selectOptions(screen.getByLabelText("Cor da nova etiqueta"), "terracotta");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    expect(createTag).toHaveBeenCalledWith({ name: "Urgente", colour: "terracotta" });
    expect(setProjectTags).toHaveBeenCalledTimes(1);
    const [, idsArg] = setProjectTags.mock.calls[0] as [string, string[]];
    expect(idsArg).toContain("created");
  });

  it("does not link anything when the create is refused", async () => {
    createTag.mockResolvedValue({
      ok: false,
      error: { code: "validation_failed", message: "Já existe uma etiqueta com esse nome." },
    });
    const user = userEvent.setup();
    renderPicker();

    await user.type(screen.getByLabelText("Nova etiqueta"), "Cliente");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    expect(setProjectTags).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Já existe uma etiqueta com esse nome.",
    );
  });
});
