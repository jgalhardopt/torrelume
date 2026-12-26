/**
 * The Relatórios tab: series with their current version, the body through the safe
 * markdown renderer (no raw HTML, no script), the version switcher with superseded versions marked,
 * and the link to the task.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/actions/reports", () => ({ listProjectReports: vi.fn(), getReport: vi.fn() }));

const { ReportsTab } = await import("./ReportsTab");
const { FIXTURE_AGENTS, FIXTURE_REPORTS, fixtureLoadReport, fixtureLoadReports } =
  await import("@/components/sentinel/fixtures");

const PROJECT = "11111111-0000-4000-8000-000000000001";
const AGENTS = FIXTURE_AGENTS.map((a) => ({
  id: a.id,
  name: a.name,
  slug: a.slug,
  kind: "ai" as const,
}));

function setup(loadReport = vi.fn(fixtureLoadReport)) {
  const onOpenTask = vi.fn();
  const view = render(
    <ReportsTab
      projectId={PROJECT}
      agents={AGENTS}
      taskTitles={new Map([[FIXTURE_REPORTS[0]!.task_id!, "Rever a página Sentinela"]])}
      onOpenTask={onOpenTask}
      loadReports={vi.fn(fixtureLoadReports) as never}
      loadReport={loadReport as never}
    />,
  );
  return { onOpenTask, loadReport, ...view };
}

describe("ReportsTab", () => {
  it("lists one row per series with its current version and author", async () => {
    setup();
    const series = await screen.findAllByTestId("report-series");
    expect(series).toHaveLength(2);
    expect(series[0]).toHaveTextContent("Revisão de segurança — página Sentinela");
    expect(series[0]).toHaveTextContent("v2");
    expect(series[0]).toHaveTextContent("2 versões");
    expect(series[0]).toHaveTextContent("Agente reviewer-sonnet");
    expect(series[1]).toHaveTextContent("Alex");
  });

  it("renders the body safely: markdown elements, a table, a script only as text", async () => {
    const user = userEvent.setup();
    const { container } = setup();
    await user.click(await screen.findByText("Revisão de segurança — página Sentinela"));
    const view = await screen.findByTestId("report-view");
    expect(await within(view).findByText("resolvido")).toHaveProperty("tagName", "STRONG");
    expect(within(view).getByTestId("markdown-table")).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(within(view).getByTestId("markdown-code")).toHaveTextContent(
      "<script>alert('isto é texto')</script>",
    );
  });

  it("switches versions; the old one is marked superseded and loaded on demand", async () => {
    const user = userEvent.setup();
    const { loadReport } = setup();
    await user.click(await screen.findByText("Revisão de segurança — página Sentinela"));
    const versions = await screen.findByTestId("report-versions");
    const [v2, v1] = within(versions).getAllByRole("button");
    expect(v2).toHaveAttribute("aria-pressed", "true");
    expect(v2).toHaveTextContent("atual");
    expect(v1).toHaveTextContent("substituída");
    expect(v1).toHaveAttribute("data-superseded", "1");

    await user.click(v1!);
    expect(loadReport).toHaveBeenLastCalledWith(PROJECT, FIXTURE_REPORTS[1]!.id);
    expect(await screen.findByTestId("report-superseded")).toHaveTextContent("a atual é a v2");
    expect(await screen.findByText("falta o teste do botão Parar tudo")).toBeInTheDocument();
  });

  it("opens the report's task", async () => {
    const user = userEvent.setup();
    const { onOpenTask } = setup();
    await user.click(await screen.findByText("Revisão de segurança — página Sentinela"));
    await user.click(await screen.findByTestId("report-task-link"));
    expect(onOpenTask).toHaveBeenCalledWith(FIXTURE_REPORTS[0]!.task_id);
  });

  it("says when there is nothing, and when the read failed", async () => {
    render(
      <ReportsTab
        projectId={PROJECT}
        agents={[]}
        loadReports={
          vi.fn(async () => ({ ok: true as const, reports: [], truncated: false })) as never
        }
      />,
    );
    expect(await screen.findByTestId("reports-empty")).toBeInTheDocument();
  });

  it("a failed read is an alert with a retry", async () => {
    render(
      <ReportsTab
        projectId={PROJECT}
        agents={[]}
        loadReports={
          vi.fn(async () => ({
            ok: false as const,
            error: {
              code: "internal_error" as const,
              message: "Não foi possível ler os relatórios.",
            },
          })) as never
        }
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não foi possível ler os relatórios.",
    );
    // The kit's ErrorState, with a sentence-case retry.
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });
});
