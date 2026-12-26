/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// Atlas's voice for "Ligar ao Atlas".
//
// 24 kHz s16le chunks from the model -> context rate, linear interpolation, ring buffer.
// port in:  { pcm: ArrayBuffer(Int16) } | { flush: true }
// port out: { started: true } when a new stretch starts, { drained: true } when it runs dry.
// Served from 'self' (the CSP's script-src), never inlined or from a blob: URL.
class Playback extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    const o = (opts && opts.processorOptions) || {};
    this.step = (o.srcRate || 24000) / sampleRate;
    this.N = (o.srcRate || 24000) * 120; // 2 min of audio
    this.buf = new Float32Array(this.N);
    this.w = 0;
    this.r = 0;
    this.playing = false;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.flush) {
        this.r = this.w;
        if (this.playing) {
          this.playing = false;
          this.port.postMessage({ drained: true, flushed: true });
        }
        return;
      }
      if (d.pcm) {
        const s = new Int16Array(d.pcm);
        for (let i = 0; i < s.length; i++) this.buf[(this.w + i) % this.N] = s[i] / 0x8000;
        this.w += s.length;
      }
    };
  }

  process(_in, outputs) {
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      const k = Math.floor(this.r);
      if (this.w - k >= 2) {
        if (!this.playing) {
          this.playing = true;
          this.port.postMessage({ started: true });
        }
        const f = this.r - k;
        out[i] = this.buf[k % this.N] * (1 - f) + this.buf[(k + 1) % this.N] * f;
        this.r += this.step;
      } else {
        out[i] = 0;
        if (this.playing) {
          this.playing = false;
          this.port.postMessage({ drained: true });
        }
      }
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    return true;
  }
}

registerProcessor("torrelume-call-playback", Playback);
