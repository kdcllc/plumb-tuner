import { expect, it } from 'vitest';
import { midiToFrequency } from '../../src/notes';
import { PitchDetector, windowSizeFor } from '../../src/pitch';
import { PRESETS } from '../../src/presets';
import { centsBetween, tone, type ToneOptions } from '../synth';

export const REFERENCES = [432, 434, 440];
/** How far each tone is detuned, in cents. */
export const OFFSETS = [-40, -12, -3, -1, 0, 1, 3, 12, 40];
/** Every open string of every preset, each note once. */
export const STRINGS = [...new Set(PRESETS.flatMap((p) => p.strings))].sort((a, b) => a - b);

/** Thousands of windows take longer than Vitest's 5 s, more so on a busy machine. */
const TIMEOUT = 120_000;

/** Plays every note at every reference and offset, and checks the worst error in cents. */
export function itReads(name: string, notes: number[], options: ToneOptions, limit: number) {
  it.concurrent.each(REFERENCES)(`${name}, A4 = %i`, (a4) => {
    const sampleRate = options.sampleRate ?? 48000;
    const detector = new PitchDetector(sampleRate);
    const errors: number[] = [];
    for (const midi of notes)
      for (const offset of OFFSETS) {
        const truth = midiToFrequency(midi + offset / 100, a4);
        const seed = midi * 1000 + offset + a4;
        const reading = detector.detect(
          tone(truth, { ...options, seed, length: windowSizeFor(sampleRate) }),
        );
        if (reading) errors.push(Math.abs(centsBetween(reading.frequency, truth)));
      }
    const worst = Math.max(...errors);
    const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
    console.log(
      `ACCURACY | ${name} | ${a4} | ${errors.length} | ${mean.toFixed(3)} | ${worst.toFixed(3)}`,
    );
    expect(errors.length).toBe(notes.length * OFFSETS.length);
    expect(worst).toBeLessThan(limit);
  }, TIMEOUT);
}
