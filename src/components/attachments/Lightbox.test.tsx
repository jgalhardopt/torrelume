import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Lightbox, type LightboxImage } from "./Lightbox";

const IMAGES: readonly LightboxImage[] = [
  { id: "a", url: "https://signed.test/a", label: "a.png" },
  { id: "b", url: "https://signed.test/b", label: "b.png" },
  { id: "c", url: "https://signed.test/c", label: "c.png" },
];

/** `Lightbox` is a controlled component — the caller owns `index`, like `AttachmentsPanel` does. */
function Controlled({ start, onClose }: { readonly start: number; readonly onClose: () => void }) {
  const [index, setIndex] = useState(start);
  return <Lightbox images={IMAGES} index={index} onClose={onClose} onIndexChange={setIndex} />;
}

function SingleImage() {
  const [index, setIndex] = useState(0);
  return (
    <Lightbox images={[IMAGES[0]!]} index={index} onClose={() => {}} onIndexChange={setIndex} />
  );
}

describe("Lightbox", () => {
  it("opens at the given index", async () => {
    render(<Controlled start={1} onClose={() => {}} />);

    const image = await screen.findByTestId("lightbox-image");
    expect(image).toHaveAttribute("src", "https://signed.test/b");
    expect(image).toHaveAttribute("alt", "b.png");
    expect(screen.getByTestId("lightbox-caption")).toHaveTextContent("b.png");
    expect(screen.getByTestId("lightbox-index")).toHaveTextContent("2 / 3");
  });

  it("advances with next and wraps past the last image", async () => {
    const user = userEvent.setup();
    render(<Controlled start={2} onClose={() => {}} />);

    await screen.findByTestId("lightbox-image");
    await user.click(screen.getByTestId("lightbox-next"));

    await waitFor(() =>
      expect(screen.getByTestId("lightbox-image")).toHaveAttribute("src", "https://signed.test/a"),
    );
    expect(screen.getByTestId("lightbox-index")).toHaveTextContent("1 / 3");
  });

  it("goes back with previous and wraps before the first image", async () => {
    const user = userEvent.setup();
    render(<Controlled start={0} onClose={() => {}} />);

    await screen.findByTestId("lightbox-image");
    await user.click(screen.getByTestId("lightbox-prev"));

    await waitFor(() =>
      expect(screen.getByTestId("lightbox-image")).toHaveAttribute("src", "https://signed.test/c"),
    );
    expect(screen.getByTestId("lightbox-index")).toHaveTextContent("3 / 3");
  });

  it("navigates with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<Controlled start={0} onClose={() => {}} />);

    await screen.findByTestId("lightbox-image");
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(screen.getByTestId("lightbox-image")).toHaveAttribute("src", "https://signed.test/b"),
    );

    await user.keyboard("{ArrowLeft}");
    await waitFor(() =>
      expect(screen.getByTestId("lightbox-image")).toHaveAttribute("src", "https://signed.test/a"),
    );
  });

  it("closes on Esc", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Controlled start={0} onClose={onClose} />);

    await screen.findByTestId("lightbox-image");
    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalled();
  });

  it("closes on a backdrop click, not on an image click", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Controlled start={0} onClose={onClose} />);

    await user.click(await screen.findByTestId("lightbox-image"));
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("lightbox-backdrop"));
    expect(onClose).toHaveBeenCalled();
  });

  it("renders no arrows or counter for a single image", async () => {
    render(<SingleImage />);

    await screen.findByTestId("lightbox-image");
    expect(screen.queryByTestId("lightbox-prev")).not.toBeInTheDocument();
    expect(screen.queryByTestId("lightbox-next")).not.toBeInTheDocument();
    expect(screen.queryByTestId("lightbox-index")).not.toBeInTheDocument();
  });
});
