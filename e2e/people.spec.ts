import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";

import { authEnvReady, AUTH_SKIP_REASON, serviceClient, signInAsAdmin } from "./fixtures/auth";
import {
  askForCode,
  browserOf,
  MAIL_URL,
  mailTo,
  refreshWith,
  sessionOf,
  signInByMail,
  supabaseAs,
  type Received,
} from "./fixtures/people";

/**
 * Two people signed in at once, on the real sign-in, database, file store and live channel (ADR-0032).
 *
 * The owner lets a colleague in and gives them one project, without Money. Every text of the other
 * project, and every text filed under Money, carries a word that appears nowhere else; what the
 * colleague's browser is sent, page or live channel, is searched for those words at the end of each part.
 * A silent channel would pass such a search, so each part first shows that the colleague does receive
 * what is theirs.
 *
 * The parts build on each other and run in order. Needs what the other signed-in specs need, plus
 * `E2E_MAIL_URL` (e2e/README.md).
 */
const stamp = Date.now().toString(36);
const OPEN = `norte-${stamp}`;
const SHUT = `sul-${stamp}`;
const VAULT = `cofre-${stamp}`;
/** 73 519,42 as the page, the database or a phone number might write it. */
const AMOUNT = /73[\s.,\u00a0\u202f]?519/;
const EMAIL = `colega.${stamp}@example.com`;
const NAME = `Colega ${stamp}`;
/** Who gets the colleague's address after the colleague has left. */
const OTHER = `Outra ${stamp}`;

const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>document.title="ran"</script></svg>',
);

interface Side {
  context: BrowserContext;
  page: Page;
  received: Received;
}

test.describe.configure({ mode: "serial", timeout: 90_000 });
test.use({ actionTimeout: 10_000 });

test.describe("two people at once", () => {
  test.skip(!authEnvReady, AUTH_SKIP_REASON);
  test.skip(
    MAIL_URL === undefined,
    "requires E2E_MAIL_URL: the Mailpit that catches the stack's mail",
  );

  let owner: Side;
  let colleague: Side;
  const id = { open: "", shut: "", openTask: "", shutTask: "", shutFile: "", openFile: "" };
  /** The colleague's account and token, from before their access ended. */
  const former = { id: "", token: "" };
  /** When the colleague's address was last sent a code. */
  let codeSentAt = 0;
  /** The colleague's own calls to the app's functions, to be sent again with other arguments. */
  const calls: Request[] = [];
  /** A link signed while the colleague had access. */
  let signedEarlier = "";

  const one = async <T>(query: PromiseLike<{ data: T | null; error: unknown }>): Promise<T> => {
    const { data, error } = await query;
    expect(error).toBeNull();
    return data as T;
  };

  test.beforeAll(async ({ browser }) => {
    const db = serviceClient();
    const project = async (word: string): Promise<string> =>
      (
        await one<{ id: string }>(
          db
            .from("projects")
            .insert({
              name: `E2E ${word}`,
              slug: `e2e-${word}`,
              summary: `Resumo ${word}`,
              context_md: `Contexto ${word}`,
            })
            .select("id")
            .single(),
        )
      ).id;
    id.open = await project(OPEN);
    id.shut = await project(SHUT);
    const task = async (project_id: string, word: string): Promise<string> =>
      (
        await one<{ id: string }>(
          db
            .from("tasks")
            .insert({ project_id, title: `Tarefa ${word}`, description_md: `Texto ${word}` })
            .select("id")
            .single(),
        )
      ).id;
    id.openTask = await task(id.open, OPEN);
    id.shutTask = await task(id.shut, SHUT);
    for (const [project_id, word] of [
      [id.open, OPEN],
      [id.shut, SHUT],
    ]) {
      await one(db.from("project_notes").insert({ project_id, body_md: `Nota ${word}` }));
    }
    // A file in the closed project, stored for real.
    id.shutFile = crypto.randomUUID();
    const path = `${id.shutTask}/${id.shutFile}.pdf`;
    expect(
      (await db.storage.from("task-media").upload(path, PDF, { contentType: "application/pdf" }))
        .error,
    ).toBeNull();
    await one(
      db.from("task_attachments").insert({
        id: id.shutFile,
        task_id: id.shutTask,
        kind: "file",
        storage_path: path,
        mime: "application/pdf",
        size_bytes: PDF.length,
        label: `${SHUT}.pdf`,
      }),
    );

    owner = await browserOf(browser);
    await signInAsAdmin(owner.page);
    colleague = await browserOf(browser);
    colleague.page.on("request", (request) => {
      if (request.method() === "POST" && request.headers()["next-action"] !== undefined) {
        calls.push(request);
      }
    });
  });

  test.afterAll(async () => {
    const db = serviceClient();
    for (const project of [id.open, id.shut]) {
      if (project !== "") await db.from("projects").delete().eq("id", project);
    }
    await db.from("agents").delete().in("name", [NAME, OTHER]);
    const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
    for (const user of data.users) {
      if (user.email === EMAIL || user.id === former.id) await db.auth.admin.deleteUser(user.id);
    }
    await owner?.context.close();
    await colleague?.context.close();
  });

  /** Nothing of the closed project and nothing filed under Money has reached the colleague. */
  const nothingLeaked = async (): Promise<void> => {
    expect(await colleague.received.places(SHUT), "the closed project").toEqual([]);
    expect(await colleague.received.places(VAULT), "texts under Money").toEqual([]);
    expect(await colleague.received.places(AMOUNT), "amounts").toEqual([]);
  };

  const openProject = async (page: Page, project: string, task?: string): Promise<void> => {
    await page.goto(`/?project=${project}${task === undefined ? "" : `&task=${task}`}`);
    await expect(page.getByTestId("slide-over")).toBeVisible();
  };

  test("the owner writes money down, lets a colleague in and gives them one project", async () => {
    const { page } = owner;
    await openProject(page, id.open);
    const money = page.getByTestId("project-money");
    await money.getByRole("button", { name: "Valor acordado" }).click();
    await money.getByLabel("Valor acordado").fill("73519,42");
    await money.getByLabel("Nota").fill(`Acordado ${VAULT}`);
    await money.getByRole("button", { name: "Guardar" }).click();
    await expect(
      money.getByTestId("money-totals").or(money.getByText(AMOUNT)).first(),
    ).toBeVisible();
    // A note filed under Money belongs to that part, not to Documents.
    const as = supabaseAs((await sessionOf(owner.context)).access_token);
    await one(
      as
        .from("project_notes")
        .insert({ project_id: id.open, body_md: `Margem ${VAULT}: 73519,42`, is_money: true }),
    );

    // A stranger to the install asks for a code: the page says what it says to everybody, and no mail goes out.
    await askForCode(colleague.page, EMAIL);
    expect(await mailTo(EMAIL)).toEqual([]);

    await page.goto("/settings/people");
    const panel = page.getByTestId("people-panel");
    const invite = panel.getByRole("form", { name: "Dar entrada a alguém" });
    const letIn = panel.getByRole("button", { name: "Dar entrada a alguém" });
    // With nobody else in the install the form is already open.
    await expect(invite.or(letIn)).toBeVisible();
    if (await letIn.isVisible()) await letIn.click();
    await invite.getByLabel("Nome").fill(NAME);
    await invite.getByLabel("Email").fill(EMAIL);
    await invite.getByRole("button", { name: "Dar entrada" }).click();
    const row = page.getByTestId("person-row").filter({ hasText: NAME });
    await row.getByRole("button", { name: "Dar acesso" }).click();
    const form = page.getByTestId("grant-form");
    await form.getByLabel("Projeto", { exact: true }).selectOption({ label: `E2E ${OPEN}` });
    await expect(page.getByTestId("grant-preview")).toContainText("1 tarefas");
    await form.getByRole("button", { name: "Dar acesso" }).click();
    await expect(row).toContainText("1 projeto");
  });

  test("the colleague signs in with a code from the mail and sees that project only", async () => {
    const { page, received } = colleague;
    await signInByMail(page, EMAIL);
    codeSentAt = Date.now();
    await page.waitForURL((url) => url.pathname === "/");
    await openProject(page, id.open);
    const panel = page.getByTestId("slide-over");
    await expect(panel).toContainText(`Tarefa ${OPEN}`);
    await expect(panel).toContainText(`Nota ${OPEN}`);
    await expect(panel.getByTestId("closed-money")).toBeVisible();
    await expect(panel.getByTestId("closed-clients")).toBeVisible();

    // The search below means something: the same record holds what is theirs.
    expect(await received.places(OPEN)).not.toEqual([]);
    await nothingLeaked();
    // And the words are really there, for the one person who may read them.
    await owner.page.goto(`/?project=${id.open}`);
    await expect(owner.page.getByTestId("project-money")).toContainText(AMOUNT);
    expect(await owner.received.places(SHUT)).not.toEqual([]);
    expect(await owner.received.places(VAULT)).not.toEqual([]);
  });

  test("a direct address opens nothing that is closed", async () => {
    const { page, context } = colleague;
    for (const path of [
      "/activity",
      "/analytics",
      "/approvals",
      "/atlas",
      "/atlas/chamadas",
      "/correio",
      "/manual",
      "/sentinela",
      "/settings",
      "/settings/people",
    ]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/403$/);
      // What a click inside the app would fetch: the page's data without the page.
      const data = await context.request.get(`${path}?_rsc=1`, {
        headers: { rsc: "1" },
        maxRedirects: 0,
      });
      expect(data.status(), `${path} as data`).toBe(307);
    }
    await page.goto("/sala");
    await page.waitForURL((url) => url.pathname === "/");
    for (const path of [
      `/?project=${id.shut}`,
      `/?project=${id.shut}&task=${id.shutTask}`,
      `/?view=list`,
      `/calendario?task=${id.shutTask}`,
      `/contactos`,
    ]) {
      expect((await page.goto(path))?.status(), path).toBe(200);
      await page.waitForLoadState("networkidle").catch(() => undefined);
    }
    await nothingLeaked();
  });

  test("search finds what is theirs and nothing else", async () => {
    const { page } = colleague;
    await page.goto(`/search?q=${OPEN}`);
    await expect(page.getByRole("link", { name: `Tarefa ${OPEN}` })).toBeVisible();
    await expect(page.getByRole("link", { name: `Nota ${OPEN}` })).toBeVisible();
    // Only a piece of each word: the page repeats what it was asked for.
    for (const word of ["sul-", "cofre-", "3519,42"]) {
      await page.goto(`/search?q=${word}`);
      // The first: while the page is still arriving, its parts can be there twice.
      await expect(page.getByTestId("search-empty").first(), word).toBeVisible();
      await owner.page.goto(`/search?q=${word}`);
      await expect(owner.page.locator("main").getByRole("link").first(), word).toBeVisible();
    }
    await nothingLeaked();
  });

  test("a change arrives while the page is open, and only from what is theirs", async () => {
    const { page, received } = colleague;
    const asOwner = supabaseAs((await sessionOf(owner.context)).access_token);
    const rename = (to: string) =>
      one(
        asOwner
          .from("tasks")
          .update({ title: `Tarefa ${OPEN} ${to}` })
          .eq("id", id.openTask),
      );
    const live = (side: Side) =>
      expect(side.page.getByTestId("live-status")).toHaveAttribute("data-status", "live", {
        timeout: 20_000,
      });
    await openProject(page, id.open);
    await openProject(owner.page, id.open);
    await live(colleague);
    await live(owner);

    await rename("primeira");
    await expect(page.getByTestId("slide-over")).toContainText(`${OPEN} primeira`);
    expect(received.frames.some((frame) => frame.includes(`${OPEN} primeira`))).toBe(true);

    // Everything the live channel carries, in the closed project and under Money.
    const gone = await one<{ id: string }>(
      asOwner
        .from("tasks")
        .insert({ project_id: id.shut, title: `Apagada ${SHUT}` })
        .select("id")
        .single(),
    );
    await one(
      asOwner
        .from("tasks")
        .update({ title: `Mudada ${SHUT}` })
        .eq("id", id.shutTask),
    );
    await one(
      asOwner
        .from("projects")
        .update({ summary: `Novo ${SHUT}` })
        .eq("id", id.shut),
    );
    await one(
      asOwner.from("project_notes").insert({ project_id: id.shut, body_md: `Viva ${SHUT}` }),
    );
    await one(
      asOwner
        .from("project_notes")
        .insert({ project_id: id.open, body_md: `Viva ${VAULT} 73519,42`, is_money: true }),
    );
    await one(
      asOwner
        .from("project_money")
        .update({ note_md: `Mudado ${VAULT}` })
        .eq("project_id", id.open),
    );
    await one(asOwner.from("tasks").delete().eq("id", gone.id));
    // The channel keeps the order, so once this is here nothing of the above is still on its way.
    await rename("segunda");
    await expect(page.getByTestId("slide-over")).toContainText(`${OPEN} segunda`);
    // A deletion goes to everybody who listens, without asking a rule: it may carry ids and nothing else. On a stack
    // that has just started it can come a moment after the change above, so it is waited for, and only then is
    // everything before it certainly here.
    const deleted = (): string | undefined =>
      received.frames.find((frame) => frame.includes(gone.id));
    await expect
      .poll(() => deleted() !== undefined, {
        message: "the deletion in the closed project arrives",
        timeout: 15_000,
      })
      .toBe(true);
    await nothingLeaked();
    const deletion = deleted();
    const old = /"old_record":(\{[^}]*\})/.exec(deletion!)?.[1];
    expect(JSON.parse(old ?? "null")).toEqual({ id: gone.id });

    // The page listens to the notes of the project on screen only. A program of the colleague's own can
    // ask for everything, so here is one that does.
    const heard: string[] = [];
    const { access_token } = await sessionOf(colleague.context);
    const listener = supabaseAs(access_token);
    // Without this it joins as nobody, and hears nothing for the wrong reason.
    await listener.realtime.setAuth(access_token);
    const joined = new Promise<string>((resolve) => {
      const channel = listener.channel(`all-${stamp}`);
      for (const table of ["project_notes", "tasks", "projects", "interactions", "approvals"]) {
        channel.on("postgres_changes", { event: "*", schema: "public", table }, (change) => {
          heard.push(JSON.stringify(change));
        });
      }
      channel.subscribe((status) => resolve(status));
    });
    expect(await joined).toBe("SUBSCRIBED");
    // "Subscribed" comes a moment before the database side listens.
    await expect(async () => {
      await one(
        asOwner
          .from("projects")
          .update({ summary: `Eco ${OPEN}` })
          .eq("id", id.open),
      );
      expect(heard.join()).toContain(`Eco ${OPEN}`);
    }).toPass({ timeout: 20_000 });
    for (const [project_id, word, is_money] of [
      [id.shut, SHUT, false],
      [id.open, VAULT, true],
      [id.open, OPEN, false],
    ] as const) {
      await one(
        asOwner.from("project_notes").insert({ project_id, body_md: `Ouvida ${word}`, is_money }),
      );
    }
    await one(
      asOwner
        .from("tasks")
        .update({ title: `Outra ${SHUT}` })
        .eq("id", id.shutTask),
    );
    await rename("quarta");
    await expect.poll(() => heard.join(), { timeout: 20_000 }).toContain(`${OPEN} quarta`);
    expect(heard.join()).toContain(`Ouvida ${OPEN}`);
    expect(heard.join()).not.toContain(SHUT);
    expect(heard.join()).not.toContain(VAULT);
    await listener.removeAllChannels();

    // The other way round: the owner's open page shows what the colleague adds, and whose words they are.
    await page.getByTestId("add-tasks").click();
    await page.getByTestId("quick-add-textarea").fill(`Do colega ${OPEN}`);
    await page.getByTestId("quick-add-submit").click();
    const added = owner.page.getByTestId("task-item").filter({ hasText: `Do colega ${OPEN}` });
    await expect(added).toBeVisible({ timeout: 20_000 });
    const row = await one<{ id: string }>(
      asOwner.from("tasks").select("id").eq("title", `Do colega ${OPEN}`).single(),
    );
    await openProject(owner.page, id.open, row.id);
    await expect(owner.page.getByTestId("colleague-text")).toContainText(NAME);

    // To the bin and back. The database keeps the record, in the colleague's name, and the undo reads it.
    const history = async (): Promise<string[]> =>
      (
        await one<{ type: string; actor: string }[]>(
          asOwner
            .from("task_events")
            .select("type, actor")
            .eq("task_id", row.id)
            .in("type", ["deleted", "restored"])
            .order("id"),
        )
      ).map((event) => `${event.type} ${event.actor.split(":")[0]}`);
    await openProject(page, id.open, row.id);
    await page.getByRole("button", { name: "Eliminar", exact: true }).click();
    await page.getByRole("button", { name: "Confirmar eliminação" }).click();
    await expect.poll(history).toEqual(["deleted person"]);
    await page.getByRole("button", { name: "Anular" }).click();
    await expect.poll(history).toEqual(["deleted person", "restored person"]);
    await expect(added).toBeVisible({ timeout: 20_000 });
  });

  /** The files of the task on screen, by name. */
  const fileLink = (page: Page, name: string) =>
    page.getByTestId("attachment-rows").getByRole("link", { name });
  const attach = async (page: Page, name: string, buffer: Buffer): Promise<void> => {
    await page
      .getByLabel("Ficheiros do anexo")
      .setInputFiles({ name, mimeType: "application/pdf", buffer });
    await expect(fileLink(page, name)).toBeVisible({ timeout: 20_000 });
  };

  test("a real PDF opens, and a file that only says it is one is saved", async () => {
    await openProject(owner.page, id.open, id.openTask);
    await attach(owner.page, "contrato.pdf", PDF);

    const { page, context } = colleague;
    await openProject(page, id.open, id.openTask);
    await expect(fileLink(page, "contrato.pdf")).toBeVisible();
    signedEarlier = (await fileLink(page, "contrato.pdf").getAttribute("href"))!;
    const real = await context.request.get(signedEarlier);
    expect(real.status()).toBe(200);
    expect(real.headers()["content-type"]).toBe("application/pdf");
    expect(real.headers()["content-disposition"] ?? "inline").not.toContain("attachment");
    expect((await real.body()).equals(PDF)).toBe(true);

    // The colleague announces a PDF, and sends the store something else through the link they got.
    let uploadLink = "";
    const answers: number[] = [];
    const send = async (type: string, data: Buffer): Promise<number> =>
      (await context.request.put(uploadLink, { headers: { "content-type": type }, data })).status();
    await page.route("**/storage/v1/object/upload/sign/**", async (route) => {
      uploadLink = route.request().url();
      for (const type of ["image/svg+xml", "text/html", "image/png;x,text/html"]) {
        answers.push(await send(type, SVG));
      }
      // Under the name of a PDF it takes the bytes, and shows them as one: nothing runs.
      answers.push(await send("application/pdf", SVG));
      await route.fulfill({ status: 200, json: { Key: "x" } });
    });
    await attach(page, "fatura.pdf", SVG);
    await page.unroute("**/storage/v1/object/upload/sign/**");
    expect(answers).toEqual([400, 400, 400, 200]);
    // The link that brought it does not take a second file.
    expect(await send("application/pdf", PDF)).toBeGreaterThanOrEqual(400);

    await openProject(owner.page, id.open, id.openTask);
    const href = (await fileLink(owner.page, "fatura.pdf").getAttribute("href"))!;
    const fake = await owner.context.request.get(href);
    expect((await fake.body()).equals(SVG)).toBe(true);
    expect(fake.headers()["content-type"]).toBe("application/pdf");

    // A web page keeps its name and is a text to the store: saved, and harmless when that is cut off the link.
    await owner.page
      .getByLabel("Ficheiros do anexo")
      .setInputFiles({ name: "pagina.html", mimeType: "text/html", buffer: SVG });
    const link = fileLink(owner.page, "pagina.html");
    await expect(link).toBeVisible({ timeout: 20_000 });
    const saved = new URL((await link.getAttribute("href"))!);
    const tab = await owner.context.newPage();
    const download = tab.waitForEvent("download");
    await expect(tab.goto(saved.href)).rejects.toThrow(/Download is starting/);
    expect((await download).suggestedFilename()).toBe("pagina.html");
    await tab.close();
    saved.searchParams.delete("download");
    const bare = await owner.context.request.get(saved.href);
    expect(bare.status()).toBe(200);
    expect(bare.headers()["content-type"]).toContain("text/plain");
  });

  test("a file of the closed project cannot be asked for", async () => {
    const { page, context } = colleague;
    const mine = await one<{ id: string }>(
      serviceClient()
        .from("task_attachments")
        .select("id")
        .eq("task_id", id.openTask)
        .eq("label", "contrato.pdf")
        .single(),
    );
    // The app's own request for a link, sent again: first as it was, then for the other file.
    const asked = calls.findLast((request) => request.postData() === JSON.stringify([mine.id]));
    expect(asked, "the page asked for a link to its own file").toBeDefined();
    const ask = async (attachment: string): Promise<string> => {
      const headers = await asked!.allHeaders();
      const response = await context.request.post(asked!.url(), {
        headers: Object.fromEntries(
          Object.entries(headers).filter(
            ([name]) => !name.startsWith(":") && name !== "content-length",
          ),
        ),
        data: JSON.stringify([attachment]),
      });
      return response.text();
    };
    expect(await ask(mine.id)).toContain("/storage/v1/object/sign/");
    const refused = await ask(id.shutFile);
    expect(refused).toContain("not_found");
    expect(refused).not.toContain("/storage/v1/");

    // Nor from the store itself, with the colleague's own token.
    const store = supabaseAs((await sessionOf(context)).access_token).storage.from("task-media");
    const path = `${id.shutTask}/${id.shutFile}.pdf`;
    expect((await store.download(path)).data).toBeNull();
    expect((await store.createSignedUrl(path, 60)).data).toBeNull();
    expect((await store.list(id.shutTask)).data ?? []).toEqual([]);
    expect((await store.upload(`${id.openTask}/x.pdf`, PDF)).data).toBeNull();
    await page.goto(`/?project=${id.open}`);
  });

  test("without the app, the colleague's own token reaches the same and no more", async () => {
    const { access_token } = await sessionOf(colleague.context);
    const db = supabaseAs(access_token);
    const own = await one<{ id: string }[]>(db.from("projects").select("id"));
    expect(own.map((row) => row.id)).toEqual([id.open]);
    const tasks = await one<{ project_id: string }[]>(db.from("tasks").select("project_id"));
    expect(new Set(tasks.map((row) => row.project_id))).toEqual(new Set([id.open]));
    const notes = await one<{ body_md: string }[]>(db.from("project_notes").select("body_md"));
    expect(notes.map((row) => row.body_md).sort()).toEqual([`Nota ${OPEN}`, `Ouvida ${OPEN}`]);
    for (const table of [
      "project_money",
      "project_money_lines",
      "contacts",
      "interactions",
      "access_grants",
      "agents",
      "api_keys",
      "mandates",
      "mail_accounts",
      "app_settings",
      "audit_log",
      "share_links",
    ]) {
      expect((await db.from(table).select("*").limit(1)).data ?? [], table).toEqual([]);
    }

    // The planner's estimate is made over everybody's rows. A gateway of this project refuses the question;
    // where there is none, the answer is the same whatever it compares with.
    const estimate = async (column: string, value: string): Promise<string> => {
      const { count, status } = await db
        .from("tasks")
        .select("id", { count: "planned", head: true })
        .lt(column, value);
      return status === 400 ? "refused" : String(count);
    };
    const estimates = [
      await estimate("title", "A"),
      await estimate("title", "zz"),
      await estimate("created_at", "2001-01-01"),
      await estimate("created_at", "2101-01-01"),
    ];
    test.info().annotations.push({ type: "row estimates", description: estimates.join(", ") });
    expect(new Set(estimates).size, estimates.join(", ")).toBe(1);

    // Writing: theirs works, the rest does not, and nobody gives themselves more.
    const { sub } = JSON.parse(
      Buffer.from(access_token.split(".")[1]!, "base64url").toString("utf8"),
    ) as { sub: string };
    const changed = await one<{ id: string }[]>(
      db.from("tasks").update({ priority: "high" }).eq("id", id.openTask).select("id"),
    );
    expect(changed).toHaveLength(1);
    const refused = {
      "another project's task": db
        .from("tasks")
        .update({ title: "x" })
        .eq("id", id.shutTask)
        .select("id"),
      "moving a task there": db
        .from("tasks")
        .update({ project_id: id.shut })
        .eq("id", id.openTask)
        .select("id"),
      "a task there": db.from("tasks").insert({ project_id: id.shut, title: "x" }).select("id"),
      "a project's texts": db
        .from("projects")
        .update({ context_md: "x" })
        .eq("id", id.open)
        .select("id"),
      access: db
        .from("access_grants")
        .insert({ profile_id: sub, project_id: id.shut, work: "write" })
        .select("id"),
      "a role": db.from("profiles").update({ role: "admin" }).eq("id", sub).select("id"),
      "a task for good": db.from("tasks").delete().eq("id", id.openTask).select("id"),
    };
    for (const [what, query] of Object.entries(refused)) {
      const { data, error } = await query;
      expect(data ?? [], what).toEqual([]);
      // No row, or "you may not": never a mistake in the question.
      expect(["42501", undefined], `${what}: ${error?.message}`).toContain(error?.code);
    }
    const task = await one<{ project_id: string }>(
      serviceClient().from("tasks").select("project_id").eq("id", id.openTask).single(),
    );
    expect(task.project_id).toBe(id.open);
    await nothingLeaked();
  });

  /** The colleague's row in the owner's settings, opened. */
  const personRow = async () => {
    await owner.page.goto("/settings/people");
    const row = owner.page.getByTestId("person-row").filter({ hasText: NAME });
    await row.getByRole("button", { name: NAME }).first().click();
    return row;
  };

  test("Money opens when it is given and closes when it is taken away", async () => {
    const row = await personRow();
    const setMoney = async (level: string): Promise<void> => {
      await row.getByRole("button", { name: /^Alterar o acesso/ }).click();
      const form = owner.page.getByTestId("grant-form");
      await form.getByLabel("Dinheiro", { exact: true }).selectOption({ label: level });
      await form.getByRole("button", { name: "Guardar" }).click();
      await expect(form).toBeHidden();
    };
    const { page, context } = colleague;
    const db = supabaseAs((await sessionOf(context)).access_token);

    await setMoney("Ler");
    await openProject(page, id.open);
    await expect(page.getByTestId("project-money")).toContainText(AMOUNT);
    expect(await one<unknown[]>(db.from("project_money").select("*"))).toHaveLength(1);

    await setMoney("Fechado");
    expect(await one<unknown[]>(db.from("project_money").select("*"))).toEqual([]);
    colleague.received.forget();
    await openProject(page, id.open);
    await expect(page.getByTestId("closed-money")).toBeVisible();
    await nothingLeaked();
  });

  test("when access ends, the page that is still open gets nothing more", async () => {
    const { page, context, received } = colleague;
    const session = await sessionOf(context);
    const db = supabaseAs(session.access_token);
    former.token = session.access_token;
    await expect(page.getByTestId("live-status")).toHaveAttribute("data-status", "live", {
      timeout: 20_000,
    });
    // The page reads itself once more after joining the channel; from here on it only waits.
    await page.waitForTimeout(4_000);
    // Works until this moment, so what follows is the end of the access and not a dead page.
    expect(await one<unknown[]>(db.from("projects").select("id"))).toHaveLength(1);

    const row = await personRow();
    await row.getByRole("button", { name: "Terminar o acesso" }).click();
    await row
      .getByRole("form", { name: `Terminar o acesso de ${NAME}` })
      .getByRole("button", { name: "Terminar o acesso" })
      .click();
    await expect(owner.page.getByTestId("people-gone")).toContainText(NAME);

    // The token has most of its hour left. It opens nothing.
    for (const table of ["projects", "tasks", "project_notes", "profiles"]) {
      expect((await db.from(table).select("*")).data ?? [], table).toEqual([]);
    }
    expect((await db.rpc("my_access")).data ?? []).toEqual([]);
    expect(await refreshWith(session.refresh_token)).toBeGreaterThanOrEqual(400);

    // The live channel of the open page stays silent while the owner's shows the change.
    received.forget();
    await openProject(owner.page, id.open);
    const asOwner = supabaseAs((await sessionOf(owner.context)).access_token);
    await one(
      asOwner
        .from("tasks")
        .update({ title: `Tarefa ${OPEN} terceira` })
        .eq("id", id.openTask),
    );
    await expect(owner.page.getByTestId("slide-over")).toContainText(`${OPEN} terceira`);
    await page.waitForTimeout(3_000);
    expect(await received.places("terceira")).toEqual([]);
    // Silent, not disconnected: the page is still there and its channel still joined.
    await expect(page.getByTestId("live-status")).toHaveAttribute("data-status", "live");
    await expect(page.getByTestId("slide-over")).toContainText(`${OPEN} quarta`);

    // A click in the open page changes nothing and leads out.
    await page.getByTestId("add-tasks").click();
    await page.getByTestId("quick-add-textarea").fill(`Tarde demais ${OPEN}`);
    await page.getByTestId("quick-add-submit").click();
    await expect(page).toHaveURL(/\/(login|403)/, { timeout: 20_000 });
    expect(
      await one<unknown[]>(
        serviceClient().from("tasks").select("id").eq("title", `Tarde demais ${OPEN}`),
      ),
    ).toEqual([]);
    await page.goto(`/?project=${id.open}`);
    await expect(page).toHaveURL(/\/(login|403)/);
    expect(await received.places("terceira")).toEqual([]);

    // No new code either; the page still does not say why.
    const mails = (await mailTo(EMAIL)).length;
    await context.clearCookies();
    await askForCode(page, EMAIL);
    expect(await mailTo(EMAIL)).toHaveLength(mails);

    // The one thing that outlives the access: a link signed before, for at most an hour (ADR-0032 D8).
    const claims = new URL(signedEarlier).searchParams.get("token")!.split(".")[1]!;
    const { iat, exp } = JSON.parse(Buffer.from(claims, "base64url").toString("utf8")) as {
      iat: number;
      exp: number;
    };
    expect(exp - iat).toBeLessThanOrEqual(3_600);
  });

  test("the address comes back as somebody else: an account of their own, and the old name stays", async ({
    browser,
  }) => {
    const db = serviceClient();
    const profileAt = (email: string) =>
      one<{ id: string; name: string; role: string; closed_at: string | null }>(
        db.from("profiles").select("id, name, role, closed_at").eq("email", email).single(),
      );
    former.id = (await profileAt(EMAIL)).id;

    const { page } = owner;
    await page.goto("/settings/people");
    const panel = page.getByTestId("people-panel");
    const invite = panel.getByRole("form", { name: "Dar entrada a alguém" });
    const letIn = panel.getByRole("button", { name: "Dar entrada a alguém" });
    await expect(invite.or(letIn)).toBeVisible();
    if (await letIn.isVisible()) await letIn.click();
    await invite.getByLabel("Nome").fill(OTHER);
    await invite.getByLabel("Email").fill(EMAIL);
    await invite.getByRole("button", { name: "Dar entrada" }).click();

    // The page asks first, and until the answer nothing has changed.
    const question = invite.getByRole("group", { name: "A mesma pessoa?" });
    await expect(question).toContainText(NAME);
    expect(await profileAt(EMAIL)).toMatchObject({ id: former.id, name: NAME });
    expect((await profileAt(EMAIL)).closed_at).not.toBeNull();
    await question.getByRole("button", { name: "Não, outra pessoa" }).click();
    await expect(page.getByTestId("person-row").filter({ hasText: OTHER })).toBeVisible();
    const gone = page.getByTestId("people-gone");
    await expect(gone).toContainText(NAME);
    await expect(gone).toContainText("o endereço é agora de outra pessoa");
    await expect(gone).not.toContainText(EMAIL);

    // Two accounts: the address belongs to the new one, the name on the history to the old one.
    const now = await profileAt(EMAIL);
    expect(now).toMatchObject({ name: OTHER, role: "member", closed_at: null });
    expect(now.id).not.toBe(former.id);
    const released = `${former.id}@released.invalid`;
    const before = await profileAt(released);
    expect(before).toMatchObject({ id: former.id, name: NAME, role: "member" });
    expect(before.closed_at).not.toBeNull();
    const agents = await one<{ name: string; active: boolean; profile_id: string }[]>(
      db.from("agents").select("name, active, profile_id").in("profile_id", [former.id, now.id]),
    );
    expect(agents.sort((a, b) => Number(a.active) - Number(b.active))).toEqual([
      { name: NAME, active: false, profile_id: former.id },
      { name: OTHER, active: true, profile_id: now.id },
    ]);
    // The auth server knows the old account by no address that mail reaches, and keeps it blocked.
    const { data: old } = await db.auth.admin.getUserById(former.id);
    expect(old.user?.email).toBe(released);
    expect(JSON.stringify(old.user?.identities ?? [])).not.toContain(EMAIL);
    const blocked = (old.user as { banned_until?: string } | null)?.banned_until;
    expect(new Date(blocked ?? 0).getTime()).toBeGreaterThan(Date.now());

    // The new person signs in with a code of their own, as that account, and starts with nothing. The app sends
    // one address a second code only after a minute, whoever holds it by then.
    await page.waitForTimeout(Math.max(0, codeSentAt + 62_000 - Date.now()));
    const fresh = await browserOf(browser);
    try {
      await signInByMail(fresh.page, EMAIL);
      const { access_token } = await sessionOf(fresh.context);
      const claims = JSON.parse(
        Buffer.from(access_token.split(".")[1]!, "base64url").toString("utf8"),
      ) as { sub: string };
      expect(claims.sub).toBe(now.id);
      const mine = supabaseAs(access_token);
      for (const table of ["projects", "tasks", "project_notes"]) {
        expect((await mine.from(table).select("*")).data ?? [], table).toEqual([]);
      }
      expect((await mine.rpc("my_access")).data ?? []).toEqual([]);
      expect(await fresh.received.places(OPEN), "what the first person could open").toEqual([]);
    } finally {
      await fresh.context.close();
    }

    // Whoever held the address before is as shut out as a minute ago.
    const theirs = supabaseAs(former.token);
    for (const table of ["projects", "tasks", "project_notes", "profiles"]) {
      expect((await theirs.from(table).select("*")).data ?? [], table).toEqual([]);
    }
  });
});
