import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { CONTENT_ID } from "./content-id";
import { SkipLink } from "./SkipLink";

describe("SkipLink", () => {
  it("is the first stop and puts the focus on the page's main, without a fragment jump", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SkipLink />
        <nav>
          <a href="/sala">Sala</a>
        </nav>
        <main id={CONTENT_ID} tabIndex={-1}>
          conteúdo
        </main>
      </>,
    );

    await user.tab();
    const link = screen.getByRole("link", { name: "Saltar para o conteúdo" });
    expect(link).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("main")).toHaveFocus();
    expect(window.location.hash).toBe("");
  });
});
