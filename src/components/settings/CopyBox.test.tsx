/** The sentence fits what is shown: a key is never shown again, a link opens without login. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CopyBox } from "./CopyBox";

describe("CopyBox", () => {
  it("a key: 'Copiar', the key sentence and the English hand-off line at full contrast", () => {
    render(<CopyBox value="gsk_abc" />);
    expect(screen.getByRole("button", { name: "Copiar" })).toBeInTheDocument();
    expect(screen.getByText(/Esta chave não voltará a ser mostrada/)).toBeInTheDocument();
    const english = screen.getByText(/This key will not be shown again/);
    expect(english.className).not.toMatch(/opacity/);
  });

  it("a link: no key sentence, its own", () => {
    render(<CopyBox value="https://x.test/share/t" kind="link" />);
    expect(screen.queryByText(/chave/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/This key/)).not.toBeInTheDocument();
    expect(screen.getByText(/Quem tiver este link/)).toBeInTheDocument();
  });

  it("no English note when asked", () => {
    render(<CopyBox value="gsk_abc" englishNote={false} />);
    expect(screen.queryByText(/This key/)).not.toBeInTheDocument();
  });
});
