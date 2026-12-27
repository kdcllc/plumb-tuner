import { A4_DEFAULT, clampA4 } from './notes';
import { findPreset } from './presets';

export interface Settings {
  a4: number;
  preset: string;
  tolerance: number;
  octaves: boolean;
  flats: boolean;
  chime: boolean;
  glow: boolean;
  theme: 'system' | 'light' | 'dark';
}

const KEY = 'plumb.settings';
export const TOLERANCES = [2, 3, 5];

export const DEFAULTS: Settings = {
  a4: A4_DEFAULT,
  preset: 'chromatic',
  tolerance: 3,
  octaves: true,
  flats: false,
  chime: true,
  glow: true,
  theme: 'system',
};

/** Reads saved settings, dropping anything that is not valid. `?a4=434` wins over the saved A4. */
export function loadSettings(search = location.search): Settings {
  let saved: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (parsed && typeof parsed === 'object') saved = parsed;
  } catch {
    // Storage can be blocked or damaged. The defaults still work.
  }
  const flag = (key: 'octaves' | 'flats' | 'chime' | 'glow') =>
    typeof saved[key] === 'boolean' ? saved[key] : DEFAULTS[key];
  const linked = new URLSearchParams(search).get('a4') ?? '';
  const a4 = /^\d+(\.\d+)?$/.test(linked) ? Number(linked) : saved.a4;

  return {
    a4: typeof a4 === 'number' ? clampA4(a4) : DEFAULTS.a4,
    preset: findPreset(String(saved.preset)).id,
    tolerance: TOLERANCES.includes(saved.tolerance as number)
      ? (saved.tolerance as number)
      : DEFAULTS.tolerance,
    octaves: flag('octaves'),
    flats: flag('flats'),
    chime: flag('chime'),
    glow: flag('glow'),
    theme: saved.theme === 'light' || saved.theme === 'dark' ? saved.theme : 'system',
  };
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Not saved this time. Nothing else depends on it.
  }
}
