import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DeadlineBar } from "./DeadlineBar";

const NOW = new Date("2026-06-15T12:00:00.000Z");

describe("DeadlineBar", () => {
  it("applies the overdue class and label when the deadline has passed", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-10T00:00:00.000Z"
        deadlineAt="2026-06-14T12:00:00.000Z"
        now={NOW}
      />,
    );

    const bar = screen.getByText(/atrasada/).closest(".deadline-bar");
    expect(bar).toHaveClass("deadline-bar--overdue");
    expect(bar).toHaveAttribute("data-state", "overdue");
    // 24 h late is still in hours: days start at 48 h.
    expect(screen.getByText("atrasada 24 h")).toBeInTheDocument();
  });

  it("a long overdue reads in days, not 1305 hours", () => {
    render(
      <DeadlineBar
        createdAt="2026-03-01T00:00:00.000Z"
        // 1305 h before NOW.
        deadlineAt="2026-04-22T03:00:00.000Z"
        now={NOW}
      />,
    );

    expect(screen.getByText("atrasada 54 d")).toHaveClass("text-terracotta");
  });

  it("does not apply the overdue class before the deadline", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-10T00:00:00.000Z"
        deadlineAt="2026-06-20T00:00:00.000Z"
        now={NOW}
      />,
    );

    expect(screen.getByText("faltam 4 d")).toBeInTheDocument();
    expect(screen.getByText(/faltam/).closest(".deadline-bar")).not.toHaveClass(
      "deadline-bar--overdue",
    );
  });

  it("reads hours under 48 h", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-10T00:00:00.000Z"
        deadlineAt="2026-06-16T22:00:00.000Z"
        now={NOW}
      />,
    );

    expect(screen.getByText("faltam 34 h")).toBeInTheDocument();
  });

  it("a sub-hour deadline reads in minutes, never '0h'", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-15T00:00:00.000Z"
        deadlineAt="2026-06-15T12:30:00.000Z"
        now={NOW}
      />,
    );

    expect(screen.getByText("faltam 30 min")).toBeInTheDocument();
  });

  it("gives the progress bar the phrase as its value text", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-10T00:00:00.000Z"
        deadlineAt="2026-06-20T00:00:00.000Z"
        now={NOW}
      />,
    );

    const bar = screen.getByRole("progressbar", { name: "Prazo" });
    expect(bar).toHaveAttribute("aria-valuetext", "faltam 4 d");
    expect(bar).toHaveAttribute("aria-valuenow", "55");
  });

  it("uses the 12 px sans, not the old 10 px mono", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-10T00:00:00.000Z"
        deadlineAt="2026-06-20T00:00:00.000Z"
        now={NOW}
      />,
    );

    const label = screen.getByText("faltam 4 d");
    expect(label).toHaveClass("text-xs", "tabular-nums", "whitespace-nowrap");
    expect(label).not.toHaveClass("font-mono");
  });

  it("renders nothing when there is no deadline", () => {
    const { container } = render(
      <DeadlineBar createdAt="2026-06-10T00:00:00.000Z" deadlineAt={null} now={NOW} />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText("sem prazo")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("renders nothing for an unparseable deadline", () => {
    const { container } = render(
      <DeadlineBar createdAt="2026-06-10T00:00:00.000Z" deadlineAt="not a date" now={NOW} />,
    );

    expect(container).toBeEmptyDOMElement();
  });
  it("a done task is never 'atrasada': it says when it was finished, muted, no bar", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-01T00:00:00.000Z"
        deadlineAt="2026-06-05T12:00:00.000Z"
        status="done"
        completedAt="2026-06-10T09:00:00.000Z"
        now={NOW}
      />,
    );

    expect(screen.queryByText(/atrasada/)).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    const label = screen.getByText("concluída a 10 jun");
    expect(label).toHaveClass("text-text-muted");
    expect(label).not.toHaveClass("text-terracotta");
    expect(label.closest(".deadline-bar")).toHaveAttribute("data-state", "settled");
  });

  it("a cancelled task, or a done one with no completion time, draws nothing", () => {
    const cancelled = render(
      <DeadlineBar
        createdAt="2026-06-01T00:00:00.000Z"
        deadlineAt="2026-06-05T12:00:00.000Z"
        status="cancelled"
        now={NOW}
      />,
    );
    expect(cancelled.container).toBeEmptyDOMElement();
    cancelled.unmount();

    const { container } = render(
      <DeadlineBar
        createdAt="2026-06-01T00:00:00.000Z"
        deadlineAt="2026-06-05T12:00:00.000Z"
        status="done"
        completedAt={null}
        now={NOW}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("open work keeps its countdown", () => {
    render(
      <DeadlineBar
        createdAt="2026-06-01T00:00:00.000Z"
        deadlineAt="2026-06-05T12:00:00.000Z"
        status="blocked"
        now={NOW}
      />,
    );
    expect(screen.getByText("atrasada 10 d")).toHaveClass("text-terracotta");
  });
});
