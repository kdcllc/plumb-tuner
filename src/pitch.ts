/**
 * Monophonic pitch detection.
 *
 * Uses the normalised square difference function (NSDF, McLeod & Wyvill 2005),
 * computed through an FFT. The first strong peak gives the period; the reading
 * is then sharpened by following the same peak at 2, 4, 8... periods, which
 * divides the interpolation error by the same factor.
 */

export interface PitchReading {
  frequency: number;
  /** 0 to 1: how periodic the sound is. Pure tones are close to 1. */
  clarity: number;
  /** Loudness of the window, full scale = 1. */
  rms: number;
}

/** A peak must reach this share of the highest peak to be taken as the period. */
const PEAK_SHARE = 0.93;

/** Window length: the power of two at or above 0.15 s, five periods of a bass's low B. */
export function windowSizeFor(sampleRate: number): number {
  return Math.min(32768, 2 ** Math.ceil(Math.log2(sampleRate * 0.15)));
}

export class PitchDetector {
  readonly size: number;
  private readonly minLag: number;
  private readonly maxLag: number;
  private readonly fft: Fft;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly nsdf: Float64Array;

  constructor(
    private readonly sampleRate: number,
    minHz = 25,
    maxHz = 4500,
  ) {
    this.size = windowSizeFor(sampleRate);
    this.minLag = Math.max(2, Math.floor(sampleRate / maxHz));
    this.maxLag = Math.min(this.size / 2, Math.ceil(sampleRate / minHz));
    this.fft = new Fft(this.size * 2);
    this.re = new Float64Array(this.size * 2);
    this.im = new Float64Array(this.size * 2);
    this.nsdf = new Float64Array(this.size / 2 + 2);
  }

  detect(samples: Float32Array): PitchReading | null {
    const n = this.size;
    if (samples.length !== n) throw new Error(`Expected ${n} samples, got ${samples.length}`);

    let mean = 0;
    for (let i = 0; i < n; i++) mean += samples[i]!;
    mean /= n;

    const { re, im, nsdf } = this;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const v = samples[i]! - mean;
      re[i] = v;
      energy += v * v;
    }
    const rms = Math.sqrt(energy / n);
    if (!(rms > 1e-5)) return null;
    re.fill(0, n);
    im.fill(0);

    // m(lag): energy of the two overlapping stretches, updated as the lag grows.
    // Taken from the time signal before the FFT overwrites it.
    let m = 2 * energy;
    const m0 = m;
    nsdf[0] = m0;
    for (let lag = 1; lag < nsdf.length; lag++) {
      const head = re[lag - 1]!;
      const tail = re[n - lag]!;
      m -= head * head + tail * tail;
      nsdf[lag] = m;
    }

    // Autocorrelation = inverse FFT of the power spectrum.
    this.fft.transform(re, im);
    for (let i = 0; i < 2 * n; i++) {
      re[i] = re[i]! * re[i]! + im[i]! * im[i]!;
      im[i] = 0;
    }
    this.fft.transform(re, im); // The spectrum is real and even, so forward = inverse.
    const scale = 1 / (2 * n);
    for (let lag = 0; lag < nsdf.length; lag++) {
      const denominator = nsdf[lag]!;
      nsdf[lag] = denominator > 1e-12 ? (2 * re[lag]! * scale) / denominator : 0;
    }

    const first = this.pickPeriod();
    if (!first) return null;
    const lag = this.refine(first.lag, first.value);
    return { frequency: this.sampleRate / lag, clarity: Math.min(1, first.value), rms };
  }

  /** The first peak, after the curve first dips below zero, that is about as high as the best. */
  private pickPeriod(): Peak | null {
    const { nsdf, maxLag, minLag } = this;
    let lag = 1;
    while (lag < maxLag && nsdf[lag]! > 0) lag++;

    const peaks: Peak[] = [];
    let best = 0;
    let top = -1;
    for (; lag <= maxLag; lag++) {
      if (nsdf[lag]! > 0) {
        if (top < 0 || nsdf[lag]! > nsdf[top]!) top = lag;
      }
      if (top >= 0 && (nsdf[lag]! <= 0 || lag === maxLag)) {
        // A top on the very edge is a slope and not a peak.
        if (top >= minLag && top < maxLag) {
          const peak = this.interpolate(top);
          peaks.push(peak);
          best = Math.max(best, peak.value);
        }
        top = -1;
      }
    }
    return peaks.find((p) => p.value >= PEAK_SHARE * best) ?? null;
  }

  private refine(lag: number, value: number): number {
    const limit = this.size / 2 - 1;
    let period = lag;
    for (let k = 2; k * period < limit; k *= 2) {
      const centre = Math.round(k * period);
      const reach = Math.max(1, Math.min(3, Math.floor(period / 4)));
      let top = centre;
      for (let i = centre - reach; i <= centre + reach && i < limit; i++) {
        if (this.nsdf[i]! > this.nsdf[top]!) top = i;
      }
      const peak = this.interpolate(top);
      // Stop once the note has faded or drifted too far to match itself.
      const onEdge = reach > 1 && Math.abs(top - centre) === reach;
      if (onEdge || peak.value < 0.8 * value) break;
      period = peak.lag / k;
    }
    return period;
  }

  private interpolate(i: number): Peak {
    const a = this.nsdf[i - 1]!;
    const b = this.nsdf[i]!;
    const c = this.nsdf[i + 1]!;
    const curve = a - 2 * b + c;
    if (curve >= 0) return { lag: i, value: b };
    const shift = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / curve));
    return { lag: i + shift, value: b - 0.25 * (a - c) * shift };
  }
}

interface Peak {
  lag: number;
  value: number;
}

/** In-place radix-2 FFT with precomputed tables. */
class Fft {
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly reverse: Uint32Array;

  constructor(private readonly n: number) {
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const bits = Math.log2(n);
    this.reverse = new Uint32Array(n);
    for (let i = 1; i < n; i++) {
      this.reverse[i] = (this.reverse[i >> 1]! >> 1) | ((i & 1) << (bits - 1));
    }
  }

  transform(re: Float64Array, im: Float64Array): void {
    const { n, cos, sin, reverse } = this;
    for (let i = 0; i < n; i++) {
      const j = reverse[i]!;
      if (j > i) {
        const r = re[i]!;
        re[i] = re[j]!;
        re[j] = r;
        const m = im[i]!;
        im[i] = im[j]!;
        im[j] = m;
      }
    }
    for (let half = 1; half < n; half *= 2) {
      const step = n / (2 * half);
      for (let start = 0; start < n; start += 2 * half) {
        for (let k = 0; k < half; k++) {
          const c = cos[k * step]!;
          const s = sin[k * step]!;
          const a = start + k;
          const b = a + half;
          const r = re[b]! * c + im[b]! * s;
          const m = im[b]! * c - re[b]! * s;
          re[b] = re[a]! - r;
          im[b] = im[a]! - m;
          re[a] = re[a]! + r;
          im[a] = im[a]! + m;
        }
      }
    }
  }
}
