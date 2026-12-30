/**
 * What another person sees (ADR-0032 D7). The database refuses what they may not do; these tests hold the
 * screen to it: nothing on it calls an action that is the owner's, a closed part says so, and a control is
 * drawn only where the change would be taken.
 */
import { readdirSync, readFileSync } from "node:fs";
import { render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessLevels } from "@/lib/people/presets";
import type { Viewer } from "@/lib/people/viewer";
import { OPEN } from "@/test/open-actions";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => params,
}));
vi.mock("@/lib/notes/live", () => ({ subscribeProjectNotes: () => () => {} }));

let params = new URLSearchParams();
const called: string[] = [];
const answers: Record<string, unknown> = {};

// Every server action, replaced by one that writes down that it was called.
for (const file of readdirSync("src/actions").filter((name) =>
  /^[\w-]+(?<!\.test)\.ts$/.test(name),
)) {
  const area = file.replace(/\.ts$/, "");
  const source = readFileSync(`src/actions/${file}`, "utf8");
  const names = [...source.matchAll(/^export (?:async function|const) (\w+)/gm)].map((m) => m[1]!);
  vi.doMock(`@/actions/${area}`, () =>
    Object.fromEntries(
      names.map((name) => [
        name,
        async () => {
          called.push(`${area}.${name}`);
          return answers[name] ?? { ok: false, error: { code: "not_found", message: "closed" } };
        },
      ]),
    ),
  );
}

const { SlideOver } = await import("@/components/slide-over/SlideOver");
const { ShellNav } = await import("@/components/shell/ShellNav");
const { TopBar } = await import("@/components/shell/TopBar");
const { TabBar } = await import("@/components/shell/TabBar");
const { MasterList } = await import("@/components/master-list/MasterList");
const { ViewerProvider } = await import("./viewer-context");
const { computeAllStats } = await import("@/lib/data/stats");
const { makeProject, makeTask, projectId, taskId } = await import("@/lib/data/fixtures");
type GraphSnapshot = import("@/lib/data/types").GraphSnapshot;

const PROJECT = projectId(1);
const ANA = "aaaaaaaa-0000-4000-8000-00000000000a";
const NONE: AccessLevels = {
  lead: false,
  work: "none",
  docs: "none",
  clients: "none",
  money: "none",
};
const ALL: AccessLevels = {
  lead: true,
  work: "write",
  docs: "write",
  clients: "write",
  money: "none",
};

const ana = (access: AccessLevels): Viewer => ({
  role: "member",
  id: ANA,
  name: "Ana",
  access: { [PROJECT]: access },
});

const projects = [makeProject({ id: PROJECT, name: "Ferries", context_md: "Two boats" })];
const tasks = [
  makeTask({ id: taskId(1), project_id: PROJECT, title: "Hers" }),
  makeTask({ id: taskId(2), project_id: PROJECT, title: "An agent's", assignee_type: "ai" }),
];
const snapshot = (rows = tasks): GraphSnapshot => ({
  projects,
  edges: [],
  tasks: rows,
  stats: computeAllStats(projects, rows),
  tags: [],
  projectTags: [],
  coverUrls: {},
  boards: [],
  boardProjects: [],
  boardImageUrls: {},
  regions: [],
});

const show = (viewer: Viewer, node: ReactNode) =>
  render(<ViewerProvider value={viewer}>{node}</ViewerProvider>);

const panel = (access: AccessLevels, search = `project=${PROJECT}`, rows = tasks) => {
  params = new URLSearchParams(search);
  return show(ana(access), <SlideOver snapshot={snapshot(rows)} agents={[]} />);
};

const open = new Set(
  Object.entries(OPEN).flatMap(([module, names]) =>
    names.split(" ").map((name) => `${module}.${name}`),
  ),
);

beforeEach(() => {
  called.length = 0;
  for (const key of Object.keys(answers)) delete answers[key];
});

describe("the project panel", () => {
  it.each([
    ["nothing but the base", NONE],
    ["every part", ALL],
    ["every part, reading", { ...ALL, lead: false, work: "read", docs: "read", clients: "read" }],
  ] as const)("with %s asks only what other people may ask", async (_name, access) => {
    for (const task of [taskId(1), taskId(2)]) {
      const view = panel(access, `project=${PROJECT}&task=${task}`);
      await waitFor(() => expect(screen.getByTestId("slide-over")).toBeInTheDocument());
      await new Promise((resolve) => setTimeout(resolve, 0));
      view.unmount();
    }
    expect(called.filter((name) => !open.has(name))).toEqual([]);
  });

  it("says that a part is closed, never that it is empty", () => {
    panel(NONE, undefined, []);
    for (const part of ["work", "docs", "clients", "money"]) {
      expect(screen.getByTestId(`closed-${part}`)).toHaveTextContent("Não tens acesso");
    }
    expect(screen.queryByTestId("task-list-empty")).toBeNull();
    expect(screen.queryByTestId("slide-over-counts")).toBeNull();
    expect(called).toEqual([]);
    expect(screen.getByText("Two boats")).toBeInTheDocument();
  });

  it("offers a reader no change", async () => {
    answers.listNotes = {
      ok: true,
      notes: [
        {
          id: "n",
          project_id: PROJECT,
          body_md: "A note of hers",
          category: "note",
          tags: [],
          source: "text",
          author_kind: "person",
          author_label: "Ana",
          author_profile_id: ANA,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        },
      ],
    };
    panel(
      { ...ALL, lead: false, work: "read", docs: "read", clients: "read" },
      `project=${PROJECT}&task=${taskId(1)}`,
    );
    await screen.findByText("A note of hers");
    for (const name of [/^Editar/, /^Apagar/, /^Adicionar/, /Mudar/, /Nova nota/, /Registar/]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.getByLabelText("Estado")).toBeDisabled();
    expect(within(screen.getByTestId("task-list")).queryAllByRole("checkbox")).toEqual([]);
  });

  it("lets a person with write change a task, but not one an agent has", () => {
    const { unmount } = panel(ALL, `project=${PROJECT}&task=${taskId(1)}`);
    expect(screen.getByLabelText("Estado")).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: "Concluir Hers" })).toBeEnabled();
    expect(screen.queryByRole("checkbox", { name: "Concluir An agent's" })).toBeNull();
    unmount();
    panel(ALL, `project=${PROJECT}&task=${taskId(2)}`);
    expect(screen.getByTestId("task-held")).toBeInTheDocument();
    expect(screen.getByLabelText("Estado")).toBeDisabled();
  });

  it("keeps the owner's own controls out of it, also for a lead", () => {
    const theOwners = () => [
      ...["share-button", "node-appearance", "task-schedule"].map((id) => screen.queryByTestId(id)),
      screen.queryByRole("button", { name: /^Arquivar/ }),
      screen.queryByText("Delegação"),
    ];
    const search = `project=${PROJECT}&task=${taskId(1)}`;
    const { unmount } = panel(ALL, search);
    expect(screen.getByTestId("project-rename-button")).toBeInTheDocument();
    expect(theOwners().filter((node) => node !== null)).toEqual([]);
    unmount();
    // The same names are there for the owner, so their absence above means something.
    show({ role: "owner" }, <SlideOver snapshot={snapshot()} agents={[]} />);
    expect(theOwners()).not.toContain(null);
  });
});

describe("a task with a colleague's words", () => {
  const search = `project=${PROJECT}&task=${taskId(1)}`;
  const rows = [
    makeTask({
      id: taskId(1),
      project_id: PROJECT,
      title: "Hers",
      edited_by: ANA,
      created_by: ANA,
    }),
  ];

  it("asks the owner to accept them, by name", async () => {
    params = new URLSearchParams(search);
    answers.acceptTaskText = { ok: true };
    show(
      { role: "owner", names: { [ANA]: "Ana" } },
      <SlideOver snapshot={snapshot(rows)} agents={[]} />,
    );
    expect(screen.getByTestId("colleague-text")).toHaveTextContent("Ana escreveu esta tarefa");
    screen.getByRole("button", { name: "Aceitar este texto" }).click();
    await waitFor(() => expect(called).toContain("tasks.acceptTaskText"));
  });

  it("does not trouble the colleague with it", () => {
    panel(ALL, search, rows);
    expect(screen.queryByTestId("colleague-text")).toBeNull();
  });
});

describe("the bars and the list", () => {
  it("lead to the pages for other people only, and ask for no figure", () => {
    params = new URLSearchParams();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    show(
      ana(ALL),
      <ShellNav pathname="/" snapshot={snapshot()} inbox={{ tasks, projects }}>
        <TopBar />
        <TabBar />
      </ShellNav>,
    );
    const hrefs = screen
      .getAllByRole("link", { hidden: true })
      .map((link) => link.getAttribute("href")!.split("?")[0]);
    expect([...new Set(hrefs)].sort()).toEqual(["/", "/calendario", "/contactos", "/search"]);
    expect(screen.queryByTestId("new-menu")).toBeNull();
    expect(screen.queryByTestId("inbox-button")).toBeNull();
    expect(screen.getByTestId("sign-out")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("offers in the list what each project allows", () => {
    params = new URLSearchParams("view=list");
    const { unmount } = show(ana(ALL), <MasterList snapshot={snapshot()} />);
    expect(screen.getAllByRole("checkbox", { name: /^Concluir/ })).toHaveLength(1);
    expect(screen.queryByTestId("master-list-archive-toggle")).toBeNull();
    unmount();
    show(ana({ ...ALL, work: "read" }), <MasterList snapshot={snapshot()} />);
    expect(screen.queryAllByRole("checkbox", { name: /^Concluir/ })).toEqual([]);
    expect(called).toEqual([]);
  });
});
