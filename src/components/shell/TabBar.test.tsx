import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
let currentParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => currentParams,
}));

vi.mock("@/lib/url/replace-url", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/url/replace-url")>()),
  replaceUrl: (url: string) => replace(url, { scroll: false }),
}));

const { TabBar } = await import("./TabBar");
const { ShellNav } = await import("./ShellNav");

type NavProps = Omit<Parameters<typeof ShellNav>[0], "children">;

/** The tab bar is a phone control: render it the way a phone sees it. */
function renderTabs(search = "", nav: NavProps = {}) {
  currentParams = new URLSearchParams(search);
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
  return render(
    <ShellNav {...nav}>
      <TabBar />
    </ShellNav>,
  );
}

const tabs = () => within(screen.getByTestId("tab-bar"));

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TabBar", () => {
  it("has the four tabs (no Lista tab), and Mais marked on the phone's home page", () => {
    renderTabs();

    expect(tabs().getAllByRole("link").length + tabs().getAllByRole("button").length).toBe(4);
    expect(tabs().getByRole("link", { name: "Sala" })).toHaveAttribute("href", "/sala");
    expect(tabs().queryByRole("link", { name: "Lista" })).toBeNull();
    expect(tabs().getByRole("link", { name: "Aprovações" })).toHaveAttribute("href", "/approvals");
    expect(tabs().getByTestId("tab-inbox")).toBeInTheDocument();
    // The home page on a phone is the list, which now lives behind Mais.
    expect(tabs().getByTestId("tab-more")).toHaveAttribute("data-current", "true");
  });

  it("marks Sala when the phone is on it, and Mais is not marked", () => {
    renderTabs("", { pathname: "/sala" });

    expect(tabs().getByRole("link", { name: "Sala" })).toHaveAttribute("aria-current", "page");
    expect(tabs().getByTestId("tab-more")).not.toHaveAttribute("data-current");
  });

  it("puts Lista and Canvas behind Mais; Lista switches the view in place on the home page", async () => {
    const user = userEvent.setup();
    renderTabs("view=canvas&project=p1");

    const more = tabs().getByTestId("tab-more");
    expect(more).toHaveAttribute("data-current", "true");

    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const menu = within(screen.getByRole("group", { name: "Mais" }));
    expect(menu.getByRole("link", { name: "Canvas" })).toHaveAttribute("aria-current", "page");
    expect(menu.getByRole("link", { name: "Sentinela" })).toHaveAttribute("href", "/sentinela");

    await user.click(menu.getByRole("link", { name: "Lista" }));
    expect(replace).toHaveBeenCalledWith("/?view=list&project=p1", { scroll: false });
  });

  it("marks the page it is on off the home page", () => {
    renderTabs("", { pathname: "/approvals", approvalsCount: 2 });

    const approvals = tabs().getByTestId("tab-approvals");
    expect(approvals).toHaveAttribute("aria-current", "page");
    expect(approvals).toHaveAccessibleName("Aprovações, 2 pedidos por decidir");
    expect(approvals).toHaveTextContent("2");
  });

  it("links the inbox to the home page where the drawer has no data", () => {
    renderTabs("", { pathname: "/manual", inboxCount: 1 });

    const inbox = tabs().getByTestId("tab-inbox");
    expect(inbox).toHaveAttribute("href", "/?view=list&inbox=1");
    expect(inbox).toHaveAccessibleName("Triagem, 1 tarefa por arquivar");
  });

  it("renders nothing outside a ShellNav", () => {
    currentParams = new URLSearchParams();
    render(<TabBar />);

    expect(screen.queryByTestId("tab-bar")).toBeNull();
  });
});
