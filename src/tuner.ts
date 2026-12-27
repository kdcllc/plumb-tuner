import { frequencyToMidi, midiToFrequency } from './notes';
import type { PitchReading } from './pitch';

/**
 * Turns raw pitch readings into something steady enough to show: ignores noise
 * and one-off octave slips, picks the note or string being tuned, and decides
 * when it is in tune.
 */

export interface TunerOptions {
  a4: number;
  /** MIDI notes of the preset's strings. Empty means chromatic. */
  strings: readonly number[];
  /** Index of the string picked by hand, or null to follow what is played. */
  lockedString: number | null;
  /** In tune means within this many cents either way. */
  tolerance: number;
}

export interface TunerView {
  /** idle: nothing heard. live: hearing a note. held: it just faded, still shown. */
  state: 'idle' | 'live' | 'held';
  /** Target note, or null while idle. */
  target: number | null;
  stringIndex: number | null;
  cents: number;
  frequency: number;
  targetFrequency: number;
  inTune: boolean;
  /** True on the update where the note first settles in tune: once per note and target. */
  justSettled: boolean;
}

const MIN_CLARITY = 0.9;
const MIN_RMS = 0.0006;
const JUMP = 0.8; // semitones: beyond this a reading is a new note, or a slip
const JUMP_FRAMES = 3;
const MEDIAN_FRAMES = 7;
const HOLD_MS = 2500;
const LIVE_GAP_MS = 250;
const MISSED_MS = 100; // the most silence one update can stand for
const SETTLE_MS = 500;
const LEAVE_MS = 250; // outside the tolerance for this long is out of tune
/** Cents outside the tolerance that are clearly out, whatever the time. */
export const CLEARLY_OUT = 2;
const FLOOR_DOUBLING_MS = 20_000; // the quickest the noise floor can double
const SWITCH_NOTE = 0.6; // semitones off before a chromatic reading moves to the next note

const IDLE: TunerView = {
  state: 'idle',
  target: null,
  stringIndex: null,
  cents: 0,
  frequency: 0,
  targetFrequency: 0,
  inTune: false,
  justSettled: false,
};

export class Tuner {
  private history: number[] = [];
  private pending: number[] = [];
  private target: number | null = null;
  private stringIndex: number | null = null;
  private lastHeard = -Infinity;
  /** Time covered by updates without a note since the last one that had one, slips included. */
  private silence = 0;
  private withinSince: number | null = null;
  private outsideSince: number | null = null;
  private settled = false;
  /** It has settled before: once per note and target. */
  private announced = false;
  private noiseFloor = MIN_RMS;
  private lastUpdate: number | null = null;
  private view: TunerView = IDLE;

  constructor(private options: TunerOptions) {}

  configure(options: TunerOptions): void {
    this.options = options;
    this.reset();
  }

  reset(): void {
    this.history = [];
    this.pending = [];
    this.target = null;
    this.stringIndex = null;
    this.unsettle();
    this.announced = false;
    this.lastHeard = -Infinity;
    this.silence = 0;
    this.view = IDLE;
  }

  update(reading: PitchReading | null, now: number): TunerView {
    const note = reading !== null && this.isNote(reading, now);
    const elapsed = Math.max(0, now - (this.lastUpdate ?? now));
    this.lastUpdate = now;
    this.followRoom(reading?.rms ?? 0, note || this.sounding(now), elapsed);
    if (!note) {
      // Listening pauses during our own chime. That time is not silence, so the note goes on after it.
      this.silence += Math.min(elapsed, MISSED_MS);
      return this.fade(now);
    }
    if (this.silence >= LIVE_GAP_MS) this.startNote([]);
    this.silence = 0;

    // The history is in pitch relative to A4 = 440, whatever the chosen reference.
    // A slip does not count as hearing the note, so a faded note is not brought back by one.
    if (!this.push(frequencyToMidi(reading.frequency, 440))) return this.fade(now);
    this.lastHeard = now;

    const frequency = midiToFrequency(median(this.history), 440);
    const pitch = frequencyToMidi(frequency, this.options.a4);
    this.chooseTarget(pitch);
    const target = this.target!;
    const cents = 100 * (pitch - target);
    const justSettled = this.judge(cents, now);

    this.view = {
      state: 'live',
      target,
      stringIndex: this.stringIndex,
      cents,
      frequency,
      targetFrequency: midiToFrequency(target, this.options.a4),
      inTune: this.settled,
      justSettled,
    };
    return this.view;
  }

  /**
   * The noise floor falls at once and rises slowly, by the time that passed and not
   * by the call. It never rises during a note, so a long note is not lost to it.
   */
  private followRoom(rms: number, sounding: boolean, elapsed: number): void {
    // Listening may have been paused. What was not heard says nothing about the room.
    const heard = Math.min(elapsed, LIVE_GAP_MS);
    const highest = sounding
      ? this.noiseFloor
      : this.noiseFloor * 2 ** (heard / FLOOR_DOUBLING_MS);
    this.noiseFloor = Math.max(MIN_RMS / 2, Math.min(rms, highest));
  }

  /** A note was heard a moment ago. */
  private sounding(now: number): boolean {
    return now - this.lastHeard < LIVE_GAP_MS;
  }

  /** Loud enough above the room's steady hum, and periodic enough to be a note. */
  private isNote({ rms, clarity }: PitchReading, now: number): boolean {
    const gate = Math.max(MIN_RMS, this.noiseFloor * (this.sounding(now) ? 1.4 : 2.5));
    return rms >= gate && clarity >= MIN_CLARITY;
  }

  /**
   * Adds a reading. False if it is far from the note so far and not yet confirmed as a new one.
   * The first after a silence is taken as it is.
   */
  private push(pitch: number): boolean {
    if (this.history.length > 0 && Math.abs(pitch - median(this.history)) > JUMP) {
      this.pending.push(pitch);
      const recent = this.pending.slice(-JUMP_FRAMES);
      const spread = Math.max(...recent) - Math.min(...recent);
      if (recent.length < JUMP_FRAMES || spread >= JUMP / 2) return false;
      this.startNote(recent);
      return true;
    }
    this.pending = [];
    this.history.push(pitch);
    if (this.history.length > MEDIAN_FRAMES) this.history.shift();
    return true;
  }

  private startNote(pitches: number[]): void {
    this.history = pitches;
    this.pending = [];
    this.target = null;
    this.stringIndex = null;
    this.unsettle();
    this.announced = false;
  }

  private unsettle(): void {
    this.withinSince = null;
    this.outsideSince = null;
    this.settled = false;
  }

  private chooseTarget(pitch: number): void {
    const { strings, lockedString } = this.options;
    const before = this.target;
    if (strings.length === 0) {
      if (this.target === null || Math.abs(pitch - this.target) > SWITCH_NOTE) {
        this.target = Math.round(pitch);
      }
      this.stringIndex = null;
    } else {
      const index = lockedString ?? nearest(strings, pitch, this.stringIndex);
      this.stringIndex = index;
      this.target = strings[index]!;
    }
    if (before !== null && before !== this.target) {
      this.unsettle();
      this.announced = false;
    }
  }

  /** Keeps `settled` up to date. True if the note settles for the first time. */
  private judge(cents: number, now: number): boolean {
    const outside = Math.abs(cents) - this.options.tolerance;
    if (outside > 0) {
      this.withinSince = null;
      this.outsideSince ??= now;
      // A moment's slack, so the display does not flicker at the edge.
      if (outside > CLEARLY_OUT || now - this.outsideSince >= LEAVE_MS) this.settled = false;
      return false;
    }
    this.outsideSince = null;
    if (this.settled) return false;
    this.withinSince ??= now;
    if (now - this.withinSince < SETTLE_MS) return false;
    this.settled = true;
    const first = !this.announced;
    this.announced = true;
    return first;
  }

  private fade(now: number): TunerView {
    const silence = now - this.lastHeard;
    if (this.view.state === 'idle') return this.view;
    if (silence < LIVE_GAP_MS) return (this.view = { ...this.view, justSettled: false });
    if (silence < HOLD_MS) {
      this.withinSince = null;
      this.outsideSince = null;
      return (this.view = { ...this.view, state: 'held', justSettled: false });
    }
    this.reset();
    return this.view;
  }
}

/** Nearest string, keeping the current one unless another is clearly closer. */
function nearest(strings: readonly number[], pitch: number, current: number | null): number {
  let best = 0;
  for (let i = 1; i < strings.length; i++) {
    if (Math.abs(strings[i]! - pitch) < Math.abs(strings[best]! - pitch)) best = i;
  }
  if (current !== null && current < strings.length) {
    const gain = Math.abs(strings[current]! - pitch) - Math.abs(strings[best]! - pitch);
    if (gain < 0.3) return current;
  }
  return best;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
