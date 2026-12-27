/** Note maths. Everything is computed from the A4 reference, in equal temperament. */

export const A4_MIDI = 69;
export const A4_MIN = 400;
export const A4_MAX = 480;
export const A4_DEFAULT = 432;

const SHARPS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLATS = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

export interface NoteName {
  /** Letter with its accidental, such as "F♯". */
  name: string;
  octave: number;
}

export function midiToFrequency(midi: number, a4: number): number {
  return a4 * 2 ** ((midi - A4_MIDI) / 12);
}

/** Fractional MIDI number: 69.5 is A4 plus 50 cents. */
export function frequencyToMidi(frequency: number, a4: number): number {
  return A4_MIDI + 12 * Math.log2(frequency / a4);
}

export function noteName(midi: number, flats = false): NoteName {
  const names = flats ? FLATS : SHARPS;
  return { name: names[((midi % 12) + 12) % 12]!, octave: Math.floor(midi / 12) - 1 };
}

/** Parses scientific pitch names such as "E2", "F#3" or "Bb1". */
export function parseNote(text: string): number {
  const match = /^([A-G])([#b]?)(-?\d)$/.exec(text);
  if (!match) throw new Error(`Not a note name: ${text}`);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1] as 'C'];
  const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  return 12 * (Number(match[3]) + 1) + base + accidental;
}

export function clampA4(value: number): number {
  if (!Number.isFinite(value)) return A4_DEFAULT;
  return Math.min(A4_MAX, Math.max(A4_MIN, Math.round(value)));
}
