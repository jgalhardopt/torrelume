/**
 * The Atividade log (`/activity` and the Sala's block share this list):
 * an event type with no pt-PT verb reads "registou um evento", and its raw name is shown apart as
 * an id (muted mono, at least 12 px), never as part of the sentence.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { FeedItem } from "@/lib/activity/feed";

import { ActivityDayList } from "./ActivityDayList";

const NOW = new Date("2026-11-14T10:00:00.000Z");

const item = (id: number, overrides: Partial<FeedItem>): FeedItem => ({
  id,
  type: "status",
  actor: "admin",
  created_at: "2026-11-14T09:00:00.000Z",
  task_id: `00000000-0000-4000-8000-00000000000${id}`,
  task_title: `Tarefa ${id}`,
  project_id: null,
  project_name: null,
  detail: null,
  actor_name: null,
  ...overrides,
});

function rowFor(title: string): HTMLElement {
  return screen
    .getAllByTestId("activity-item")
    .find((row) => row.textContent?.includes(title)) as HTMLElement;
}

describe("ActivityDayList", () => {
  it("says a known type as a pt-PT verb, with no raw type anywhere", () => {
    render(
      <ActivityDayList
        items={[item(1, { type: "created", project_name: "Obra" })]}
        now={NOW}
        heading="h2"
        testId="activity-list"
      />,
    );
    const row = rowFor("Tarefa 1");
    expect(within(row).getByTestId("activity-sentence")).toHaveTextContent(
      /^Alex criou a tarefa Tarefa 1$/,
    );
    expect(within(row).queryByTestId("activity-raw-type")).toBeNull();
    expect(row).toHaveTextContent("em Obra");
  });

  it("says an unknown type as 'registou um evento' and shows the raw type apart, muted mono", () => {
    render(
      <ActivityDayList
        items={[
          item(2, { type: "weird.custom_type", actor: "system", project_name: "Obra" }),
          item(3, { type: "phase_changed", actor: "system" }),
        ]}
        now={NOW}
        heading="h2"
        testId="activity-list"
      />,
    );

    const withProject = rowFor("Tarefa 2");
    const sentence = within(withProject).getByTestId("activity-sentence");
    expect(sentence).toHaveTextContent(/^Sistema registou um evento Tarefa 2$/);
    expect(sentence).not.toHaveTextContent("weird");

    const raw = within(withProject).getByTestId("activity-raw-type");
    expect(raw).toHaveTextContent("weird.custom_type");
    expect(sentence.contains(raw)).toBe(false);
    // An id: mono, muted, 12 px (`text-xs`), with a title that says why it is there.
    const meta = raw.closest("[title]") as HTMLElement;
    expect(meta).toHaveAttribute("title", "Tipo de evento ainda sem nome em português");
    expect(meta).toHaveClass("text-text-muted", "text-xs");
    expect(raw.closest(".font-mono")).not.toBeNull();
    expect(withProject).toHaveTextContent("em Obra");

    // No project: the raw type still has its own line, and the sentence stays pt-PT.
    const bare = rowFor("Tarefa 3");
    expect(within(bare).getByTestId("activity-sentence")).toHaveTextContent(
      /^Sistema registou um evento Tarefa 3$/,
    );
    expect(within(bare).getByTestId("activity-raw-type")).toHaveTextContent("phase_changed");
  });
});
