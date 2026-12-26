import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { FIXTURE_OVERVIEW } from "./fixtures";
import { SpendPanel } from "./SpendPanel";

describe("SpendPanel", () => {
  it("breaks the month down by provider (against its cap), agent (against its budgets) and project", async () => {
    const user = userEvent.setup();
    render(
      <SpendPanel
        overview={FIXTURE_OVERVIEW}
        agentBudgets={new Map([["aaaaaaaa-0000-4000-8000-000000000001", 50]])}
      />,
    );

    const rows = () => screen.getByTestId("spend-rows");
    expect(rows()).toHaveTextContent("deepseek");
    expect(rows()).toHaveTextContent("/ 40,00 €");
    expect(screen.getByRole("meter", { name: /gemini: 12,70\s€ de 20,00\s€/ })).toBeInTheDocument();

    await user.click(screen.getByTestId("spend-by-agent"));
    expect(rows()).toHaveTextContent("builder-1");
    expect(rows()).toHaveTextContent("/ 50,00 €");

    await user.click(screen.getByTestId("spend-by-project"));
    expect(
      screen.getByRole("meter", { name: /torrelume: \d+ % do gasto do mês/ }),
    ).toBeInTheDocument();
  });

  it("names the windows as the gateway's UTC day and month", () => {
    render(<SpendPanel overview={FIXTURE_OVERVIEW} agentBudgets={new Map()} />);
    expect(screen.getByTestId("spend-today-label")).toHaveTextContent("Hoje (UTC)");
    expect(screen.getByTestId("spend-month-label")).toHaveTextContent("Este mês (UTC)");
    expect(screen.getByTestId("spend-rows")).toHaveTextContent(/hoje .*, mês /);
    expect(screen.getByRole("meter", { name: /^Gasto do mês \(UTC\):/ })).toBeInTheDocument();
  });

  it("puts gateway spend on its mandate's project, or says which mandate", async () => {
    const user = userEvent.setup();
    const base = { todayEur: 0, mandateSlug: null, mandateProjects: null };
    render(
      <SpendPanel
        overview={{
          ...FIXTURE_OVERVIEW,
          spend: {
            ...FIXTURE_OVERVIEW.spend,
            byProject: [
              {
                ...base,
                projectId: "p1",
                name: "torrelume",
                mandateId: null,
                label: "torrelume",
                monthEur: 3,
              },
              {
                ...base,
                projectId: null,
                name: null,
                mandateId: "m-multi",
                mandateSlug: "builder-1",
                mandateProjects: 2,
                label: "vários projetos (mandato builder-1)",
                monthEur: 2,
              },
              {
                ...base,
                projectId: null,
                name: null,
                mandateId: null,
                label: "sem projeto",
                monthEur: 0.0023,
              },
            ],
          },
        }}
        agentBudgets={new Map()}
      />,
    );
    await user.click(screen.getByTestId("spend-by-project"));
    const rows = screen.getByTestId("spend-rows");
    expect(rows).toHaveTextContent("vários projetos (mandato builder-1)");
    expect(rows).toHaveTextContent("torrelume");
    expect(rows).toHaveTextContent(/sem projeto.*<\s0,01\s€/);
  });

  it("shows sub-cent spend instead of rounding it to zero", () => {
    render(
      <SpendPanel
        overview={{ ...FIXTURE_OVERVIEW, spend: { ...FIXTURE_OVERVIEW.spend, todayEur: 0.0042 } }}
        agentBudgets={new Map()}
      />,
    );
    expect(screen.getByTestId("spend-today")).toHaveTextContent("< 0,01 €");
  });
});
