import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

/**
 * The tap that stops a dictation is acknowledged at once, even while the browser has not yet
 * confirmed the stop (the recognizer itself guarantees the end within STOP_GRACE_MS).
 */

const recognizer = vi.hoisted(() => ({
  handlers: null as { onEnd?: () => void } | null,
  stops: 0,
}));

vi.mock("@/lib/speech/recognition", () => ({
  createRecognizer: () => ({
    start: (handlers: { onEnd?: () => void }) => {
      recognizer.handlers = handlers;
    },
    // Like iOS Safari: the stop is asked for and nothing is said back yet.
    stop: () => {
      recognizer.stops += 1;
    },
  }),
}));

const { DictationButton } = await import("./DictationButton");

describe("DictationButton", () => {
  it("a second tap stops: the button stops pulsing at once and settles when the session ends", async () => {
    const onEnd = vi.fn();
    const user = userEvent.setup();
    render(<DictationButton onChunk={() => undefined} onEnd={onEnd} />);

    const button = await screen.findByTestId("dictation-button");
    await user.click(button);
    expect(button).toHaveAttribute("data-recording", "true");
    expect(button).toHaveTextContent("A ouvir…");

    await user.click(button);
    expect(recognizer.stops).toBe(1);
    expect(button).toHaveAttribute("data-stopping", "true");
    expect(button).toHaveTextContent("A terminar…");
    expect(button).toBeDisabled();
    expect(button.className).not.toContain("animate-pulse");

    act(() => recognizer.handlers?.onEnd?.());
    expect(button).toHaveAttribute("data-recording", "false");
    expect(button).toHaveAttribute("data-stopping", "false");
    expect(button).toHaveTextContent("Ditar");
    expect(button).toBeEnabled();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});
