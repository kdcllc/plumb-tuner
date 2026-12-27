/** Test signals. */

export interface ToneOptions {
  sampleRate?: number;
  length?: number;
  /** Relative level of each harmonic, fundamental first. */
  harmonics?: number[];
  /** Seconds for the note to fall to 37%. */
  decay?: number;
  level?: number;
  /** Noise level relative to the tone, in dB. */
  noiseDb?: number;
  /** String stiffness: harmonic h sounds at h * f * sqrt(1 + B h²). */
  stiffness?: number;
  seed?: number;
}

export const SINE = [1];
export const STRING = [1, 0.7, 0.5, 0.35, 0.25, 0.18, 0.12, 0.08];
/** A low string as a phone microphone hears it: hardly any fundamental. */
export const THIN = [0.03, 0.5, 1, 0.8, 0.5, 0.4, 0.3, 0.2];

export function tone(frequency: number, options: ToneOptions = {}): Float32Array {
  const {
    sampleRate = 48000,
    length = 8192,
    harmonics = STRING,
    decay = Infinity,
    level = 0.1,
    noiseDb = -Infinity,
    stiffness = 0,
    seed = 1,
  } = options;
  const random = mulberry(seed);
  const out = new Float32Array(length);
  const phases = harmonics.map(() => random() * 2 * Math.PI);
  const power = Math.sqrt(harmonics.reduce((sum, h) => sum + (h * h) / 2, 0));
  const noise = 10 ** (noiseDb / 20) * Math.sqrt(3);
  // Each harmonic is a rotating vector, far quicker than a sine per sample.
  const mix = new Float64Array(length);
  harmonics.forEach((amplitude, index) => {
    const h = index + 1;
    const f = h * frequency * Math.sqrt(1 + stiffness * h * h);
    if (f >= sampleRate / 2) return;
    const step = (2 * Math.PI * f) / sampleRate;
    const [c, s] = [Math.cos(step), Math.sin(step)];
    let [x, y] = [Math.cos(phases[index]!), Math.sin(phases[index]!)];
    for (let i = 0; i < length; i++) {
      mix[i] = mix[i]! + amplitude * y;
      [x, y] = [x * c - y * s, x * s + y * c];
    }
  });
  for (let i = 0; i < length; i++) {
    const faded = (mix[i]! / power) * Math.exp(-i / sampleRate / decay);
    out[i] = level * (faded + noise * (2 * random() - 1));
  }
  return out;
}

export function mulberry(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const centsBetween = (a: number, b: number) => 1200 * Math.log2(a / b);
