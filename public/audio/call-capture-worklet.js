/* global AudioWorkletProcessor, registerProcessor, sampleRate */
// Mic capture for "Ligar ao Atlas".
//
// Context rate (usually 48 kHz) -> 16 kHz mono s16le, posted in ~100 ms chunks with their RMS.
// Anti-alias: 4th-order Butterworth low-pass at 7 kHz (two biquads), then linear interpolation.
// Offline check on a 16k->48k->16k round trip: 35 dB SNR (a plain box filter gave 25 dB).
// Served from 'self' (the CSP's script-src), never inlined or from a blob: URL.
function biquad(fc, Q, fs) {
  const w = (2 * Math.PI * fc) / fs;
  const c = Math.cos(w);
  const a = Math.sin(w) / (2 * Q);
  const a0 = 1 + a;
  return {
    b0: (1 - c) / 2 / a0,
    b1: (1 - c) / a0,
    b2: (1 - c) / 2 / a0,
    a1: (-2 * c) / a0,
    a2: (1 - a) / a0,
    x1: 0,
    x2: 0,
    y1: 0,
    y2: 0,
  };
}

function step(f, v) {
  const y = f.b0 * v + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1;
  f.x1 = v;
  f.y2 = f.y1;
  f.y1 = y;
  return y;
}

class Capture extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    const o = (opts && opts.processorOptions) || {};
    this.target = o.targetRate || 16000;
    this.ratio = sampleRate / this.target;
    const fc = Math.min(7000, this.target * 0.44);
    this.filters =
      this.ratio > 1 ? [biquad(fc, 0.5412, sampleRate), biquad(fc, 1.3066, sampleRate)] : [];
    this.chunk = Math.round((this.target * (o.chunkMs || 100)) / 1000);
    this.out = new Int16Array(this.chunk);
    this.n = 0;
    this.sumSq = 0;
    this.pos = 0; // next output position, in input samples since start
    this.i = 0; // input samples seen
    this.prev = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let k = 0; k < ch.length; k++, this.i++) {
      let v = ch[k];
      for (const f of this.filters) v = step(f, v);
      while (this.pos <= this.i) {
        const s = Math.max(-1, Math.min(1, this.prev + (v - this.prev) * (this.pos - (this.i - 1))));
        this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        this.sumSq += s * s;
        this.pos += this.ratio;
        if (this.n === this.chunk) {
          const rms = Math.sqrt(this.sumSq / this.chunk);
          const buf = this.out.buffer;
          this.port.postMessage({ pcm: buf, rms }, [buf]);
          this.out = new Int16Array(this.chunk);
          this.n = 0;
          this.sumSq = 0;
        }
      }
      this.prev = v;
    }
    // Keep the counters small on long calls.
    if (this.i > 1e9) {
      this.i -= 1e9;
      this.pos -= 1e9;
    }
    return true;
  }
}

registerProcessor("torrelume-call-capture", Capture);
