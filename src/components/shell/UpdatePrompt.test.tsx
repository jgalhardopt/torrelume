import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SNOOZE_MS, UpdatePrompt, VERSION_POLL_MS } from "./UpdatePrompt";

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

const flush = () => act(async () => {});

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
});
afterEach(() => vi.useRealTimers());

describe("UpdatePrompt", () => {
  it("stays quiet when the ids are equal", async () => {
    const fetchBuild = vi.fn().mockResolvedValue("a1");
    render(<UpdatePrompt clientBuild="a1" fetchBuild={fetchBuild} />);
    await act(() => vi.advanceTimersByTimeAsync(VERSION_POLL_MS * 3));
    expect(fetchBuild).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId("update-prompt")).toBeNull();
  });

  it("is off when the bundle has no build id", async () => {
    const fetchBuild = vi.fn().mockResolvedValue("b2");
    render(<UpdatePrompt clientBuild="" fetchBuild={fetchBuild} />);
    await act(() => vi.advanceTimersByTimeAsync(VERSION_POLL_MS * 2));
    expect(fetchBuild).not.toHaveBeenCalled();
    expect(screen.queryByTestId("update-prompt")).toBeNull();
  });

  it("stays quiet when the server id is unknown or the request fails", async () => {
    const fetchBuild = vi
      .fn()
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce(new Error("offline"));
    render(<UpdatePrompt clientBuild="a1" fetchBuild={fetchBuild} />);
    await act(() => vi.advanceTimersByTimeAsync(VERSION_POLL_MS * 2));
    expect(screen.queryByTestId("update-prompt")).toBeNull();
  });

  it("prompts when the ids differ and reloads only on Atualizar", async () => {
    const onReload = vi.fn();
    render(<UpdatePrompt clientBuild="a1" fetchBuild={async () => "b2"} onReload={onReload} />);
    await act(() => vi.advanceTimersByTimeAsync(VERSION_POLL_MS));
    expect(screen.getByText("Há uma versão nova do Torrelume.")).toBeInTheDocument();
    expect(onReload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it("Mais tarde hides it for 30 minutes", async () => {
    render(<UpdatePrompt clientBuild="a1" fetchBuild={async () => "b2"} />);
    await act(() => vi.advanceTimersByTimeAsync(VERSION_POLL_MS));
    fireEvent.click(screen.getByRole("button", { name: "Mais tarde" }));
    expect(screen.queryByTestId("update-prompt")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(SNOOZE_MS - 1_000));
    expect(screen.queryByTestId("update-prompt")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByTestId("update-prompt")).toBeInTheDocument();
  });

  it("does not poll while hidden and checks again when visible", async () => {
    const fetchBuild = vi.fn().mockResolvedValue("a1");
    render(<UpdatePrompt clientBuild="a1" fetchBuild={fetchBuild} />);
    setVisibility("hidden");
    await act(() => vi.advanceTimersByTimeAsync(VERSION_POLL_MS * 5));
    expect(fetchBuild).not.toHaveBeenCalled();
    fetchBuild.mockResolvedValue("b2");
    setVisibility("visible");
    await flush();
    expect(fetchBuild).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("update-prompt")).toBeInTheDocument();
  });

  it("checks on focus and online", async () => {
    const fetchBuild = vi.fn().mockResolvedValue("a1");
    render(<UpdatePrompt clientBuild="a1" fetchBuild={fetchBuild} />);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await flush();
    expect(fetchBuild).toHaveBeenCalledTimes(2);
  });

  it("shows the prompt on a chunk load failure, even while snoozed", async () => {
    render(<UpdatePrompt clientBuild="a1" fetchBuild={async () => "a1"} />);
    expect(screen.queryByTestId("update-prompt")).toBeNull();
    const error = Object.assign(new Error("Loading chunk 9 failed."), { name: "ChunkLoadError" });
    act(() => {
      window.dispatchEvent(new ErrorEvent("error", { error }));
    });
    expect(screen.getByTestId("update-prompt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mais tarde" }));
    act(() => {
      window.dispatchEvent(new ErrorEvent("error", { error }));
    });
    expect(screen.getByTestId("update-prompt")).toBeInTheDocument();
  });

  it("ignores unrelated errors", () => {
    render(<UpdatePrompt clientBuild="a1" fetchBuild={async () => "a1"} />);
    act(() => {
      window.dispatchEvent(new ErrorEvent("error", { error: new Error("boom") }));
    });
    expect(screen.queryByTestId("update-prompt")).toBeNull();
  });
});
