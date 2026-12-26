import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VIEWPORT_STORAGE_KEY,
  debounce,
  parseViewport,
  readViewport,
  viewportClassForWidth,
  viewportStorageKey,
  writeViewport,
} from "./viewport-storage";

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    map,
  };
};

describe("parseViewport", () => {
  it("accepts a well-formed viewport", () => {
    expect(parseViewport('{"x":-120,"y":40,"zoom":0.8}')).toEqual({ x: -120, y: 40, zoom: 0.8 });
  });

  it("rejects absent, malformed and incomplete values", () => {
    expect(parseViewport(null)).toBeNull();
    expect(parseViewport("")).toBeNull();
    expect(parseViewport("{not json")).toBeNull();
    expect(parseViewport("[1,2,3]")).toBeNull();
    expect(parseViewport('{"x":1,"y":2}')).toBeNull();
    expect(parseViewport('{"x":"1","y":2,"zoom":1}')).toBeNull();
  });

  it("rejects a zoom outside the canvas range", () => {
    expect(parseViewport('{"x":0,"y":0,"zoom":0.01}')).toBeNull();
    expect(parseViewport('{"x":0,"y":0,"zoom":99}')).toBeNull();
  });
});

describe("readViewport / writeViewport", () => {
  it("round-trips through the class key", () => {
    const storage = memoryStorage();
    writeViewport({ x: 5, y: 6, zoom: 1.25 }, storage, 1024);

    expect(storage.map.get("torrelume.viewport.lg")).toBe('{"x":5,"y":6,"zoom":1.25}');
    expect(readViewport(storage, 1024)).toEqual({ x: 5, y: 6, zoom: 1.25 });
  });

  it("never throws when storage is unavailable or blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };

    expect(readViewport(blocked)).toBeNull();
    expect(() => writeViewport({ x: 0, y: 0, zoom: 1 }, blocked)).not.toThrow();
    expect(readViewport(null)).toBeNull();
  });
});

/**
 * The phone used to restore the desktop viewport, so the graph opened at the
 * desktop zoom with unreadable nodes. One key per class, and the legacy key is desktop-only.
 */
describe("size-aware viewport classes", () => {
  it("names the key after the pane class", () => {
    expect(viewportClassForWidth(390)).toBe("sm");
    expect(viewportClassForWidth(639)).toBe("sm");
    expect(viewportClassForWidth(640)).toBe("lg");
    expect(viewportStorageKey(390)).toBe("torrelume.viewport.sm");
    expect(viewportStorageKey(1440)).toBe("torrelume.viewport.lg");
  });

  it("keeps the phone and desktop viewports apart", () => {
    const storage = memoryStorage();
    writeViewport({ x: 10, y: 20, zoom: 1.5 }, storage, 1440);

    // Nothing was ever saved for the phone class: the canvas falls back to `fitView`.
    expect(readViewport(storage, 390)).toBeNull();

    writeViewport({ x: 0, y: 0, zoom: 0.8 }, storage, 390);
    expect(readViewport(storage, 1440)).toEqual({ x: 10, y: 20, zoom: 1.5 });
    expect(readViewport(storage, 390)).toEqual({ x: 0, y: 0, zoom: 0.8 });
  });

  it("inherits the legacy global key on desktop, never on a phone", () => {
    const storage = memoryStorage();
    storage.map.set(VIEWPORT_STORAGE_KEY, '{"x":-5,"y":7,"zoom":0.9}');

    expect(readViewport(storage, 390)).toBeNull();
    expect(readViewport(storage, 1024)).toEqual({ x: -5, y: 7, zoom: 0.9 });
    // The desktop read carries the value into the new key so the migration runs once.
    expect(storage.map.get("torrelume.viewport.lg")).toBe('{"x":-5,"y":7,"zoom":0.9}');
  });
});

describe("debounce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("only runs once, with the last arguments", () => {
    const spy = vi.fn();
    const debounced = debounce(spy, 200);

    debounced(1);
    debounced(2);
    debounced(3);
    expect(spy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(spy).toHaveBeenCalledExactlyOnceWith(3);
  });

  it("cancel drops the pending call and flush runs it now", () => {
    const spy = vi.fn();
    const debounced = debounce(spy, 200);

    debounced("a");
    debounced.cancel();
    vi.advanceTimersByTime(500);
    expect(spy).not.toHaveBeenCalled();

    debounced("b");
    debounced.flush();
    expect(spy).toHaveBeenCalledExactlyOnceWith("b");

    debounced.flush();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
