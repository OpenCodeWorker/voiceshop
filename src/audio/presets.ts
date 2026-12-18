import type { FxChain } from '../types';

export const DEFAULT_FX: FxChain = {
  preset: 'none',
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
};

const base = (over: Partial<FxChain>): FxChain => ({ ...DEFAULT_FX, ...over });

export const FX_PRESETS: Record<string, { label: string; fx: FxChain }> = {
  none: { label: 'Clean (no FX)', fx: base({ preset: 'none' }) },
  deep: {
    label: 'Deep / Villain',
    fx: base({ preset: 'deep', pitch: -5, formant: -4, eqLow: 4, eqMid: -1, eqHigh: -3, radio: 0.12, gainDb: 1 }),
  },
  high: {
    label: 'High / Bright',
    fx: base({ preset: 'high', pitch: 5, formant: 4, eqLow: -3, eqMid: 2, eqHigh: 3 }),
  },
  radio: {
    label: 'AM Radio',
    fx: base({ preset: 'radio', pitch: -1, formant: 0, eqLow: -8, eqMid: 5, eqHigh: -6, radio: 0.85, denoise: 0.4 }),
  },
  robot: {
    label: 'Robot',
    fx: base({ preset: 'robot', pitch: 0, formant: -1, robot: 0.75, radio: 0.25, eqMid: 2 }),
  },
  narrator: {
    label: 'Narrator / Trailer',
    fx: base({ preset: 'narrator', pitch: -2, formant: -1, eqLow: 3, eqMid: 2, eqHigh: 1, denoise: 0.45, gainDb: 2 }),
  },
  chipmunk: {
    label: 'Chipmunk',
    fx: base({ preset: 'chipmunk', pitch: 7, formant: 6, eqHigh: 2 }),
  },
  monster: {
    label: 'Monster',
    fx: base({ preset: 'monster', pitch: -8, formant: -7, eqLow: 6, eqHigh: -4, radio: 0.35, denoise: 0.2 }),
  },
  whisper: {
    label: 'Intimate Whisper',
    fx: base({ preset: 'whisper', pitch: 1, formant: 1, eqHigh: 4, eqMid: -2, denoise: 0.55, gainDb: 4 }),
  },
  interview: {
    label: 'Clean Interview',
    fx: base({ preset: 'interview', pitch: 0, formant: 0, eqLow: -2, eqMid: 2, eqHigh: 1, denoise: 0.65, gainDb: 2 }),
  },
};

export function fxToParams(fx: FxChain) {
  return {
    pitch: fx.pitch,
    formant: fx.formant,
    eqLow: fx.eqLow,
    eqMid: fx.eqMid,
    eqHigh: fx.eqHigh,
    denoise: fx.denoise,
    robot: fx.robot,
    radio: fx.radio,
    gainDb: fx.gainDb,
    bypass: fx.bypass,
  };
}

export function clampFx(fx: Partial<FxChain>): FxChain {
  const num = (v: unknown, lo: number, hi: number, fallback: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, n));
  };
  return {
    preset: String(fx.preset ?? 'custom'),
    pitch: num(fx.pitch, -12, 12, 0),
    formant: num(fx.formant, -12, 12, 0),
    eqLow: num(fx.eqLow, -18, 18, 0),
    eqMid: num(fx.eqMid, -18, 18, 0),
    eqHigh: num(fx.eqHigh, -18, 18, 0),
    denoise: num(fx.denoise, 0, 1, 0),
    robot: num(fx.robot, 0, 1, 0),
    radio: num(fx.radio, 0, 1, 0),
    gainDb: num(fx.gainDb, -24, 24, 0),
    bypass: Boolean(fx.bypass),
  };
}

export function isFxActive(fx: FxChain): boolean {
  return (
    !fx.bypass &&
    (Math.abs(fx.pitch) > 0.01 ||
      Math.abs(fx.formant) > 0.01 ||
      Math.abs(fx.eqLow) > 0.01 ||
      Math.abs(fx.eqMid) > 0.01 ||
      Math.abs(fx.eqHigh) > 0.01 ||
      fx.denoise > 0.01 ||
      fx.robot > 0.01 ||
      fx.radio > 0.01 ||
      Math.abs(fx.gainDb) > 0.01)
  );
}
