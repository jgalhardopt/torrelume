import { expect, serviceClient, test } from "./fixtures/auth";
import type { Locator, Page } from "@playwright/test";

/**
 * The authenticated happy path (docs/00 §7 quality bar):
 * admin login → create project → create task → toggle master list.
 *
 * The flow also walks the task list: the composer is the
 * panel's only add-task entry point, a completed task leaves the pending tray for the collapsed
 * `Concluídas` section and comes back when reopened, and both sort controls exist — the panel
 * select and the master-list `?sort=` param.
 *
 * Requires a real Supabase project (see e2e/fixtures/auth.ts); skipped entirely otherwise.
 */

test("admin: create a project, create a task, and find it from the master list", async ({
  adminPage: page,
}) => {
  const stamp = Date.now();
  const projectName = `E2E Project ${stamp}`;
  const taskTitle = `E2E Task ${stamp}`;
  let projectId: string | null = null;

  const trayRow = () =>
    page.getByTestId("task-list").getByRole("listitem").filter({ hasText: taskTitle });

  /** The UI paints optimistically; the next server read must not race the write. */
  const taskStatusInDb = async (): Promise<string | null> => {
    const { data } = await serviceClient()
      .from("tasks")
      .select("status")
      .eq("title", taskTitle)
      .maybeSingle();
    return (data?.status as string | undefined) ?? null;
  };

  try {
    // ------------------------------------------------------------- new project
    // Novo projeto, Novo board and Nova região are rows of the one "Novo" menu.
    await page.getByTestId("new-menu").click();
    await page.getByTestId("new-project-button").click();
    const projectModal = page.getByTestId("project-modal");
    await expect(projectModal).toBeVisible();

    await projectModal.getByLabel("Nome").fill(projectName);
    await projectModal.getByRole("button", { name: "Criar" }).click();
    await expect(projectModal).toBeHidden();

    // ---------------------------------------------------- project slide-over
    const slideOver = page.getByTestId("slide-over");
    await expect(slideOver).toBeVisible();
    await expect(slideOver.getByRole("heading", { name: projectName })).toBeVisible();
    await page.waitForURL(/[?&]project=/);
    projectId = new URL(page.url()).searchParams.get("project");
    expect(projectId).not.toBeNull();

    // ------------------------------------------------- new task (composer)
    // `＋ Tarefas` is the panel's one add-task entry point.
    await slideOver.getByTestId("add-tasks").click();
    await page.getByTestId("quick-add-textarea").fill(taskTitle);
    await page.getByTestId("quick-add-submit").click();
    await expect(trayRow()).toBeVisible();
    // The composer stays open for the next line; fold it back.
    await slideOver.getByTestId("add-tasks").click();

    // The row first paints as an optimistic draft; the panel swaps in the server id the
    // moment `createTasks` answers, and only then is the row writable (a mutation on a
    // draft would fail the action's uuid parse). Wait for the swap — the row may blink
    // out ("gone") between the create transition ending and the live snapshot arriving.
    await expect
      .poll(
        async () => {
          const item = trayRow().getByTestId("task-item");
          return (await item.count()) === 0 ? "gone" : item.first().getAttribute("data-optimistic");
        },
        { timeout: 60_000 },
      )
      .toBe(null);

    // -------------------------------------------- checkbox rule
    // Square = selection and it leads the row; round = completion and it trails — proven on
    // the live row, not just in a unit test.
    const taskItem = trayRow().getByTestId("task-item");
    const boxLabels = await taskItem.evaluate((el) =>
      Array.from(el.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).map(
        (box) => box.getAttribute("aria-label") ?? "",
      ),
    );
    expect(boxLabels).toEqual([`Selecionar ${taskTitle}`, `Concluir ${taskTitle}`]);
    await expect(taskItem.getByRole("checkbox", { name: `Selecionar ${taskTitle}` })).toHaveClass(
      /accent-teal/,
    );
    await expect(taskItem.getByRole("checkbox", { name: `Concluir ${taskTitle}` })).toHaveClass(
      /torrelume-complete-toggle/,
    );

    // ------------------------------------------- complete → closed section
    // The done task leaves the tray of pending work for the collapsed section.
    // `.click()`, never `.check()`: the optimistic move unmounts the row the instant the
    // write lands, so a "wait until checked" assertion would wait on a detached node.
    await trayRow()
      .getByRole("checkbox", { name: `Concluir ${taskTitle}` })
      .click();
    await expect(slideOver.getByTestId("task-list-closed-toggle")).toContainText("Concluídas (1)");
    await expect(slideOver.getByTestId("task-list-open-empty")).toBeVisible();
    await expect.poll(taskStatusInDb, { timeout: 60_000 }).toBe("done");

    // Reopen it: the master list defaults to open work and must find the row again.
    await slideOver.getByTestId("task-list-closed-toggle").click();
    await slideOver
      .getByTestId("task-list-closed-items")
      .getByRole("checkbox", { name: `Reabrir ${taskTitle}` })
      .click();
    await expect(trayRow()).toBeVisible();
    await expect.poll(taskStatusInDb, { timeout: 60_000 }).toBe("todo");

    // The panel's sort select is there and opens on the contract default.
    await expect(slideOver.getByTestId("task-list-sort")).toHaveValue("urgency");

    // Close the panel so `v` isn't swallowed by a focused field inside it.
    await slideOver.getByRole("button", { name: "Fechar painel" }).click();
    await expect(slideOver).toBeHidden();

    // ---------------------------------------------------- toggle to the list
    await page.keyboard.press("v");
    const masterList = page.getByTestId("master-list");
    await expect(masterList).toBeVisible();

    const row = page.getByTestId("master-list-row").filter({ hasText: taskTitle });
    await expect(row).toBeVisible();

    // The master-list row obeys the same rule: select leads, complete trails.
    const cols = await row.evaluate((el) =>
      Array.from(el.querySelectorAll("[data-col]")).map((cell) => cell.getAttribute("data-col")),
    );
    expect(cols[0]).toBe("select");
    expect(cols[cols.length - 1]).toBe("complete");

    // The toolbar select re-orders and the mode lives in the URL.
    await page.getByTestId("master-list-sort").selectOption("title");
    await expect(page).toHaveURL(/sort=title/);
    await expect(row).toBeVisible();

    // ----------------------------------------------- row click reopens panel
    await row.click();
    await expect(slideOver).toBeVisible();
    await expect(slideOver.getByRole("heading", { name: projectName })).toBeVisible();
  } finally {
    // `tasks.project_id` is `on delete cascade` (docs/01 §3): the project takes the task with it.
    if (projectId !== null) await serviceClient().from("projects").delete().eq("id", projectId);
  }
});

/**
 * The connect gesture (docs/03 §3 "Edges"): drag a wire out of one cloud and *drop it on
 * another cloud*, not on a 9 px handle nobody can see. This is the regression that made
 * connecting look broken — the line followed the pointer and then vanished on mouse-up —
 * so the drop deliberately lands on the target cloud's centre.
 *
 * Everything this test creates it destroys again: it runs against a real database, so the
 * new project (and, by cascade, any edge left behind) goes in the `finally`.
 */
async function centreOf(locator: Locator): Promise<[number, number]> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("element is not on screen");
  return [box.x + box.width / 2, box.y + box.height / 2];
}

const edgeIds = (page: Page): Promise<string[]> =>
  page.$$eval(".react-flow__edge", (els) =>
    els.map((el) => el.getAttribute("data-id") ?? "").filter((id) => id !== ""),
  );

/**
 * How far past the right edge of the graph a test parks the node it is about to drop a
 * wire on.
 *
 * A drop is resolved by the node under the pointer or, failing that, by the nearest handle centre
 * within `CONNECTION_RADIUS` (`src/components/canvas/connect.ts`). A node created through the UI
 * lands wherever the canvas put it — often shoulder to shoulder with the rest of the graph — and
 * an assertion about *which* project the wire reached is then an assertion about the seeded data
 * rather than about the gesture. 1200 units clears the widest cloud (320) and the radius several
 * times over.
 *
 * The offset is horizontal only, and the parked node keeps `y = 0` (well inside the graph's own
 * range): "Ver tudo" has to keep the whole canvas above React Flow's 0.15 minimum zoom, and
 * pushing a node diagonally into a far corner grows *both* extents and zooms everything down to
 * the floor, where the node is no longer on screen to be dropped on.
 */
const ISOLATION_OFFSET = 1200;

/**
 * Everything on screen for a pointer drag. "Ver tudo" first stops at the zoom where the
 * names still read (a node parked far out is then off screen and the canvas says so); pressed
 * again before the view moves, it fits the whole graph down to React Flow's 0.15 floor.
 */
async function seeEverything(page: Page): Promise<void> {
  const fit = page.getByRole("button", { name: "Ver tudo" });
  await fit.click();
  await page.waitForTimeout(400);
  await fit.click();
  await page.waitForTimeout(600);
}

/** An x past every node currently on the canvas; anything else is at least `ISOLATION_OFFSET` away. */
async function isolatedX(): Promise<number> {
  const client = serviceClient();
  const [projects, boards] = await Promise.all([
    client.from("projects").select("position_x"),
    client.from("boards").select("position"),
  ]);

  const xs = [0];
  for (const row of projects.data ?? []) xs.push(Number(row.position_x ?? 0));
  for (const row of boards.data ?? []) {
    const position = row.position as { x?: number } | null;
    if (typeof position?.x === "number") xs.push(position.x);
  }

  return Math.max(...xs) + ISOLATION_OFFSET;
}

test("admin: wire two clouds together on the canvas, then cut the wire", async ({
  adminPage: page,
}) => {
  const stamp = Date.now();
  const projectName = `E2E Edge ${stamp}`;
  let projectId: string | null = null;
  let sourceId: string | null = null;

  try {
    // The cloud the wire starts from. Its own, so the test also runs on an empty database.
    const { data: sourceRow, error: sourceError } = await serviceClient()
      .from("projects")
      .insert({ name: `E2E Edge Source ${stamp}`, slug: `e2e-edge-source-${stamp}` })
      .select("id")
      .single();
    expect(sourceError).toBeNull();
    sourceId = sourceRow?.id as string;

    // Novo projeto, Novo board and Nova região are rows of the one "Novo" menu.
    await page.getByTestId("new-menu").click();
    await page.getByTestId("new-project-button").click();
    const projectModal = page.getByTestId("project-modal");
    await projectModal.getByLabel("Nome").fill(projectName);
    await projectModal.getByRole("button", { name: "Criar" }).click();
    await expect(projectModal).toBeHidden();

    // The new project owns `?project=`, which is also the cloud's node id.
    await page.waitForURL(/[?&]project=/);
    projectId = new URL(page.url()).searchParams.get("project");
    expect(projectId).not.toBeNull();

    await page.getByTestId("slide-over").getByRole("button", { name: "Fechar painel" }).click();

    // Park the new cloud in an empty corner and *drop the wire on it*. The gesture is
    // the same one either way round, but this way the node the drop has to resolve to has no
    // neighbour within reach, so "the edge landed on the right project" is a statement about
    // the drop and not about wherever the canvas happened to place the new cloud.
    const corner = await isolatedX();
    await serviceClient()
      .from("projects")
      .update({ position_x: corner, position_y: 0 })
      .eq("id", projectId as string);
    // `goto`, not `reload`: the URL still carries `?project=`, and a reload would bring the
    // slide-over back over the canvas and its controls.
    await page.goto("/");

    // Both clouds have to be on screen for a pointer drag to reach them.
    await seeEverything(page);

    const target = page.locator(`.react-flow__node[data-id="${projectId}"]`);
    const source = page.locator(`.react-flow__node[data-id="${sourceId}"]`);
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();

    const before = await edgeIds(page);
    // A cloud has a grab point on each side; the drag starts from the right one.
    const handle = source.locator('.react-flow__handle[data-handleid="out"]');
    const [fromX, fromY] = await centreOf(handle);
    const [toX, toY] = await centreOf(target);

    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move((fromX + toX) / 2, (fromY + toY) / 2, { steps: 12 });
    await page.mouse.move(toX, toY, { steps: 12 });
    await expect(page.locator(".react-flow__connectionline")).toBeAttached();
    await page.mouse.up();

    // The edge is only on screen once the server has taken the row and Realtime echoed it.
    await expect(page.locator(".react-flow__edge")).toHaveCount(before.length + 1);
    await expect(page.getByTestId("canvas-error")).toBeHidden();

    const created = (await edgeIds(page)).find((id) => !before.includes(id));
    expect(created).toBeDefined();

    // The row, not just the count: the wire has to have reached the cloud it was
    // dropped on rather than a neighbour whose handle happened to be nearer.
    const { data: row } = await serviceClient()
      .from("project_edges")
      .select("source_id,target_id")
      .eq("id", created as string)
      .single();
    expect(row).toEqual({ source_id: sourceId, target_id: projectId });

    // ------------------------------------------------- select the edge and cut it
    await page.locator(`.react-flow__edge[data-id="${created}"]`).dispatchEvent("click");
    await expect(page.locator(`.react-flow__edge[data-id="${created}"]`)).toHaveClass(/selected/);

    await page.keyboard.press("Delete");
    await expect(page.locator(`.react-flow__edge[data-id="${created}"]`)).toHaveCount(0);
    await expect(page.locator(".react-flow__edge")).toHaveCount(before.length);
  } finally {
    // `project_edges.source_id/target_id` are `on delete cascade`, so this also takes any
    // edge the test failed to remove through the UI.
    for (const id of [projectId, sourceId]) {
      if (id !== null) await serviceClient().from("projects").delete().eq("id", id);
    }
  }
});

/**
 * The *other* wire on this canvas: dragging from a board card onto a cloud is how a
 * project joins the group, and cutting the dashed edge is how it leaves (`addProjectToBoard` /
 * `removeProjectFromBoard`). Same gesture as the dependency test above, different table, so the
 * same "drop on the target node, not on a 9 px handle" rule is what is really being proved.
 *
 * Both rows this creates are destroyed in the `finally`: deleting the board cascades to
 * `board_projects` (docs/01 §9.7), and deleting the project cascades to whatever is left.
 */
test("admin: link a board to a project by dragging, then cut the link", async ({
  adminPage: page,
}) => {
  const stamp = Date.now();
  const projectName = `E2E Board Link ${stamp}`;
  const boardTitle = `E2E Board ${stamp}`;
  const boardSlug = `e2e-board-${stamp}`;
  let projectId: string | null = null;

  try {
    // ------------------------------------------------------ a project to group
    // Novo projeto, Novo board and Nova região are rows of the one "Novo" menu.
    await page.getByTestId("new-menu").click();
    await page.getByTestId("new-project-button").click();
    const projectModal = page.getByTestId("project-modal");
    await projectModal.getByLabel("Nome").fill(projectName);
    await projectModal.getByRole("button", { name: "Criar" }).click();
    await expect(projectModal).toBeHidden();

    await page.waitForURL(/[?&]project=/);
    projectId = new URL(page.url()).searchParams.get("project");
    expect(projectId).not.toBeNull();

    await page.getByTestId("slide-over").getByRole("button", { name: "Fechar painel" }).click();

    // ---------------------------------------------------------- and a board
    await page.getByTestId("new-menu").click();
    await page.getByTestId("new-board-button").click();
    const boardDialog = page.getByTestId("new-board-dialog");
    await expect(boardDialog).toBeVisible();
    await boardDialog.getByLabel("Título").fill(boardTitle);
    await boardDialog.getByRole("button", { name: "Criar" }).click();
    await expect(boardDialog).toBeHidden();

    const board = page.locator(`.react-flow__node:has([data-slug="${boardSlug}"])`);
    await expect(board).toBeVisible();

    // Park the pair in an empty corner, 600 units apart: far enough from each other
    // that the card is never mistaken for its own drop target, and far enough from every other
    // node that nothing else is within reach of the drop. Without this the two sit among the
    // rest of the graph and the membership can land on a neighbouring project.
    const corner = await isolatedX();
    await serviceClient()
      .from("boards")
      .update({ position: { x: corner, y: 0 } })
      .eq("slug", boardSlug);
    await serviceClient()
      .from("projects")
      .update({ position_x: corner + 600, position_y: 0 })
      .eq("id", projectId as string);
    // `goto`, not `reload`: `?project=` is still in the URL and would reopen the slide-over.
    await page.goto("/");

    // Both ends have to be on screen for a pointer drag to reach them.
    await seeEverything(page);

    const cloud = page.locator(`.react-flow__node[data-id="${projectId}"]`);
    await expect(cloud).toBeVisible();
    await expect(board).toBeVisible();

    const membershipEdges = page.locator('.react-flow__edge[data-id^="board-edge:"]');
    const before = await membershipEdges.count();

    // ------------------------------------------------ drag the wire onto the cloud
    // A card has a grab point on each side; the drag starts from the bottom one.
    const handle = board.locator('.react-flow__handle[data-handleid="bottom"]');
    const [fromX, fromY] = await centreOf(handle);
    const [toX, toY] = await centreOf(cloud);

    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move((fromX + toX) / 2, (fromY + toY) / 2, { steps: 12 });
    await page.mouse.move(toX, toY, { steps: 12 });
    await expect(page.locator(".react-flow__connectionline")).toBeAttached();
    await page.mouse.up();

    // The edge id *is* the membership pair (`graph-to-flow.ts`), so it ends with the project id.
    await expect(membershipEdges).toHaveCount(before + 1);
    await expect(
      page.locator(`.react-flow__edge[data-id$=":${projectId}"]`).first(),
    ).toBeAttached();
    await expect(page.getByTestId("canvas-error")).toBeHidden();

    // docs/03 §3 — grouping is dashed, never a solid dependency line.
    const dash = await page
      .locator(`.react-flow__edge[data-id$=":${projectId}"] .react-flow__edge-path`)
      .first()
      .getAttribute("style");
    expect(dash ?? "").toContain("stroke-dasharray");

    // ------------------------------------------------- select the edge and cut it
    const edgeId = await page
      .locator(`.react-flow__edge[data-id$=":${projectId}"]`)
      .first()
      .getAttribute("data-id");
    const cut = page.locator(`.react-flow__edge[data-id="${edgeId}"]`);
    await cut.dispatchEvent("click");
    await expect(cut).toHaveClass(/selected/);

    await page.keyboard.press("Delete");
    await expect(cut).toHaveCount(0);
    await expect(membershipEdges).toHaveCount(before);
    await expect(page.getByTestId("canvas-error")).toBeHidden();
  } finally {
    // `board_projects` is `on delete cascade` on both sides, so either row takes the link with it.
    await serviceClient().from("boards").delete().eq("slug", boardSlug);
    if (projectId !== null) await serviceClient().from("projects").delete().eq("id", projectId);
  }
});
