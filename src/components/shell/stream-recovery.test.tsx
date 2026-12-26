import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isTransientStreamError, STREAM_RETRY_KEY, useStreamRecovery } from "./stream-recovery";

const reload = vi.fn();

function Harness({ error }: { readonly error: Error }) {
  const retrying = useStreamRecovery(error);
  return <span data-testid="state">{retrying ? "retrying" : "idle"}</span>;
}

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  reload.mockClear();
  vi.stubGlobal("location", { ...window.location, reload });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("isTransientStreamError", () => {
  it("recognises the RSC stream abort (#412) in dev and production form", () => {
    expect(isTransientStreamError(new Error("Connection closed."))).toBe(true);
    expect(isTransientStreamError({ message: "Connection closed." })).toBe(true);
    expect(
      isTransientStreamError(
        new Error(
          "Minified React error #412; visit https://react.dev/errors/412 for the full message or use the non-minified dev environment for full errors and additional helpful warnings.",
        ),
      ),
    ).toBe(true);
  });

  it("leaves everything else alone", () => {
    expect(isTransientStreamError(new Error("boom"))).toBe(false);
    expect(
      isTransientStreamError(
        new Error("Minified React error #423; visit https://react.dev/errors/423"),
      ),
    ).toBe(false);
    expect(isTransientStreamError(null)).toBe(false);
    expect(isTransientStreamError("Connection closed.")).toBe(false);
  });
});

describe("useStreamRecovery", () => {
  it("reloads once after a beat for a transient stream failure", () => {
    render(<Harness error={new Error("Connection closed.")} />);

    expect(screen.getByTestId("state")).toHaveTextContent("retrying");
    expect(sessionStorage.getItem(STREAM_RETRY_KEY)).toBe("1");
    expect(reload).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload twice per tab session", () => {
    sessionStorage.setItem(STREAM_RETRY_KEY, "1");
    render(<Harness error={new Error("Connection closed.")} />);

    expect(screen.getByTestId("state")).toHaveTextContent("idle");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not touch the session for a real error", () => {
    render(<Harness error={new Error("Algo falhou.")} />);

    expect(screen.getByTestId("state")).toHaveTextContent("idle");
    expect(sessionStorage.getItem(STREAM_RETRY_KEY)).toBeNull();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(reload).not.toHaveBeenCalled();
  });
});
