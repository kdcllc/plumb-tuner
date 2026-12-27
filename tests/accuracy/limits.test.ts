import { expect, it } from 'vitest';
import { midiToFrequency, parseNote } from '../../src/notes';
import { PitchDetector } from '../../src/pitch';
import { centsBetween, tone } from '../synth';

const detector = new PitchDetector(48000);

it('reads a stiff string close to its fundamental', () => {
  const f = midiToFrequency(parseNote('E2'), 432);
  const reading = detector.detect(tone(f, { stiffness: 0.00005 }))!;
  const error = centsBetween(reading.frequency, f);
  console.log(`ACCURACY | stiff E2 string, offset from ideal | 432 | 1 | ${error.toFixed(3)} | ${error.toFixed(3)}`);
  expect(Math.abs(error)).toBeLessThan(3);
});

it('gives nothing for silence', () => {
  expect(detector.detect(new Float32Array(8192))).toBeNull();
});

it('gives low clarity for noise', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const reading = detector.detect(tone(100, { level: 1e-6, noiseDb: 100, seed }))!;
    expect(reading.rms).toBeGreaterThan(0.05);
    expect(reading.clarity).toBeLessThan(0.5);
  }
});

it('stays on the fundamental when the second harmonic is three times louder', () => {
  const f = midiToFrequency(parseNote('A2'), 432);
  const reading = detector.detect(tone(f, { harmonics: [1, 3] }))!;
  expect(Math.abs(centsBetween(reading.frequency, f))).toBeLessThan(0.5);
});
