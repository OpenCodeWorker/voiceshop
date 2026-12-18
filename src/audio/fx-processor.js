/**
 * VoiceShop FX processor — loaded into an AudioWorklet from a Blob URL so the
 * exact same DSP runs in live monitoring, real-time preview and offline export.
 *
 * Signal path per channel:
 *   denoise (envelope expander) -> pitch (dual-tap delay line)
 *   -> formant (moving peaking bank) -> 3-band EQ -> robot (ring mod)
 *   -> radio (band-limit + saturation)
 *
 * Parameters arrive over the MessagePort (`{ t: 'params', ... }`) rather than
 * AudioParams: fourteen lanes would mean fourteen k-rate params and the offline
 * render only ever needs them set before `startRendering()`.
 */

class Biquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  setCoeffs(b0, b1, b2, a0, a1, a2) {
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  peaking(sr, f, dB, q) {
    f = Math.max(20, Math.min(sr * 0.48, f));
    const A = Math.pow(10, dB / 40);
    const w0 = (2 * Math.PI * f) / sr;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
    this.setCoeffs(1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A);
  }
  lowShelf(sr, f, dB) {
    f = Math.max(20, Math.min(sr * 0.48, f));
    const A = Math.pow(10, dB / 40);
    const w0 = (2 * Math.PI * f) / sr;
    const cos = Math.cos(w0);
    const alpha = (Math.sin(w0) / 2) * Math.sqrt(2);
    const t = 2 * Math.sqrt(A) * alpha;
    this.setCoeffs(
      A * (A + 1 - (A - 1) * cos + t),
      2 * A * (A - 1 - (A + 1) * cos),
      A * (A + 1 - (A - 1) * cos - t),
      A + 1 + (A - 1) * cos + t,
      -2 * (A - 1 + (A + 1) * cos),
      A + 1 + (A - 1) * cos - t,
    );
  }
  highShelf(sr, f, dB) {
    f = Math.max(20, Math.min(sr * 0.48, f));
    const A = Math.pow(10, dB / 40);
    const w0 = (2 * Math.PI * f) / sr;
    const cos = Math.cos(w0);
    const alpha = (Math.sin(w0) / 2) * Math.sqrt(2);
    const t = 2 * Math.sqrt(A) * alpha;
    this.setCoeffs(
      A * (A + 1 + (A - 1) * cos + t),
      -2 * A * (A - 1 + (A + 1) * cos),
      A * (A + 1 + (A - 1) * cos - t),
      A + 1 - (A - 1) * cos + t,
      2 * (A - 1 - (A + 1) * cos),
      A + 1 - (A - 1) * cos - t,
    );
  }
  bandpass(sr, f, q) {
    f = Math.max(20, Math.min(sr * 0.48, f));
    const w0 = (2 * Math.PI * f) / sr;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
    this.setCoeffs(alpha, 0, -alpha, 1 + alpha, -2 * cos, 1 - alpha);
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
  reset() {
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
}

class PitchShifter {
  constructor(sr) {
    this.sr = sr;
    this.windowSamples = Math.max(64, Math.floor(sr * 0.06));
    this.size = this.windowSamples * 2;
    this.buf = new Float32Array(this.size);
    this.w = 0;
    this.ph = 0;
  }
  read(pos) {
    const n = this.size;
    let i = Math.floor(pos);
    const frac = pos - i;
    i = ((i % n) + n) % n;
    const j = (i + 1) % n;
    return this.buf[i] * (1 - frac) + this.buf[j] * frac;
  }
  process(x, ratio) {
    this.buf[this.w] = x;
    const ws = this.windowSamples;
    this.ph += (1 - ratio) / ws;
    if (this.ph >= 1) this.ph -= 1;
    if (this.ph < 0) this.ph += 1;
    const ph2 = this.ph + 0.5 >= 1 ? this.ph - 0.5 : this.ph + 0.5;
    const s1 = this.read(this.w - this.ph * ws);
    const s2 = this.read(this.w - ph2 * ws);
    const g1 = Math.sin(Math.PI * this.ph);
    const g2 = Math.sin(Math.PI * ph2);
    this.w += 1;
    if (this.w >= this.size) this.w = 0;
    return s1 * g1 + s2 * g2;
  }
}

const FORMANT_HZ = [700, 1220, 2600, 3400];
const FORMANT_Q = [5.5, 6.5, 7.5, 8.5];

class FxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sr = sampleRate;
    this.channels = 2;
    const initial = (options && options.processorOptions && options.processorOptions.params) || {};
    this.p = {
      pitch: 0,
      formant: 0,
      eqLow: 0,
      eqMid: 0,
      eqHigh: 0,
      denoise: 0,
      robot: 0,
      radio: 0,
      gainDb: 0,
      bypass: false,
      ...initial,
    };
    this.build();
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.t !== 'params') return;
      Object.assign(this.p, msg.params || {});
      this.rebuildAffected(msg.changed || Object.keys(msg.params || {}));
    };
    this.port.postMessage({ t: 'ready' });
  }

  build() {
    const sr = this.sr;
    this.shift = [new PitchShifter(sr), new PitchShifter(sr)];
    this.formant = [0, 1].map(() => FORMANT_HZ.map(() => new Biquad()));
    this.eq = [0, 1].map(() => ({ low: new Biquad(), mid: new Biquad(), high: new Biquad() }));
    this.radioBp = [0, 1].map(() => new Biquad());
    this.denv = [0, 0];
    this.dgain = [1, 1];
    this.phase = 0;
    this.rebuildAffected(['pitch', 'formant', 'eqLow', 'eqMid', 'eqHigh', 'radio']);
  }

  rebuildAffected(changed) {
    const sr = this.sr;
    const keys = new Set(changed);
    if (keys.has('formant')) {
      const scale = Math.pow(2, (Number(this.p.formant) || 0) / 12);
      const active = Math.abs(Number(this.p.formant) || 0) > 0.05;
      for (let c = 0; c < 2; c += 1) {
        for (let i = 0; i < FORMANT_HZ.length; i += 1) {
          this.formant[c][i].peaking(sr, FORMANT_HZ[i] * scale, active ? 7.5 : 0, FORMANT_Q[i]);
        }
      }
    }
    if (keys.has('eqLow')) {
      for (let c = 0; c < 2; c += 1) this.eq[c].low.lowShelf(sr, 180, Number(this.p.eqLow) || 0);
    }
    if (keys.has('eqMid')) {
      for (let c = 0; c < 2; c += 1) this.eq[c].mid.peaking(sr, 1400, Number(this.p.eqMid) || 0, 1.1);
    }
    if (keys.has('eqHigh')) {
      for (let c = 0; c < 2; c += 1) this.eq[c].high.highShelf(sr, 5200, Number(this.p.eqHigh) || 0);
    }
    if (keys.has('radio')) {
      for (let c = 0; c < 2; c += 1) {
        this.radioBp[c].bandpass(sr, 1500, 0.55);
        // A bandpass alone leaves a pinched signal; 1/q of dry keeps body.
        this.radioMix = 0.85;
      }
    }
    this.makeup = Math.pow(10, (Number(this.p.gainDb) || 0) / 20);
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || !output.length) return true;
    const inCh = input && input.length ? input.length : 1;
    const outCh = output.length;
    const frames = output[0].length;
    const p = this.p;

    if (p.bypass) {
      for (let c = 0; c < outCh; c += 1) {
        const src = input && input[Math.min(c, inCh - 1)];
        if (src) output[c].set(src);
        else output[c].fill(0);
      }
      return true;
    }

    const pitchRatio = Math.pow(2, (Number(p.pitch) || 0) / 12);
    const shift = Math.abs(Number(p.pitch) || 0) > 0.01;
    const formantOn = Math.abs(Number(p.formant) || 0) > 0.05;
    const denoise = Math.max(0, Math.min(1, Number(p.denoise) || 0));
    const robot = Math.max(0, Math.min(1, Number(p.robot) || 0));
    const radio = Math.max(0, Math.min(1, Number(p.radio) || 0));
    const gateThreshold = Math.pow(10, (-52 + denoise * 16) / 20);
    const gateDepth = denoise * 0.92;

    const attack = Math.exp(-1 / (0.004 * this.sr));
    const release = Math.exp(-1 / (0.09 * this.sr));
    const ringStep = (2 * Math.PI * 52) / this.sr;

    for (let i = 0; i < frames; i += 1) {
      const ring = Math.sin(this.phase);
      this.phase += ringStep;
      if (this.phase > Math.PI * 2) this.phase -= Math.PI * 2;

      for (let c = 0; c < outCh; c += 1) {
        const ch = Math.min(c, 1);
        const src = input && input.length ? input[Math.min(c, inCh - 1)][i] : 0;
        let x = src || 0;

        if (denoise > 0.001) {
          const env = Math.abs(x);
          const prev = this.denv[ch];
          this.denv[ch] = env > prev ? attack * prev + (1 - attack) * env : release * prev + (1 - release) * env;
          const target = this.denv[ch] > gateThreshold ? 1 : 1 - gateDepth;
          const g = this.dgain[ch];
          // 2 ms smoothing keeps the gate from clicking on plosives.
          this.dgain[ch] = g + (target - g) * 0.02;
          x *= this.dgain[ch];
        }

        if (shift) x = this.shift[ch].process(x, pitchRatio);

        if (formantOn) {
          const bank = this.formant[ch];
          x = bank[3].process(bank[2].process(bank[1].process(bank[0].process(x))));
        }

        const eq = this.eq[ch];
        x = eq.mid.process(eq.low.process(x));
        x = eq.high.process(x);

        if (robot > 0.001) {
          const dry = x;
          const wet = dry * ring * 0.9 + dry * 0.1;
          x = dry * (1 - robot) + wet * robot;
        }

        if (radio > 0.001) {
          const bp = this.radioBp[ch].process(x);
          const driven = Math.tanh((bp * 1.6 + x * 0.25 * this.radioMix) * 2.4) / 1.05;
          x = x * (1 - radio) + driven * radio * 0.92;
        }

        x *= this.makeup;
        // Hard safety ceiling: a resonant chain must never hand the DAC > 1.0.
        if (x > 1.0) x = 1.0;
        else if (x < -1.0) x = -1.0;

        output[c][i] = x;
      }
    }
    return true;
  }
}

registerProcessor('voiceshop-fx', FxProcessor);
