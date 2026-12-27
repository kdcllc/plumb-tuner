import { describe, expect, it } from 'vitest';
import { clampA4, midiToFrequency, noteName, parseNote } from '../src/notes';
import { PitchDetector, type PitchReading } from '../src/pitch';
import { findPreset, PRESETS } from '../src/presets';
import { Tuner, type TunerOptions, type TunerView } from '../src/tuner';
import { STRING, tone } from './synth';

const FRAME = 33;
const base: TunerOptions = { a4: 432, strings: [], lockedString: null, tolerance: 3 };

function heard(frequency: number, rms = 0.05, clarity = 0.99): PitchReading {
  return { frequency, rms, clarity };
}

/** Feeds the same reading for a while and returns every view. */
function play(
  tuner: Tuner,
  reading: PitchReading | null,
  ms: number,
  from = 0,
  frame = FRAME,
): TunerView[] {
  const views: TunerView[] = [];
  for (let t = 0; t < ms; t += frame) views.push(tuner.update(reading, from + t));
  return views;
}

const last = (views: TunerView[]) => views[views.length - 1]!;

describe('Tuner', () => {
  it.each([
    [432, 432, 0],
    [434, 434, 0],
    [440, 440, 0],
    [432, 440, 31.77],
    [434, 440, 23.77],
    [434, 432, -8.0],
  ])('at A4 = %i, a %i Hz tone is A4 at %f cents', (a4, frequency, cents) => {
    const view = last(play(new Tuner({ ...base, a4 }), heard(frequency), 300));
    expect(view.target).toBe(69);
    expect(view.cents).toBeCloseTo(cents, 1);
    expect(view.targetFrequency).toBeCloseTo(a4, 6);
  });

  it.each([432, 434, 440])('finds the right string in every preset, A4 = %i', (a4) => {
    for (const preset of PRESETS.filter((p) => p.strings.length)) {
      const tuner = new Tuner({ ...base, a4, strings: preset.strings });
      preset.strings.forEach((midi, i) => {
        const f = midiToFrequency(midi - 0.3, a4);
        const view = last(play(tuner, heard(f), 500, i * 5000));
        expect([preset.id, view.stringIndex]).toEqual([preset.id, i]);
        expect(view.cents).toBeCloseTo(-30, 1);
      });
    }
  });

  it('takes the nearest string for a new note, whichever string came before', () => {
    const tuner = new Tuner({ ...base, strings: findPreset('guitar-dadgad').strings });
    const g3 = last(play(tuner, heard(midiToFrequency(parseNote('G3'), 432)), 500));
    expect(g3.stringIndex).toBe(3);
    const flatA3 = heard(midiToFrequency(parseNote('A3') - 0.92, 432));
    const view = last(play(tuner, flatA3, 500, 500));
    expect(view.stringIndex).toBe(4);
    expect(view.cents).toBeCloseTo(-92, 1);
  });

  it('stays on a string picked by hand, however far off the note is', () => {
    const { strings } = findPreset('guitar');
    const tuner = new Tuner({ ...base, strings, lockedString: 0 });
    const view = last(play(tuner, heard(midiToFrequency(parseNote('A2'), 432)), 300));
    expect(view.stringIndex).toBe(0);
    expect(view.cents).toBeCloseTo(500, 1);
  });

  it('settles in tune only after half a second, and says so once', () => {
    const views = play(new Tuner(base), heard(midiToFrequency(69.02, 432)), 1500);
    const first = views.findIndex((v) => v.inTune);
    expect(first * FRAME).toBeGreaterThanOrEqual(500);
    expect(first * FRAME).toBeLessThan(600);
    expect(views.filter((v) => v.justSettled)).toHaveLength(1);
  });

  describe.each([2, 3, 5])('with a tolerance of %i cents', (tolerance) => {
    /** A tuner fed every 10 ms, by cents from A4, and how far outside the tolerance each view is. */
    const start = () => {
      const tuner = new Tuner({ ...base, tolerance });
      let now = 0;
      return (cents: number | null, ms: number) => {
        const reading = cents === null ? null : heard(midiToFrequency(69 + cents / 100, 432));
        const views = play(tuner, reading, ms, now, 10);
        now += ms;
        return views.map((v) => ({ ...v, outside: Math.abs(v.cents) - tolerance }));
      };
    };

    it.each([-1, 1])('settles only within it, side %i', (side) => {
      expect(start()(side * (tolerance + 0.05), 1000).some((v) => v.inTune)).toBe(false);
      expect(last(start()(side * (tolerance - 0.05), 1000)).inTune).toBe(true);
    });

    it.each([
      [-1, 0.05],
      [1, 0.05],
      [-1, 1.95],
      [1, 1.95],
    ])('leaves after 250 ms outside it, side %i by %f cents', (side, by) => {
      const feed = start();
      expect(last(feed(side * (tolerance - 0.05), 1000)).inTune).toBe(true);
      const views = feed(side * (tolerance + by), 1000);
      const out = views.findIndex((v) => v.outside > 0);
      expect(out).toBeGreaterThan(0);
      expect(views.findIndex((v) => !v.inTune) - out).toBe(25);
      expect(last(views).inTune).toBe(false);
    });

    it.each([-1, 1])('leaves at once when more than 2 cents outside it, side %i', (side) => {
      const feed = start();
      expect(last(feed(0, 1000)).inTune).toBe(true);
      const views = feed(side * (tolerance + 2.05), 1000);
      const out = views.findIndex((v) => v.outside > 2);
      expect(out).toBeGreaterThan(0);
      expect(views.findIndex((v) => !v.inTune)).toBe(out);
    });

    it('stays through short moments outside it, however many', () => {
      const feed = start();
      feed(0, 1000);
      for (let i = 0; i < 5; i++) {
        const views = [...feed(tolerance + 1, 200), ...feed(0, 200)];
        expect(views.some((v) => v.outside > 0)).toBe(true);
        expect(views.every((v) => v.inTune)).toBe(true);
      }
    });

    it('settles once per note, however often the note comes and goes', () => {
      const feed = start();
      const firsts = (views: TunerView[]) => views.filter((v) => v.justSettled).length;
      expect(firsts(feed(0, 1000))).toBe(1);
      for (const by of [0.5, 1.5, 3]) {
        expect(last(feed(tolerance + by, 500)).inTune).toBe(false);
        const back = feed(0, 1000);
        expect(last(back).inTune).toBe(true);
        expect(firsts(back)).toBe(0);
      }
      feed(null, 500);
      expect(firsts(feed(0, 1000))).toBe(1); // After a silence it is a new note,
      expect(firsts(feed(200, 1000))).toBe(1); // and after a jump.
    });
  });

  it('moves on to the next chromatic note only past 60 cents', () => {
    const tuner = new Tuner(base);
    play(tuner, heard(432), 300);
    expect(last(play(tuner, heard(midiToFrequency(69.59, 432)), 300, 300)).target).toBe(69);
    expect(last(play(tuner, heard(midiToFrequency(69.61, 432)), 300, 600)).target).toBe(70);
  });

  it('ignores a one-frame octave slip but follows a real new note', () => {
    const tuner = new Tuner(base);
    play(tuner, heard(216), 400);
    expect(tuner.update(heard(432), 430).target).toBe(57);
    expect(tuner.update(heard(216), 463).target).toBe(57);
    expect(last(play(tuner, heard(432), 200, 500)).target).toBe(69);
  });

  it.each([108, 432])('ignores two slips in a row to %i Hz, and moves on the third', (slip) => {
    const tuner = new Tuner(base);
    play(tuner, heard(216), 400);
    const [one, two, three] = play(tuner, heard(slip), 3 * FRAME, 400);
    expect(one!.frequency).toBeCloseTo(216, 6);
    expect(two!.frequency).toBeCloseTo(216, 6);
    expect(three!.frequency).toBeCloseTo(slip, 6);
  });

  it.each([-1, 1])('takes a reading for a slip only past 0.8 semitone, side %i', (side) => {
    // Three readings within the limit do not yet move the median of seven; the fourth does.
    // Three past the limit are a new note.
    const after = (semitones: number) => {
      const tuner = new Tuner(base);
      play(tuner, heard(midiToFrequency(57, 432)), 400);
      const moved = midiToFrequency(57 + side * semitones, 432);
      return play(tuner, heard(moved), 4 * FRAME, 400).map((v) => v.frequency.toFixed(3) === moved.toFixed(3));
    };
    expect(after(0.79)).toEqual([false, false, false, true]);
    expect(after(0.81)).toEqual([false, false, true, true]);
  });

  it('does not take scattered slips for the note still sounding', () => {
    const tuner = new Tuner(base);
    play(tuner, heard(432), 400);
    let view!: TunerView;
    for (let i = 0; i < 30; i++) view = tuner.update(heard([150, 700, 260][i % 3]!), 400 + i * FRAME);
    expect(view.state).toBe('held');
    expect(view.target).toBe(69);
  });

  describe('after a gap', () => {
    const { strings } = findPreset('guitar-dadgad');
    const G3 = parseNote('G3');
    const A3 = parseNote('A3');
    const at = (midi: number) => heard(midiToFrequency(midi, 432));

    it('chooses the string afresh', () => {
      const tuner = new Tuner({ ...base, strings });
      expect(last(play(tuner, at(G3 + 0.5), 500)).stringIndex).toBe(3);
      play(tuner, null, 500, 500);
      const view = last(play(tuner, at(A3 - 0.9), 300, 1000));
      expect(view.stringIndex).toBe(4);
      expect(view.cents).toBeCloseTo(-90, 1);
    });

    it.each([
      [200, 'live', 3],
      [249, 'live', 3],
      [250, 'held', 4],
    ])('%i ms of silence leaves the screen %s and the next reading on string %i', (ms, state, string) => {
      const tuner = new Tuner({ ...base, strings });
      expect(last(play(tuner, at(G3 + 0.5), 500, 0, 10)).stringIndex).toBe(3);
      let view!: TunerView;
      for (let i = 1; i <= 10; i++) view = tuner.update(null, 490 + (i * ms) / 10);
      expect(view.state).toBe(state);
      expect(tuner.update(at(A3 - 0.9), 500 + ms).stringIndex).toBe(string);
    });

    it.each([
      [400, false],
      [1000, true],
    ])('counts half a second anew, for a note held %i ms before', (ms, settled) => {
      const tuner = new Tuner(base);
      expect(last(play(tuner, heard(432), ms)).inTune).toBe(settled);
      play(tuner, null, 500, ms);
      const views = play(tuner, heard(432), 1000, ms + 500);
      const first = views.findIndex((v) => v.inTune);
      expect(first * FRAME).toBeGreaterThanOrEqual(500);
      expect(first * FRAME).toBeLessThan(600);
      expect(views.filter((v) => v.justSettled)).toHaveLength(1);
    });

    it.each([0, 1])('stays settled through 600 ms without updates, then %i missed frames', (missed) => {
      const tuner = new Tuner(base);
      expect(last(play(tuner, heard(432), 1000)).inTune).toBe(true);
      play(tuner, null, missed * FRAME, 1600);
      const views = play(tuner, heard(432), 1000, 1600 + missed * FRAME);
      expect(views.every((v) => v.state === 'live' && v.inTune)).toBe(true);
      expect(views.some((v) => v.justSettled)).toBe(false);
    });

    it('takes a slip for sound, not for silence', () => {
      const tuner = new Tuner(base);
      expect(last(play(tuner, heard(432), 1000)).inTune).toBe(true);
      play(tuner, null, 200, 1000);
      expect(tuner.update(heard(216), 1200).target).toBe(69);
      play(tuner, null, 200, 1233);
      expect(tuner.update(heard(432), 1433).inTune).toBe(true);
    });

    it.each([
      [0.25, 3],
      [0.35, 4],
    ])('within one note, another string %f semitone closer gives string %i', (closer, string) => {
      const tuner = new Tuner({ ...base, strings });
      expect(last(play(tuner, at(G3 + 0.5), 500)).stringIndex).toBe(3);
      const between = (G3 + A3) / 2 + closer / 2;
      expect(last(play(tuner, at(between), 500, 500)).stringIndex).toBe(string);
    });
  });

  it('counts a reading from clarity 0.9 and 0.0006 RMS', () => {
    const state = (rms: number, clarity: number) => {
      const tuner = new Tuner(base);
      tuner.update(null, 0); // A silent room.
      return tuner.update(heard(432, rms, clarity), FRAME).state;
    };
    expect(state(0.05, 0.9)).toBe('live');
    expect(state(0.05, 0.899)).toBe('idle');
    expect(state(0.001, 0.99)).toBe('live');
    expect(state(0.00059, 0.99)).toBe('idle');
  });

  it('starts at 2.5 times the noise floor and carries on down to 1.4 times', () => {
    const hum = 0.004;
    const inHum = () => {
      const tuner = new Tuner(base);
      play(tuner, heard(100, hum, 0.5), 60_000);
      return tuner;
    };
    expect(inHum().update(heard(432, hum * 2.4), 60_000).state).toBe('idle');
    const tuner = inHum();
    expect(tuner.update(heard(432, hum * 2.6), 60_000).state).toBe('live');
    expect(last(play(tuner, heard(432, hum * 1.5), 330, 60_033)).state).toBe('live');
    expect(last(play(tuner, heard(432, hum * 1.3), 330, 60_363)).state).toBe('held');
  });

  it('hears a quiet note again as soon as a loud room goes quiet', () => {
    const tuner = new Tuner(base);
    play(tuner, heard(100, 0.05, 0.5), 120_000);
    expect(tuner.update(heard(432, 0.01), 120_000).state).toBe('idle');
    tuner.update(null, 120_033);
    expect(tuner.update(heard(432, 0.01), 120_066).state).toBe('live');
  });

  it.each([30, 60])('never loses a long steady note at %i updates a second', (rate) => {
    const views = play(new Tuner(base), heard(432, 0.005), 180_000, 0, 1000 / rate);
    expect(views.length).toBeGreaterThanOrEqual(180 * rate);
    expect(views.findIndex((v) => v.state !== 'live')).toBe(-1);
  });

  it.each([30, 60])('does not take a quiet steady hum for a note at %i updates a second', (rate) => {
    const views = play(new Tuner(base), heard(60, 0.0012), 60_000, 0, 1000 / rate);
    expect(views.findIndex((v) => v.state !== 'idle')).toBe(-1);
  });

  it.each([30, 60])('doubles the noise floor in 20 seconds at %i updates a second', (rate) => {
    // The floor starts at 0.0006, so 20 s of loud hiss brings it to 0.0012 and the gate to 0.003.
    const afterHiss = (rms: number) => {
      const tuner = new Tuner(base);
      play(tuner, heard(100, 0.05, 0.5), 20_000, 0, 1000 / rate);
      return tuner.update(heard(432, rms), 20_000).state;
    };
    expect(afterHiss(0.00301)).toBe('live');
    expect(afterHiss(0.0029)).toBe('idle');
  });

  it('holds the noise floor still through unclear moments in a note', () => {
    const tuner = new Tuner(base);
    let view!: TunerView;
    for (let i = 0; i < 180_000 / FRAME; i++) {
      view = tuner.update(heard(432, 0.005, i % 4 ? 0.5 : 0.99), i * FRAME);
    }
    expect(view.state).toBe('live');
  });

  it('does not count time spent not listening towards the noise floor', () => {
    const tuner = new Tuner(base);
    play(tuner, heard(100, 0.05, 0.5), 330);
    tuner.update(heard(100, 0.05, 0.5), 600_000);
    expect(tuner.update(heard(432, 0.002), 600_033).state).toBe('live');
  });

  it('ignores hiss, silence and a quiet steady hum', () => {
    const tuner = new Tuner(base);
    expect(last(play(tuner, heard(300, 0.05, 0.4), 500)).state).toBe('idle');
    expect(last(play(tuner, null, 500, 500)).state).toBe('idle');
    const hum = play(new Tuner(base), heard(60, 0.0012), 60_000);
    expect(last(hum).state).toBe('idle');
  });

  it('chimes again at the next note after a slow slide with no silence', () => {
    const tuner = new Tuner(base);
    const d3 = parseNote('D3');
    const at = (midi: number) => heard(midiToFrequency(midi, 432));
    const settled = (views: TunerView[]) => views.filter((v) => v.justSettled).map((v) => v.target);
    expect(settled(play(tuner, at(d3), 1000))).toEqual([d3]);

    const views: TunerView[] = [];
    let now = 1000;
    for (let step = 1; step <= 20; step++, now += FRAME) {
      views.push(tuner.update(at(d3 + step / 10), now));
    }
    views.push(...play(tuner, at(parseNote('E3')), 1000, now));
    expect(settled(views)).toEqual([parseNote('E3')]);
  });

  it('keeps the last note on screen for a moment, then clears it', () => {
    const tuner = new Tuner(base);
    play(tuner, heard(432), 400);
    expect(tuner.update(null, 1200).state).toBe('held');
    expect(tuner.update(null, 5000).state).toBe('idle');
  });

  it.each([
    [2400, 'held'],
    [2499, 'held'],
    [2500, 'idle'],
    [2600, 'idle'],
  ])('%i ms after the note it is %s', (silence, state) => {
    const tuner = new Tuner(base);
    tuner.update(heard(432), 0);
    expect(tuner.update(null, 1000).state).toBe('held');
    expect(tuner.update(null, silence).state).toBe(state);
  });

  it.each([432, 434, 440])('stays within 2 cents on noisy bass strings, A4 = %i', (a4) => {
    const detector = new PitchDetector(48000);
    let worst = 0;
    for (const name of ['B0', 'E1', 'A1', 'D2', 'G2']) {
      const f = midiToFrequency(parseNote(name), a4);
      const signal = tone(f, { length: 48000 * 2, noiseDb: -20, harmonics: STRING });
      const tuner = new Tuner({ ...base, a4 });
      for (let i = 0; i + 8192 <= signal.length; i += 1600) {
        const view = tuner.update(detector.detect(signal.subarray(i, i + 8192)), i / 48);
        expect(view.target).toBe(parseNote(name));
        if (i > 8 * 1600) worst = Math.max(worst, Math.abs(view.cents));
      }
    }
    console.log(`Smoothed reading, noisy bass strings, A4 = ${a4}: worst ${worst.toFixed(2)} cents`);
    expect(worst).toBeLessThan(2);
  }, 60_000);
});

describe('A4 reference', () => {
  it.each([
    [399, 400],
    [400, 400],
    [433.6, 434],
    [480, 480],
    [481, 480],
    [NaN, 432],
    [Infinity, 432],
  ])('clamps %f to %i', (value, a4) => {
    expect(clampA4(value)).toBe(a4);
  });
});

describe('note names', () => {
  it('names notes with sharps or flats', () => {
    expect(noteName(61)).toEqual({ name: 'C♯', octave: 4 });
    expect(noteName(61, true)).toEqual({ name: 'D♭', octave: 4 });
    expect(noteName(parseNote('B0'))).toEqual({ name: 'B', octave: 0 });
  });
});
