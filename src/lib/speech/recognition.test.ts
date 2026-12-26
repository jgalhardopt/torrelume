import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createRecognizer,
  dictationLanguage,
  isDictationSupported,
  STOP_GRACE_MS,
} from "./recognition";

/**
 * The dictation wrapper, driven by a fake `SpeechRecognition` implanted on
 * `globalThis`. jsdom has no Web Speech API, which is exactly the "unsupported browser" case the
 * button has to survive, so the absence is also under test.
 */

type Handler<T> = ((event: T) => void) | null;

interface FakeResult {
  isFinal: boolean;
  0: { transcript: string };
  length: number;
}

class FakeRecognition {
  static instances: FakeRecognition[] = [];

  lang = "";
  continuous = false;
  interimResults = false;
  starts = 0;
  stops = 0;
  onresult: Handler<{ results: { length: number; [i: number]: FakeResult | undefined } }> = null;
  onerror: Handler<{ error?: string }> = null;
  onend: (() => void) | null = null;
  aborts = 0;
  /** Set to make `start()` throw, the way Chrome does when a session is already running. */
  failOnStart = false;
  /** Set to make `stop()` say nothing, the way iOS Safari has been seen to (no `onend`). */
  silentStop = false;
  /** Set to make `stop()` throw, as an engine that is already idle may. */
  failOnStop = false;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start(): void {
    if (this.failOnStart) throw new Error("already started");
    this.starts += 1;
  }

  stop(): void {
    this.stops += 1;
    if (this.failOnStop) throw new Error("not started");
    if (!this.silentStop) this.onend?.();
  }

  abort(): void {
    this.aborts += 1;
  }

  /** Test helper: deliver the cumulative result list the real API delivers. */
  emit(parts: readonly { text: string; final: boolean }[]): void {
    const results = parts.map((part) => ({
      isFinal: part.final,
      0: { transcript: part.text },
      length: 1,
    }));
    this.onresult?.({ results: { ...results, length: results.length } });
  }
}

const scope = globalThis as unknown as { SpeechRecognition?: unknown };

beforeEach(() => {
  FakeRecognition.instances = [];
  scope.SpeechRecognition = FakeRecognition;
});

afterEach(() => {
  delete scope.SpeechRecognition;
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("createRecognizer", () => {
  it("reports support and applies the requested language and interim flag", () => {
    expect(isDictationSupported()).toBe(true);

    createRecognizer({ lang: "pt-PT", interim: true });

    const engine = FakeRecognition.instances[0]!;
    expect(engine.lang).toBe("pt-PT");
    expect(engine.interimResults).toBe(true);
    expect(engine.continuous).toBe(true);
  });

  it("returns null when the browser has no Web Speech API", () => {
    delete scope.SpeechRecognition;

    expect(isDictationSupported()).toBe(false);
    expect(createRecognizer()).toBeNull();
  });

  it("folds the cumulative result list into settled and unsettled text", () => {
    const onChunk = vi.fn();
    createRecognizer()?.start({ onChunk });

    const engine = FakeRecognition.instances[0]!;
    engine.emit([
      { text: "reunião com o cliente ", final: true },
      { text: "amanh", final: false },
    ]);

    expect(onChunk).toHaveBeenCalledWith({
      final: "reunião com o cliente ",
      interim: "amanh",
    });
  });

  it("restarts after a pause but ends for good once stopped", () => {
    const onEnd = vi.fn();
    const recognizer = createRecognizer();
    recognizer?.start({ onEnd });

    const engine = FakeRecognition.instances[0]!;
    expect(engine.starts).toBe(1);

    // A pause: the engine ends itself and the session survives.
    engine.onend?.();
    expect(engine.starts).toBe(2);
    expect(onEnd).not.toHaveBeenCalled();

    recognizer?.stop();
    expect(engine.stops).toBe(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("carries settled text across a pause restart (a breath must not wipe the textarea)", () => {
    const onChunk = vi.fn();
    createRecognizer()?.start({ onChunk });

    const engine = FakeRecognition.instances[0]!;
    engine.emit([{ text: "reunião com o cliente ", final: true }]);
    expect(onChunk).toHaveBeenLastCalledWith({ final: "reunião com o cliente ", interim: "" });

    // A pause ends the engine; the restart's result list starts empty.
    engine.onend?.();
    engine.emit([{ text: "amanhã às dez", final: true }]);

    expect(onChunk).toHaveBeenLastCalledWith({
      final: "reunião com o cliente amanhã às dez",
      interim: "",
    });
  });

  it("reports a denied microphone in pt-PT and swallows 'aborted'", () => {
    const onError = vi.fn();
    createRecognizer()?.start({ onError });

    const engine = FakeRecognition.instances[0]!;
    engine.onerror?.({ error: "aborted" });
    expect(onError).not.toHaveBeenCalled();

    engine.onerror?.({ error: "not-allowed" });
    expect(onError).toHaveBeenCalledWith("Acesso ao microfone negado.");
  });

  it("ends the session when the engine refuses to start", () => {
    const onError = vi.fn();
    const onEnd = vi.fn();
    const recognizer = createRecognizer();
    FakeRecognition.instances[0]!.failOnStart = true;

    recognizer?.start({ onError, onEnd });

    expect(onError).toHaveBeenCalledWith("Não foi possível iniciar o ditado.");
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("a stop the engine never confirms still ends the session (iOS Safari), once", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();
    const onEnd = vi.fn();
    const recognizer = createRecognizer();
    recognizer?.start({ onChunk, onEnd });
    const engine = FakeRecognition.instances[0]!;
    engine.silentStop = true;

    recognizer?.stop();
    recognizer?.stop(); // a second tap while it settles changes nothing
    expect(engine.stops).toBe(1);
    expect(onEnd).not.toHaveBeenCalled();

    vi.advanceTimersByTime(STOP_GRACE_MS);
    expect(engine.aborts).toBe(1);
    expect(onEnd).toHaveBeenCalledTimes(1);

    // Whatever the aborted engine says afterwards must not reach the field or end anything again.
    onChunk.mockClear();
    engine.emit([{ text: "tarde demais", final: true }]);
    engine.onend?.();
    expect(onChunk).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("starts a fresh engine after a forced stop, so the next dictation works", () => {
    vi.useFakeTimers();
    const recognizer = createRecognizer();
    recognizer?.start({});
    const first = FakeRecognition.instances[0]!;
    first.silentStop = true;
    recognizer?.stop();
    vi.advanceTimersByTime(STOP_GRACE_MS);

    const onChunk = vi.fn();
    const onEnd = vi.fn();
    recognizer?.start({ onChunk, onEnd });
    expect(FakeRecognition.instances).toHaveLength(2);
    const second = FakeRecognition.instances[1]!;
    expect(second.starts).toBe(1);
    expect(second.lang).toBe("pt-PT");
    second.emit([{ text: "de novo", final: true }]);
    expect(onChunk).toHaveBeenLastCalledWith({ final: "de novo", interim: "" });
    recognizer?.stop();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("a confirmed stop keeps the engine and never aborts it", () => {
    vi.useFakeTimers();
    const recognizer = createRecognizer();
    recognizer?.start({});
    recognizer?.stop();
    vi.advanceTimersByTime(STOP_GRACE_MS * 2);
    recognizer?.start({});
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(FakeRecognition.instances[0]!.aborts).toBe(0);
    expect(FakeRecognition.instances[0]!.starts).toBe(2);
  });

  it("stops even when the engine is already idle and stop() throws", () => {
    vi.useFakeTimers();
    const onEnd = vi.fn();
    const recognizer = createRecognizer();
    recognizer?.start({ onEnd });
    FakeRecognition.instances[0]!.failOnStop = true;

    expect(() => recognizer?.stop()).not.toThrow();
    vi.advanceTimersByTime(STOP_GRACE_MS);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("does not restart into a denied microphone", () => {
    const onEnd = vi.fn();
    createRecognizer()?.start({ onEnd });
    const engine = FakeRecognition.instances[0]!;

    engine.onerror?.({ error: "not-allowed" });
    engine.onend?.();

    expect(engine.starts).toBe(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});

describe("dictationLanguage", () => {
  const as = (lang: string, browser: string) => {
    document.documentElement.setAttribute("lang", lang);
    vi.stubGlobal("navigator", { language: browser });
    return dictationLanguage();
  };
  afterEach(() => {
    document.documentElement.setAttribute("lang", "pt-PT");
    vi.unstubAllGlobals();
  });

  it("is the app's language, or the browser's where the app is in English", () => {
    expect(as("pt-PT", "en-US")).toBe("pt-PT");
    expect(as("en", "en-GB")).toBe("en-GB");
    expect(as("en", "de-DE")).toBe("de-DE");
    expect(as("en", "")).toBe("en-US");
  });
});
