import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeProject, makeTask } from "@/lib/data/fixtures";

const replace = vi.fn();
let currentParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => currentParams,
}));

// The URL is rewritten with `history.replaceState` (no RSC refetch); the assertions below keep
// reading the same `(url, { scroll: false })` shape.
vi.mock("@/lib/url/replace-url", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/url/replace-url")>()),
  replaceUrl: (url: string) => replace(url, { scroll: false }),
}));

const { TopBar, viewFromParams } = await import("./TopBar");
const { ShellNav } = await import("./ShellNav");

type BarProps = Parameters<typeof TopBar>[0];
type NavProps = Omit<Parameters<typeof ShellNav>[0], "children">;

/** The bar inside a host's `ShellNav` (the home page by default). */
function renderBar(search = "", props: BarProps = {}, nav: NavProps = {}) {
  currentParams = new URLSearchParams(search);
  return render(
    <ShellNav {...nav}>
      <TopBar {...props} />
    </ShellNav>,
  );
}

const mainNav = () => within(screen.getByRole("navigation", { name: "Navegação principal" }));

function stubPhone(): void {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: true,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("TopBar — one nav on every page", () => {
  it("links Sala, Lista, Canvas and Aprovações and marks the canvas on the bare home page", () => {
    renderBar();

    const nav = mainNav();
    expect(nav.getByRole("link", { name: "Sala" })).toHaveAttribute("href", "/sala");
    expect(nav.getByRole("link", { name: "Lista" })).toHaveAttribute("href", "/?view=list");
    expect(nav.getByRole("link", { name: "Canvas" })).toHaveAttribute("href", "/?view=canvas");
    expect(nav.getByRole("link", { name: "Aprovações" })).toHaveAttribute("href", "/approvals");

    expect(nav.getByRole("link", { name: "Canvas" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("link", { name: "Lista" })).not.toHaveAttribute("aria-current");
  });

  it("marks Lista on ?view=list", () => {
    renderBar("view=list");

    expect(mainNav().getByRole("link", { name: "Lista" })).toHaveAttribute("aria-current", "page");
  });

  it("switches the view in place on the home page instead of navigating", async () => {
    const user = userEvent.setup();
    renderBar();

    await user.click(mainNav().getByRole("link", { name: "Lista" }));
    expect(replace).toHaveBeenCalledWith("/?view=list", { scroll: false });
  });

  it("goes back to the bare root for the canvas on a desktop", async () => {
    const user = userEvent.setup();
    renderBar("view=list");

    await user.click(mainNav().getByRole("link", { name: "Canvas" }));
    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });

  it("keeps the slide-over selection params when switching", async () => {
    const user = userEvent.setup();
    renderBar("project=p1&task=t1");

    await user.click(mainNav().getByRole("link", { name: "Lista" }));
    expect(replace).toHaveBeenCalledWith("/?project=p1&task=t1&view=list", { scroll: false });
  });

  it("on a phone opens on the list and asks for the canvas by name", async () => {
    stubPhone();
    renderBar();

    expect(mainNav().getByRole("link", { name: "Lista" })).toHaveAttribute("aria-current", "page");
    await userEvent.setup().click(mainNav().getByRole("link", { name: "Canvas" }));
    expect(replace).toHaveBeenCalledWith("/?view=canvas", { scroll: false });
  });

  it("off the home page marks the page's own entry, and Mais when it lives there", async () => {
    const user = userEvent.setup();
    renderBar("", {}, { pathname: "/activity" });

    const nav = mainNav();
    expect(nav.getByRole("link", { name: "Lista" })).not.toHaveAttribute("aria-current");
    expect(nav.getByRole("link", { name: "Canvas" })).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("nav-more")).toHaveAttribute("data-current", "true");

    await user.click(screen.getByTestId("nav-more"));
    const more = screen.getByRole("group", { name: "Mais" });
    expect(within(more).getByRole("link", { name: "Atividade" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("marks Aprovações on its page", () => {
    renderBar("", {}, { pathname: "/approvals" });

    expect(mainNav().getByTestId("nav-approvals")).toHaveAttribute("aria-current", "page");
  });
});

describe("TopBar — icons in themed groups", () => {
  it("draws Trabalho as icons named by aria-label, with no visible word", () => {
    renderBar();
    for (const key of ["sala", "lista", "canvas"]) {
      const link = screen.getByTestId(`nav-${key}`);
      expect(link.querySelector("svg")).not.toBeNull();
      expect(link).toHaveTextContent("");
    }
    expect(screen.getByTestId("nav-sala")).toHaveAccessibleName("Sala");
  });

  it("keeps a word for Aprovações and Triagem from 60rem (icon and count below)", () => {
    renderBar("", {}, { approvalsCount: 2, inboxCount: 1 });
    const approvals = screen.getByTestId("nav-approvals");
    expect(approvals.querySelector("svg")).not.toBeNull();
    expect(within(approvals).getByText("Aprovações")).toHaveClass("hidden", "wide:inline");
    expect(within(screen.getByTestId("inbox-button")).getByText("Triagem")).toHaveClass("hidden");
  });

  it("puts a rule between Trabalho and À espera de ti, and before Mais", () => {
    renderBar();
    const nav = screen.getByTestId("main-nav");
    // One after Canvas, one before Mais (no inline entries measured in jsdom).
    const rules = nav.querySelectorAll(":scope > div > span.w-px[aria-hidden='true']");
    expect(rules.length).toBe(2);
  });

  it("names an icon in a tooltip on hover, after a short delay, and hides it on leave", () => {
    vi.useFakeTimers();
    try {
      renderBar();
      const sala = screen.getByTestId("nav-sala");
      fireEvent.pointerEnter(sala, { pointerType: "mouse" });
      expect(screen.queryByTestId("nav-tip")).toBeNull();
      act(() => vi.advanceTimersByTime(300));
      expect(screen.getByTestId("nav-tip")).toHaveTextContent("Sala");
      expect(screen.getByTestId("nav-tip")).toHaveAttribute("aria-hidden", "true");
      fireEvent.pointerLeave(sala);
      expect(screen.queryByTestId("nav-tip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no tooltip for a finger (no hover on touch)", () => {
    vi.useFakeTimers();
    try {
      renderBar();
      fireEvent.pointerEnter(screen.getByTestId("nav-sala"), { pointerType: "touch" });
      act(() => vi.advanceTimersByTime(600));
      expect(screen.queryByTestId("nav-tip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says HITL in the Aprovações tooltip, and hides it on a click", () => {
    vi.useFakeTimers();
    try {
      renderBar();
      const approvals = screen.getByTestId("nav-approvals");
      fireEvent.pointerEnter(approvals, { pointerType: "mouse" });
      act(() => vi.advanceTimersByTime(300));
      expect(screen.getByTestId("nav-tip")).toHaveTextContent("Aprovações (HITL)");
      fireEvent.pointerDown(approvals);
      expect(screen.queryByTestId("nav-tip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists the Mais entries under Comunicação, Supervisão and Sistema", async () => {
    const user = userEvent.setup();
    renderBar();
    await user.click(screen.getByTestId("nav-more"));
    const more = screen.getByRole("group", { name: "Mais" });
    const order = Array.from(
      more.querySelectorAll("[data-testid^='more-group-'], a"),
      (element) => element.getAttribute("data-testid") ?? element.textContent,
    ).filter((value) => value !== "Canvas" && value !== "Trabalho" && value !== "more-lista");
    expect(order).toEqual([
      "more-group-comms",
      "more-atlas",
      "more-correio",
      "more-calendario",
      "more-contactos",
      "more-group-oversight",
      "activity-button",
      "more-analytics",
      "more-sentinela",
      "more-group-system",
      "more-search",
      "more-settings",
      "more-manual",
    ]);
  });
});

describe("TopBar — without a ShellNav (loading skeleton)", () => {
  it("renders the same shape, inert: no menus, no palette, no test ids", () => {
    currentParams = new URLSearchParams();
    render(<TopBar />);

    expect(screen.getByRole("banner")).toHaveTextContent("Torrelume");
    expect(mainNav().getByRole("link", { name: "Lista" })).toHaveAttribute("href", "/?view=list");
    expect(screen.queryByTestId("new-menu")).toBeNull();
    expect(screen.queryByTestId("search-button")).toBeNull();
    expect(screen.queryByTestId("nav-more")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("TopBar — Mais", () => {
  it("is closed until asked, then lists every other destination and Ajuda", async () => {
    const user = userEvent.setup();
    renderBar();

    expect(screen.queryByRole("group", { name: "Mais" })).toBeNull();
    const trigger = screen.getByTestId("nav-more");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    const more = within(screen.getByRole("group", { name: "Mais" }));
    expect(more.getByRole("link", { name: "Atividade" })).toHaveAttribute("href", "/activity");
    expect(more.getByRole("link", { name: "Analítica" })).toHaveAttribute("href", "/analytics");
    expect(more.getByRole("link", { name: "Sentinela" })).toHaveAttribute("href", "/sentinela");
    expect(more.getByRole("link", { name: "Pesquisa" })).toHaveAttribute("href", "/search");
    expect(more.getByRole("link", { name: "Definições" })).toHaveAttribute("href", "/settings");
    expect(more.getByRole("link", { name: "Manual" })).toHaveAttribute("href", "/manual");
    expect(more.getByRole("button", { name: "Ajuda" })).toBeInTheDocument();
  });

  it("closes on Esc", async () => {
    const user = userEvent.setup();
    renderBar();

    await user.click(screen.getByTestId("nav-more"));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("group", { name: "Mais" })).toBeNull();
    expect(screen.getByTestId("nav-more")).toHaveAttribute("aria-expanded", "false");
  });
});

describe("TopBar — menus and the keyboard", () => {
  // The dialog an item opens remembers the focused element; that used to be the item, in a
  // menu hidden a moment later, so closing the dialog dropped the focus on <body>.
  it("gives the focus back to Novo when Novo projeto closes", async () => {
    const user = userEvent.setup();
    renderBar("", {}, { pathname: "/sala" });

    await user.click(screen.getByTestId("new-menu"));
    await user.click(screen.getByTestId("new-project-button"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("new-menu")).toHaveFocus();
  });

  it("gives the focus back to Mais when Ajuda closes", async () => {
    const user = userEvent.setup();
    renderBar("", {}, { pathname: "/sala" });

    await user.click(screen.getByTestId("nav-more"));
    await user.click(screen.getByTestId("help-button"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("nav-more")).toHaveFocus();
  });

  // The menu is portalled to the end of <body>; Tab out of it must not carry on from there.
  it("Shift+Tab before the first item closes the menu on its trigger", async () => {
    const user = userEvent.setup();
    renderBar("", {}, { pathname: "/sala" });

    const trigger = screen.getByTestId("nav-more");
    await user.click(trigger);
    const more = screen.getByRole("group", { name: "Mais" });
    within(more).getByRole("link", { name: "Atividade" }).focus();

    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(screen.queryByRole("group", { name: "Mais" })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("Tab past the last item closes the menu and goes on after the trigger", async () => {
    // jsdom lays nothing out; give every element a box so the tab order can be walked.
    // The phone-only comms icons (`sm:hidden`) have no box on a desktop bar.
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (
      this: HTMLElement,
    ) {
      return (this.classList.contains("sm:hidden")
        ? []
        : [new DOMRect(0, 0, 10, 10)]) as unknown as DOMRectList;
    });
    const user = userEvent.setup();
    renderBar("", {}, { pathname: "/sala" });

    await user.click(screen.getByTestId("nav-more"));
    screen.getByTestId("help-button").focus();

    await user.keyboard("{Tab}");
    expect(screen.queryByRole("group", { name: "Mais" })).toBeNull();
    // After Mais in the bar comes Ligar ao Atlas, then Pesquisar.
    expect(screen.getByTestId("quick-call")).toHaveFocus();
  });
});

describe("TopBar — counts", () => {
  it("shows the Aprovações count only when there is blocked work", () => {
    const { unmount } = renderBar("", {}, { approvalsCount: 0 });
    expect(screen.queryByTestId("hitl-counter")).not.toBeInTheDocument();
    unmount();

    renderBar("", {}, { approvalsCount: 3 });
    expect(screen.getByTestId("hitl-counter")).toHaveTextContent("3");
    expect(screen.getByTestId("nav-approvals")).toHaveAccessibleName(
      "Aprovações, 3 pedidos por decidir",
    );
  });

  // The figure arrives after paint: its slot is there from the start, so nothing jumps.
  it("keeps the count's slot while the figure is unknown or zero", () => {
    const { unmount } = renderBar("", {}, { approvalsCount: null });
    const unknown = screen.getByTestId("nav-approvals").querySelector(".min-w-\\[2ch\\]");
    expect(unknown).not.toBeNull();
    expect(unknown).toHaveClass("invisible");
    expect(unknown).toBeEmptyDOMElement();
    unmount();

    renderBar("", {}, { approvalsCount: 3 });
    expect(screen.getByTestId("hitl-counter")).not.toHaveClass("invisible");
  });

  it("links the inbox to the home page where the drawer has no data", () => {
    renderBar("", {}, { pathname: "/analytics", inboxCount: 2 });

    const inbox = screen.getByTestId("inbox-button");
    expect(inbox).toHaveAttribute("href", "/?view=list&inbox=1");
    expect(inbox).toHaveAccessibleName("Triagem, 2 tarefas por arquivar");
    expect(screen.getByTestId("inbox-count")).toHaveTextContent("2");
  });

  it("opens the drawer in place where it has data", async () => {
    const user = userEvent.setup();
    const inbox = {
      tasks: [makeTask({ id: "t1", project_id: null, title: "Por arquivar" })],
      projects: [makeProject({ id: "p1", name: "Obra" })],
    };
    renderBar("", {}, { inbox, inboxCount: 1 });

    const button = screen.getByTestId("inbox-button");
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("aria-expanded", "false");

    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
  });

  // The Sala's link to an unfiled task: the drawer opens on that task.
  it("opens the drawer on an unfiled task from ?inbox=1&task= and drops both", async () => {
    const inbox = {
      tasks: [
        makeTask({ id: "t1", project_id: null, title: "Outra" }),
        makeTask({ id: "t2", project_id: null, title: 'Reset "urgente" do servidor' }),
      ],
      projects: [makeProject({ id: "p1", name: "Obra" })],
    };
    renderBar("view=list&inbox=1&task=t2", {}, { inbox, inboxCount: 2 });

    expect(screen.getByTestId("inbox-button")).toHaveAttribute("aria-expanded", "true");
    expect(replace).toHaveBeenCalledWith("/?view=list", { scroll: false });
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: 'Projeto para "Reset "urgente" do servidor"' }),
      ).toHaveFocus(),
    );
  });

  // By id: a twin title cannot steal the focus, and agents are named.
  it("opens the drawer on the asked twin and names its agent", async () => {
    const inbox = {
      tasks: [
        makeTask({ id: "t1", project_id: null, title: "Mesmo título" }),
        makeTask({
          id: "t2",
          project_id: null,
          title: "Mesmo título",
          assignee_type: "ai",
          assignee_id: "a1",
        }),
      ],
      projects: [makeProject({ id: "p1", name: "Obra" })],
      agents: [{ id: "a1", name: "Hermes Dev" }],
    };
    renderBar("view=list&inbox=1&task=t2", {}, { inbox, inboxCount: 2 });

    const rows = await screen.findAllByTestId("inbox-item");
    const asked = rows.find((row) => row.dataset.taskId === "t2") as HTMLElement;
    await waitFor(() => expect(within(asked).getByRole("combobox")).toHaveFocus());
    expect(asked).toHaveTextContent("Hermes Dev");
  });

  it("opens the drawer when ?inbox=1 arrives on a page already open (⌘K)", () => {
    const inbox = { tasks: [], projects: [] };
    const { rerender } = renderBar("view=list", {}, { inbox, inboxCount: 0 });
    expect(screen.getByTestId("inbox-button")).toHaveAttribute("aria-expanded", "false");

    currentParams = new URLSearchParams("view=list&inbox=1");
    rerender(
      <ShellNav inbox={inbox} inboxCount={0}>
        <TopBar />
      </ShellNav>,
    );
    expect(screen.getByTestId("inbox-button")).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps a task param that belongs to the project panel", () => {
    const inbox = { tasks: [], projects: [] };
    renderBar("view=list&inbox=1&project=p1&task=t1", {}, { inbox, inboxCount: 0 });
    expect(replace).toHaveBeenCalledWith("/?view=list&project=p1&task=t1", { scroll: false });
  });

  it("opens the drawer on arrival from ?inbox=1 and drops the param", () => {
    const inbox = { tasks: [], projects: [] };
    renderBar("view=list&inbox=1", {}, { inbox, inboxCount: 0 });

    expect(screen.getByTestId("inbox-button")).toHaveAttribute("aria-expanded", "true");
    expect(replace).toHaveBeenCalledWith("/?view=list", { scroll: false });
  });
});

describe("TopBar — Novo", () => {
  const openNew = async () => {
    await userEvent.setup().click(screen.getByTestId("new-menu"));
    return within(screen.getByRole("group", { name: "Novo" }));
  };

  it("offers a project, a board and a region on the desktop canvas", async () => {
    renderBar();

    const menu = await openNew();
    expect(menu.getByTestId("new-project-button")).toBeInTheDocument();
    expect(menu.getByTestId("new-board-button")).toBeInTheDocument();
    expect(menu.getByTestId("new-region-button")).toBeInTheDocument();
  });

  it("offers a task on every page: Triage opens here, or on the list from elsewhere", async () => {
    const inbox = { tasks: [], projects: [] };
    const first = renderBar("", {}, { inbox, inboxCount: 0 });
    const menu = await openNew();
    await userEvent.setup().click(menu.getByRole("button", { name: "Nova tarefa" }));
    expect(screen.getByTestId("inbox-button")).toHaveAttribute("aria-expanded", "true");
    first.unmount();

    renderBar("", {}, { pathname: "/sala" });
    expect((await openNew()).getByRole("link", { name: "Nova tarefa" })).toHaveAttribute(
      "href",
      "/?view=list&inbox=1",
    );
  });

  it("offers only a project in the list", async () => {
    renderBar("view=list");

    const menu = await openNew();
    expect(menu.getByTestId("new-project-button")).toBeInTheDocument();
    expect(screen.queryByTestId("new-board-button")).toBeNull();
    expect(screen.queryByTestId("new-region-button")).toBeNull();
  });

  it("offers only a project on a phone, even on the canvas", async () => {
    stubPhone();
    renderBar("view=canvas");

    await openNew();
    expect(screen.getByTestId("new-project-button")).toBeInTheDocument();
    expect(screen.queryByTestId("new-board-button")).toBeNull();
  });

  it("offers only a project off the home page", async () => {
    renderBar("", {}, { pathname: "/sentinela" });

    await openNew();
    expect(screen.getByTestId("new-project-button")).toBeInTheDocument();
    expect(screen.queryByTestId("new-board-button")).toBeNull();
  });
});

describe("TopBar — search", () => {
  it("opens the ⌘K palette", async () => {
    renderBar();

    expect(screen.queryByTestId("palette-input")).toBeNull();
    await userEvent.setup().click(screen.getByTestId("search-button"));
    expect(await screen.findByTestId("palette-input")).toBeInTheDocument();
  });

  // The palette's field used to retry its focus once, one frame after opening; from
  // the button the portal attached the field after that frame, focus stayed on the button, and
  // typing "serv" on the list fired the `v` hotkey behind the open palette. Every frame runs at
  // once here, which is the order that lost the race.
  function framesAtOnce(): void {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 0;
    });
  }

  it("click Pesquisar, type: the field holds the text and no hotkey fires", async () => {
    framesAtOnce();
    const user = userEvent.setup();
    renderBar("view=list");

    const button = screen.getByTestId("search-button");
    await user.click(button);
    const input = await screen.findByTestId("palette-input");
    await waitFor(() => expect(input).toHaveFocus());

    await user.keyboard("serv");
    expect(input).toHaveValue("serv");
    expect(replace).not.toHaveBeenCalled();

    // Esc closes it and gives the focus back to the button.
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("palette-input")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("Enter on the focused Pesquisar button opens the palette with its field focused", async () => {
    framesAtOnce();
    const user = userEvent.setup();
    renderBar("view=list");

    const button = screen.getByTestId("search-button");
    button.focus();
    await user.keyboard("{Enter}");
    const input = await screen.findByTestId("palette-input");
    await waitFor(() => expect(input).toHaveFocus());
    await user.keyboard("servidor");
    expect(input).toHaveValue("servidor");

    await user.keyboard("{Escape}");
    expect(button).toHaveFocus();
  });

  it("⌘K still opens it with its field focused and closes it again", async () => {
    framesAtOnce();
    const user = userEvent.setup();
    renderBar("view=list");

    await user.keyboard("{Meta>}k{/Meta}");
    const input = await screen.findByTestId("palette-input");
    await waitFor(() => expect(input).toHaveFocus());
    await user.keyboard("{Meta>}k{/Meta}");
    await waitFor(() => expect(screen.queryByTestId("palette-input")).toBeNull());
  });
});

describe("viewFromParams — phone default", () => {
  const params = (search: string) => new URLSearchParams(search);

  it("keeps the canvas as the desktop default and the list as the phone default", () => {
    expect(viewFromParams(params(""))).toBe("canvas");
    expect(viewFromParams(params(""), true)).toBe("list");
  });

  it("lets an explicit ?view win on both", () => {
    expect(viewFromParams(params("view=canvas"), true)).toBe("canvas");
    expect(viewFromParams(params("view=list"), false)).toBe("list");
  });
});

describe("TopBar — `v` hotkey", () => {
  it("switches to the list from the canvas", async () => {
    const user = userEvent.setup();
    renderBar();

    await user.keyboard("v");

    expect(replace).toHaveBeenCalledWith("/?view=list", { scroll: false });
  });

  it("switches back to the canvas from the list", async () => {
    const user = userEvent.setup();
    renderBar("view=list");

    await user.keyboard("v");

    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });

  it("does nothing off the home page", async () => {
    const user = userEvent.setup();
    renderBar("", {}, { pathname: "/approvals" });

    await user.keyboard("v");

    expect(replace).not.toHaveBeenCalled();
  });

  it("ignores the key while the user is typing in a field", async () => {
    const user = userEvent.setup();
    renderBar();
    render(<input aria-label="campo" />);

    await user.click(screen.getByLabelText("campo"));
    await user.keyboard("v");

    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByLabelText("campo")).toHaveValue("v");
  });

  it("ignores the key when a modifier is held (browser shortcuts win)", async () => {
    const user = userEvent.setup();
    renderBar();

    await user.keyboard("{Meta>}v{/Meta}");

    expect(replace).not.toHaveBeenCalled();
  });

  // While a dialog is open the keys are its own, wherever the focus happens to be
  // (here on the button behind the palette, as when its field had not taken the focus yet).
  it("ignores the key while the palette (or any modal dialog) is open", async () => {
    const user = userEvent.setup();
    renderBar("view=list");

    await user.click(screen.getByTestId("search-button"));
    await screen.findByTestId("palette-input");
    screen.getByTestId("search-button").focus();
    await user.keyboard("v");
    expect(replace).not.toHaveBeenCalled();

    // Closed again, the hotkey is back.
    await user.keyboard("{Escape}");
    await user.keyboard("v");
    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });
});

describe("TopBar — status and slots", () => {
  it("shows a silent teal dot while the channel is live", () => {
    renderBar("", { status: "live" });

    const status = screen.getByTestId("live-status");
    expect(status).toHaveAttribute("data-status", "live");
    expect(status).toHaveTextContent("ligado");
  });

  it("surfaces the reconnecting state in orange copy", () => {
    renderBar("", { status: "reconnecting" });

    expect(screen.getByTestId("live-status")).toHaveTextContent("offline, a reconectar");
  });

  it("shows no dot where there is no live channel", () => {
    renderBar();

    expect(screen.queryByTestId("live-status")).toBeNull();
  });

  it("renders whatever a host puts in the actions slot", () => {
    const extra: ReactNode = <button type="button">Extra</button>;
    renderBar("", { actions: extra });

    expect(screen.getByRole("button", { name: "Extra" })).toBeInTheDocument();
  });
});

describe("TopBar — canvas focus chip", () => {
  it("renders nothing when no focus is active", () => {
    renderBar("");
    expect(screen.queryByTestId("focus-chip")).toBeNull();
  });

  it("names the focused board and clears both focus params on click", async () => {
    renderBar("board=studio&view=list", { focus: { kind: "board", label: "Studio" } });
    const chip = screen.getByTestId("focus-chip");
    expect(chip).toHaveAttribute("data-kind", "board");
    expect(chip).toHaveTextContent("Studio");
    expect(chip).toHaveAccessibleName("Limpar foco: Studio");

    await userEvent.click(chip);

    // `?view=list` survives; only `tag` / `board` go — the same pair `CanvasView` writes.
    expect(replace).toHaveBeenCalledWith("/?view=list", { scroll: false });
  });

  it("clears to the bare root when the focus was the only param", async () => {
    renderBar("tag=urgente", { focus: { kind: "tag", label: "Urgente" } });
    await userEvent.click(screen.getByTestId("focus-chip"));
    expect(replace).toHaveBeenCalledWith("/", { scroll: false });
  });
});

describe("TopBar — comms and Ligar", () => {
  it("puts Atlas, Correio and Agenda on the phone bar and Ligar at every width", () => {
    renderBar("", {}, { pathname: "/correio" });

    expect(screen.getByTestId("quick-atlas")).toHaveAttribute("href", "/atlas");
    expect(screen.getByTestId("quick-atlas")).toHaveClass("sm:hidden");
    expect(screen.getByTestId("quick-calendario")).toHaveAttribute("href", "/calendario");
    const correio = screen.getByTestId("quick-correio");
    expect(correio).toHaveAttribute("aria-current", "page");
    expect(screen.queryByTestId("quick-contactos")).toBeNull();

    const call = screen.getByRole("link", { name: "Ligar ao Atlas" });
    expect(call).toHaveAttribute("href", "/atlas?ligar=1");
    expect(call).not.toHaveClass("sm:hidden");
  });
});

describe("TopBar — unread mail beside Correio", () => {
  it("shows the figure on the phone's Correio icon and in its name", () => {
    renderBar("", {}, { pathname: "/sala", mailUnread: 3 });
    const correio = screen.getByTestId("quick-correio");
    expect(correio).toHaveAccessibleName("Correio, 3 mensagens por ler");
    expect(within(correio).getByTestId("mail-unread-badge")).toHaveTextContent("3");
  });

  it("draws nothing while the figure is unknown or zero", () => {
    renderBar("", {}, { pathname: "/sala", mailUnread: 0 });
    expect(screen.getByTestId("quick-correio")).toHaveAccessibleName("Correio");
    expect(screen.queryByTestId("mail-unread-badge")).toBeNull();
  });

  it("puts the figure on the Mais menu's Correio row", async () => {
    renderBar("", {}, { pathname: "/sala", mailUnread: 120 });
    await userEvent.setup().click(screen.getByTestId("nav-more"));
    const row = within(screen.getByRole("group", { name: "Mais" })).getByTestId("more-correio");
    expect(row).toHaveAccessibleName("Correio, 120 mensagens por ler");
    expect(row).toHaveTextContent("99+");
  });
});
