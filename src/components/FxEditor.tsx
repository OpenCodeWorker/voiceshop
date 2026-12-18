import React from 'react';
import { FX_PRESETS, clampFx, isFxActive } from '../audio/presets';
import type { FxChain } from '../types';

interface Props {
  fx: FxChain;
  onChange: (next: FxChain) => void;
  disabled?: boolean;
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  return (
    <label className="fx-row">
      <span className="fx-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="fx-value">
        {Math.round(value * 100) / 100}
        {unit || ''}
      </span>
    </label>
  );
}

export default function FxEditor({ fx, onChange, disabled }: Props) {
  const set = (patch: Partial<FxChain>) => {
    onChange(clampFx({ ...fx, ...patch, preset: patch.preset ?? 'custom' }));
  };

  const pickPreset = (name: string) => {
    const preset = FX_PRESETS[name];
    if (!preset) return;
    onChange({ ...preset.fx, preset: name, bypass: fx.bypass });
  };

  return (
    <div className="fx-editor">
      <div className="fx-preset-row">
        <label className="fx-label">Preset</label>
        <select value={fx.preset in FX_PRESETS ? fx.preset : 'custom'} disabled={disabled} onChange={(e) => pickPreset(e.target.value)}>
          {Object.entries(FX_PRESETS).map(([key, preset]) => (
            <option key={key} value={key}>{preset.label}</option>
          ))}
          {!(fx.preset in FX_PRESETS) ? <option value="custom">Custom</option> : null}
        </select>
        <label className="check small" title="Bypass the whole chain">
          <input type="checkbox" checked={fx.bypass} disabled={disabled} onChange={(e) => onChange({ ...fx, bypass: e.target.checked })} />
          Bypass
        </label>
        <span className={`fx-state ${isFxActive(fx) ? 'on' : ''}`}>{isFxActive(fx) ? 'FX ACTIVE' : 'dry'}</span>
      </div>

      <div className="fx-group-title">Voice character</div>
      <Slider label="Pitch" value={fx.pitch} min={-12} max={12} step={0.5} unit=" st" disabled={disabled || fx.bypass} onChange={(v) => set({ pitch: v })} />
      <Slider label="Formant" value={fx.formant} min={-12} max={12} step={0.5} unit=" st" disabled={disabled || fx.bypass} onChange={(v) => set({ formant: v })} />
      <Slider label="Ring mod" value={fx.robot} min={0} max={1} step={0.01} disabled={disabled || fx.bypass} onChange={(v) => set({ robot: v })} />
      <Slider label="Radio" value={fx.radio} min={0} max={1} step={0.01} disabled={disabled || fx.bypass} onChange={(v) => set({ radio: v })} />
      <Slider label="Denoise" value={fx.denoise} min={0} max={1} step={0.01} disabled={disabled || fx.bypass} onChange={(v) => set({ denoise: v })} />

      <div className="fx-group-title">Equalizer</div>
      <Slider label="Low" value={fx.eqLow} min={-18} max={18} step={0.5} unit=" dB" disabled={disabled || fx.bypass} onChange={(v) => set({ eqLow: v })} />
      <Slider label="Mid" value={fx.eqMid} min={-18} max={18} step={0.5} unit=" dB" disabled={disabled || fx.bypass} onChange={(v) => set({ eqMid: v })} />
      <Slider label="High" value={fx.eqHigh} min={-18} max={18} step={0.5} unit=" dB" disabled={disabled || fx.bypass} onChange={(v) => set({ eqHigh: v })} />

      <div className="fx-group-title">Output</div>
      <Slider label="Makeup" value={fx.gainDb} min={-24} max={24} step={0.5} unit=" dB" disabled={disabled || fx.bypass} onChange={(v) => set({ gainDb: v })} />
    </div>
  );
}
