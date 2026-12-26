/**
 * The call's audio (ADR-0029), proven on an iPhone:
 * AudioWorklet capture (mic → 16 kHz s16le, 100 ms chunks) and playback (24 kHz ring buffer,
 * flushed on `interrupted`). The worklet modules are files in `public/audio/`, served from
 * `'self'` under the app's CSP.
 *
 * iOS: the `AudioContext` must be created and resumed **inside the tap**, before any `await`.
 * `createAudioEngine` therefore does that synchronously and leaves the slow parts (worklets, mic)
 * to `start()`.
 */

export const CAPTURE_WORKLET_URL = "/audio/call-capture-worklet.js";
export const PLAYBACK_WORKLET_URL = "/audio/call-playback-worklet.js";

export interface MicChunk {
  /** 16 kHz mono s16le. */
  readonly pcm: ArrayBuffer;
  readonly rms: number;
}

export interface AudioEvents {
  onChunk(chunk: MicChunk): void;
  /** Atlas's voice started or ran dry (the ring's orange). */
  onPlayback(playing: boolean): void;
  /** The system ended or muted the mic track (iOS screen lock, another app). */
  onMicLost(): void;
}

export interface AudioEngine {
  /** Loads the worklets and opens the mic. Rejects with the browser's error (mic refused…). */
  start(events: AudioEvents): Promise<void>;
  play(pcm: ArrayBuffer): void;
  flush(): void;
  /** Resumes a context the system suspended (back from the background). */
  resume(): void;
  stop(): void;
}

/** A refusal the view explains in words. */
export class AudioStartError extends Error {
  constructor(
    readonly kind: "mic_denied" | "mic_missing" | "mic_busy" | "unsupported",
    cause?: unknown,
  ) {
    super(kind, { cause });
    this.name = "AudioStartError";
  }
}

function classify(error: unknown): AudioStartError {
  if (error instanceof AudioStartError) return error;
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return new AudioStartError("mic_denied", error);
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return new AudioStartError("mic_missing", error);
  if (name === "NotReadableError" || name === "AbortError")
    return new AudioStartError("mic_busy", error);
  return new AudioStartError("unsupported", error);
}

type WindowWithAudio = Window & { webkitAudioContext?: typeof AudioContext };

/** Synchronous on purpose: call it first thing in the tap handler. */
export function createAudioEngine(): AudioEngine {
  const Ctor =
    typeof window === "undefined"
      ? undefined
      : (window.AudioContext ?? (window as WindowWithAudio).webkitAudioContext);
  if (Ctor === undefined || typeof navigator === "undefined" || !navigator.mediaDevices) {
    return failingEngine(new AudioStartError("unsupported"));
  }

  // iOS 17+: ask for the play-and-record session so the mic and the speaker share it.
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session !== undefined) {
    try {
      session.type = "play-and-record";
    } catch {
      // Older WebKit: ignore.
    }
  }

  const ctx = new Ctor({ latencyHint: "interactive" });
  // Inside the tap: do not await before this line runs.
  void ctx.resume().catch(() => undefined);

  let mic: MediaStream | null = null;
  let capture: AudioWorkletNode | null = null;
  let playback: AudioWorkletNode | null = null;
  let stopped = false;

  return {
    async start(events) {
      try {
        await ctx.audioWorklet.addModule(CAPTURE_WORKLET_URL);
        await ctx.audioWorklet.addModule(PLAYBACK_WORKLET_URL);
        mic = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
      } catch (error) {
        throw classify(error);
      }
      if (stopped) {
        mic.getTracks().forEach((track) => track.stop());
        return;
      }
      const track = mic.getAudioTracks()[0];
      if (track !== undefined) {
        // The system took the mic: iOS ends or mutes the track on screen lock or an app switch.
        // The call's own mute sends silence and never mutes the track, so `mute` here is the
        // system's. A desktop tab switch fires neither.
        track.addEventListener("ended", () => events.onMicLost());
        track.addEventListener("mute", () => events.onMicLost());
      }
      const source = ctx.createMediaStreamSource(mic);
      capture = new AudioWorkletNode(ctx, "torrelume-call-capture", {
        processorOptions: { targetRate: 16000, chunkMs: 100 },
      });
      // The capture node must reach the destination to be pulled; a muted gain keeps it silent.
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(capture);
      capture.connect(sink);
      sink.connect(ctx.destination);
      capture.port.onmessage = (event: MessageEvent<MicChunk>) => events.onChunk(event.data);

      playback = new AudioWorkletNode(ctx, "torrelume-call-playback", {
        outputChannelCount: [2],
        processorOptions: { srcRate: 24000 },
      });
      playback.connect(ctx.destination);
      playback.port.onmessage = (event: MessageEvent<{ started?: boolean; drained?: boolean }>) => {
        if (event.data.started) events.onPlayback(true);
        if (event.data.drained) events.onPlayback(false);
      };
      if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
    },
    play(pcm) {
      playback?.port.postMessage({ pcm }, [pcm]);
    },
    flush() {
      playback?.port.postMessage({ flush: true });
    },
    resume() {
      if (ctx.state !== "running" && ctx.state !== "closed")
        void ctx.resume().catch(() => undefined);
    },
    stop() {
      stopped = true;
      try {
        mic?.getTracks().forEach((track) => track.stop());
      } catch {
        // Already stopped.
      }
      try {
        capture?.disconnect();
        playback?.disconnect();
      } catch {
        // Already disconnected.
      }
      if (ctx.state !== "closed") void ctx.close().catch(() => undefined);
    },
  };
}

function failingEngine(error: AudioStartError): AudioEngine {
  return {
    start: () => Promise.reject(error),
    play: () => undefined,
    flush: () => undefined,
    resume: () => undefined,
    stop: () => undefined,
  };
}

/* ---------------------------------------------------------------------------------------------
 * PCM ↔ base64 (the Live API's `inlineData` / `realtimeInput.audio`)
 * ------------------------------------------------------------------------------------------- */

export function base64FromBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

export function bufferFromBase64(b64: string): ArrayBuffer {
  const text = atob(b64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes.buffer;
}
