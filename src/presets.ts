import { parseNote } from './notes';

export interface Preset {
  id: string;
  instrument: string;
  tuning: string;
  /** MIDI notes in playing order, lowest-sounding side first. Empty means chromatic. */
  strings: number[];
  /** Players spell this tuning with flats, so it shows flats whatever the setting. */
  flats: boolean;
}

function preset(id: string, instrument: string, tuning: string, strings: string): Preset {
  return {
    id,
    instrument,
    tuning,
    strings: strings ? strings.split(' ').map(parseNote) : [],
    flats: strings.includes('b'),
  };
}

export const PRESETS: readonly Preset[] = [
  preset('chromatic', 'Chromatic', 'every note', ''),
  preset('guitar', 'Guitar', 'standard', 'E2 A2 D3 G3 B3 E4'),
  preset('guitar-drop-d', 'Guitar', 'drop D', 'D2 A2 D3 G3 B3 E4'),
  preset('guitar-half-down', 'Guitar', 'half step down', 'Eb2 Ab2 Db3 Gb3 Bb3 Eb4'),
  preset('guitar-open-g', 'Guitar', 'open G', 'D2 G2 D3 G3 B3 D4'),
  preset('guitar-dadgad', 'Guitar', 'DADGAD', 'D2 A2 D3 G3 A3 D4'),
  preset('guitar-7', 'Guitar, 7 strings', 'standard', 'B1 E2 A2 D3 G3 B3 E4'),
  preset('bass', 'Bass', 'standard', 'E1 A1 D2 G2'),
  preset('bass-5', 'Bass, 5 strings', 'standard', 'B0 E1 A1 D2 G2'),
  preset('ukulele', 'Ukulele', 'C tuning', 'G4 C4 E4 A4'),
  preset('mandolin', 'Mandolin', 'standard', 'G3 D4 A4 E5'),
  preset('banjo', 'Banjo, 5 strings', 'open G', 'G4 D3 G3 B3 D4'),
  preset('violin', 'Violin', 'standard', 'G3 D4 A4 E5'),
  preset('viola', 'Viola', 'standard', 'C3 G3 D4 A4'),
  preset('cello', 'Cello', 'standard', 'C2 G2 D3 A3'),
];

export function findPreset(id: string): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0]!;
}
