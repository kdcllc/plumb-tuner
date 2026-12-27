// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { midiToFrequency, parseNote } from '../src/notes';
import { PRESETS } from '../src/presets';
import { FakeAudio } from './fake-audio';
import { tone } from './synth';

/** The real page and the real main.ts, on top of a fake microphone and loudspeaker. */

const PAGE = readFileSync(`${process.cwd()}/index.html`, 'utf8');

let audio: FakeAudio;
let media: Record<'wide' | 'dark' | 'reduced', boolean>;
let queries: { query: string; list: EventTarget & { matches: boolean } }[];
let locks: { request: ReturnType<typeof vi.fn>; released: number };
let unhook: (() => void)[];
let hidden: boolean;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
  });
  audio = new FakeAudio();
  media = { wide: false, dark: false, reduced: false };
  queries = [];
  unhook = [];
  hidden = false;
  locks = {
    released: 0,
    request: vi.fn(async () => ({ release: async () => void locks.released++ })),
  };
  vi.stubGlobal('AudioContext', audio.Context);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('matchMedia', (query: string) => {
    const list = Object.defineProperty(new EventTarget(), 'matches', { get: () => matches(query) });
    queries.push({ query, list: list as EventTarget & { matches: boolean } });
    return list;
  });
  define(navigator, 'mediaDevices', { getUserMedia: audio.getUserMedia });
  define(navigator, 'permissions', { query: async () => ({ state: audio.permission }) });
  define(navigator, 'wakeLock', { request: locks.request });
  define(document, 'hidden', () => hidden);
  localStorage.clear();
  history.replaceState(null, '', '/');
});

afterEach(() => {
  leave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function matches(query: string): boolean {
  if (query.includes('min-width: 960px')) return media.wide;
  if (query.includes('color-scheme: dark')) return media.dark;
  return query.includes('reduced-motion') && media.reduced;
}

function define(on: object, name: string, value: unknown): void {
  const get = typeof value === 'function' ? (value as () => unknown) : () => value;
  Object.defineProperty(on, name, { configurable: true, get });
}

/** Loads the page as a browser does. The old page's listeners go first, as with a real reload. */
async function open(address = '/'): Promise<void> {
  leave();
  history.replaceState(null, '', address);
  document.documentElement.innerHTML = PAGE.replace(/^[\s\S]*?<html[^>]*>|<\/html>[\s\S]*$/g, '');
  for (const attribute of [...document.documentElement.attributes]) {
    document.documentElement.removeAttribute(attribute.name);
  }
  for (const target of [window, document]) {
    const add = target.addEventListener;
    target.addEventListener = (type: string, listener: EventListener) => {
      add.call(target, type, listener);
      unhook.push(() => target.removeEventListener(type, listener));
    };
    unhook.push(() => void (target.addEventListener = add));
  }
  vi.resetModules();
  await import('../src/main');
  await pass(0);
}

function leave(): void {
  unhook.splice(0).forEach((undo) => undo());
  vi.clearAllTimers();
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (id: string) => $(id).textContent;
const state = () => $('tuner').dataset.state;
const lit = () => document.documentElement.classList.contains('true');
const saved = () => JSON.parse(localStorage.getItem('plumb.settings')!);
const turn = () => Number(/rotate\((\S+)/.exec($('line').getAttribute('transform') ?? '')?.[1]);
const stringButtons = () => [...$('strings').querySelectorAll('button')];
const stringButton = (label: string) => stringButtons().find((b) => b.textContent!.startsWith(label))!;

async function show(isHidden: boolean): Promise<void> {
  hidden = isHidden;
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(0);
}

async function choose(id: string, value: string): Promise<void> {
  $<HTMLSelectElement>(id).value = value;
  expect($<HTMLSelectElement>(id).value).toBe(value);
  $(id).dispatchEvent(new Event('change', { bubbles: true }));
  await pass(0);
}

async function press(id: string): Promise<void> {
  $(id).focus();
  $(id).click();
  await pass(0);
}

async function listen(address = '/'): Promise<void> {
  await open(address);
  await press('mic-start');
}

/** Plays a note into the microphone, so many cents off, in the given reference. */
async function play(note: string, cents: number, a4 = 432, ms = 1000): Promise<void> {
  audio.sound = tone(midiToFrequency(parseNote(note) + cents / 100, a4));
  await pass(ms);
}

const quiet = () => tone(100, { level: 1e-6, noiseDb: 0 });

describe('reading', () => {
  it.each([432, 434, 440])('shows flat, sharp and in tune at A4 = %i', async (a4) => {
    await listen(`/?a4=${a4}`);
    const aim = midiToFrequency(parseNote('E3'), a4).toFixed(1);

    await play('E3', -12, a4);
    expect(state()).toBe('live');
    expect(text('note')! + text('accidental') + text('octave')).toBe('E3');
    expect(text('advice')).toBe('Raise the pitch');
    expect(text('detail')).toMatch(new RegExp(`^12 cents low, \\d+\\.\\d Hz, aiming for ${aim} Hz$`));
    expect(turn()).toBeCloseTo(12 * 0.6, 0);
    expect(lit()).toBe(false);

    await play('E3', 20, a4);
    expect(text('advice')).toBe('Lower the pitch');
    expect(text('detail')).toMatch(/^20 cents high/);
    expect(turn()).toBeCloseTo(-20 * 0.6, 0);

    await play('E3', 0, a4);
    expect(text('advice')).toBe('In tune');
    expect(text('detail')).toBe(`0 cents off, ${aim} Hz, aiming for ${aim} Hz`);
    expect(turn()).toBeCloseTo(0, 0);
    expect(lit()).toBe(true);
  });

  it('opens at 432, where a note of 440 is not in tune', async () => {
    await listen();
    expect($<HTMLSelectElement>('a4').value).toBe('432');
    await play('A4', 0, 440);
    expect(text('detail')).toBe('32 cents high, 440.0 Hz, aiming for 432.0 Hz');
  });

  it('is in tune only after half a second within the tolerance', async () => {
    await listen();
    await play('A3', 0, 432, 400);
    expect(state()).toBe('live');
    expect(text('advice')).toBe('Hold it there');
    expect(lit()).toBe(false);
    await pass(200);
    expect(text('advice')).toBe('In tune');
  });

  it('asks for a note, keeps the last one dimmed for a while, then asks again', async () => {
    await listen();
    expect([state(), text('advice'), text('note')]).toEqual(['ready', 'Play a note', '']);
    await play('D3', -10);
    audio.sound = quiet();
    await pass(1000);
    expect([state(), text('note')]).toEqual(['held', 'D']);
    await pass(2500);
    expect([state(), text('advice'), text('note')]).toEqual(['ready', 'Play a note', '']);
  });

  it('names sharps, or flats when asked, and leaves out octave numbers when asked', async () => {
    await listen();
    await play('F#3', 0);
    expect([text('note'), text('accidental'), text('octave')]).toEqual(['F', '♯', '3']);
    await press('flats');
    await press('octaves');
    await pass(500);
    expect([text('note'), text('accidental'), text('octave')]).toEqual(['G', '♭', '']);
  });

  it('does not light the screen when that is switched off', async () => {
    await listen();
    await press('glow');
    await play('A3', 0);
    expect(text('advice')).toBe('In tune');
    expect(lit()).toBe(false);
  });

  it('tells screen readers what changed, at most once every second and a half', async () => {
    await listen();
    const said: { at: number; what: string }[] = [];
    new MutationObserver(() => {
      if (text('spoken')) said.push({ at: performance.now(), what: text('spoken')! });
    }).observe($('spoken'), { childList: true, characterData: true, subtree: true });

    for (const cents of [-20, 20, -20, 20, -20, 20]) await play('F#3', cents, 432, 700);
    await play('F#3', 0, 432, 5000);
    expect(said[0]!.what).toBe('F sharp 3, Raise the pitch');
    expect(said.at(-1)!.what).toBe('F sharp 3, In tune');
    expect(said.length).toBeGreaterThanOrEqual(3);
    expect(said.length).toBeLessThanOrEqual(6);
    said.slice(1).forEach(({ at }, i) => expect(at - said[i]!.at).toBeGreaterThanOrEqual(1500));
  });

  it('waits for the first window that is not empty', async () => {
    await listen();
    const { Tuner } = await import('../src/tuner');
    const update = vi.spyOn(Tuner.prototype, 'update');
    audio.sound = null;
    await pass(1000);
    expect(update).not.toHaveBeenCalled();
    audio.sound = quiet();
    await pass(100);
    expect(update).toHaveBeenCalled();
  });

  it('takes about 30 readings a second, and none when nothing is on', async () => {
    await listen();
    const { Tuner } = await import('../src/tuner');
    const update = vi.spyOn(Tuner.prototype, 'update');
    audio.sound = quiet();
    await pass(1000);
    expect(update.mock.calls.length).toBeGreaterThanOrEqual(25);
    expect(update.mock.calls.length).toBeLessThanOrEqual(32);

    await show(true);
    await pass(5000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('eases the line, or moves it at once with reduced motion', async () => {
    await listen();
    await play('A3', 40, 432, 40);
    const eased = turn();
    media.reduced = true;
    await pass(20);
    expect(Math.abs(eased)).toBeLessThan(20);
    expect(turn()).toBeCloseTo(-24, 0);
  });
});

describe('strings', () => {
  it('follows the string being played and marks it when it has settled', async () => {
    await listen();
    await choose('preset', 'guitar');
    expect($('stepper').hidden).toBe(true);
    expect(stringButtons().map((b) => b.textContent)).toEqual(['Auto', 'E2', 'A2', 'D3', 'G3', 'B3', 'E4']);
    await play('A2', -30);
    expect(text('advice')).toBe('Tighten the string');
    expect(stringButton('A2').classList.contains('active')).toBe(true);
    await play('A2', 30);
    expect(text('advice')).toBe('Loosen the string');
    await play('A2', 0);
    expect(stringButton('A2').textContent).toBe('A2, tuned');

    await choose('a4', '440');
    expect(stringButton('A2').textContent).toBe('A2');
  });

  it('takes the mark away when the string is clearly out for half a second, and gives it back', async () => {
    await listen();
    await choose('preset', 'guitar');
    const mark = () => stringButton('A2').textContent;
    await play('A2', 0, 432, 1500);
    expect(mark()).toBe('A2, tuned');

    await play('A2', 4.5, 432, 1500); // Out of tune, but not by more than 2 cents.
    expect([text('advice'), mark()]).toEqual(['Loosen the string', 'A2, tuned']);

    // The median of seven readings follows within 0.15 s.
    await play('A2', 8, 432, 480);
    expect([text('detail')!.slice(0, 6), mark()]).toEqual(['8 cent', 'A2, tuned']);
    await pass(220);
    expect(mark()).toBe('A2');

    await play('A2', 0);
    expect([text('advice'), mark()]).toEqual(['In tune', 'A2, tuned']);
    expect(audio.oscillators).toHaveLength(2); // One chime has two notes: it did not sound again.

    await play('D3', 8, 432, 1500);
    expect([text('note'), mark()]).toEqual(['D', 'A2, tuned']);
  });

  it('keeps the mark when the sound is more than a semitone away, most likely another string', async () => {
    await listen();
    await choose('preset', 'guitar');
    await play('D3', 0, 432, 1500);
    expect(stringButton('D3').textContent).toBe('D3, tuned');

    await play('D3', 180); // A slack E or G string, still nearest to D3.
    expect([text('note'), text('detail')!.slice(0, 8)]).toEqual(['D', '180 cent']);
    expect(stringButton('D3').textContent).toBe('D3, tuned');
  });

  it('does not count the time of a reference tone towards taking the mark away', async () => {
    await listen();
    await choose('preset', 'guitar');
    await play('A2', 0, 432, 1500);
    await play('A2', 8, 432, 400);
    await press('tone');
    await pass(1000);
    await press('tone');
    await pass(700); // Listening goes on 0.37 s after the tone.
    expect(text('advice')).toBe('Loosen the string');
    expect(stringButton('A2').textContent).toBe('A2, tuned');
    await pass(300);
    expect(stringButton('A2').textContent).toBe('A2');
  });

  it.each([false, true])('spells half step down with flats, setting %s', async (flats) => {
    await listen();
    if (flats) await press('flats');
    await choose('preset', 'guitar-half-down');
    const names = stringButtons().map((b) => b.textContent);
    expect(names).toEqual(['Auto', 'E♭2', 'A♭2', 'D♭3', 'G♭3', 'B♭3', 'E♭4']);
    await play('Ab2', -20, 432, 2000);
    expect([text('note'), text('accidental'), text('tone')]).toEqual(['A', '♭', 'Play A♭2']);
    expect(text('spoken')).toBe('A flat 2, Tighten the string');

    await choose('preset', 'chromatic');
    await play('Ab2', -20, 432, 2000);
    expect(text('note')! + text('accidental')).toBe(flats ? 'A♭' : 'G♯');
    expect(text('spoken')).toBe(`${flats ? 'A flat' : 'G sharp'} 2, Raise the pitch`);
  });

  it('forgets the marks when the tuning changes', async () => {
    await listen();
    await choose('preset', 'violin');
    await play('G3', 0);
    expect(stringButton('G3').textContent).toBe('G3, tuned');
    await choose('preset', 'mandolin');
    expect(stringButton('G3').textContent).toBe('G3');
  });

  it('stays on a string picked by hand until it is tapped again, or Auto is', async () => {
    await listen();
    await choose('preset', 'guitar');
    stringButton('E2').click();
    expect(stringButton('E2').getAttribute('aria-pressed')).toBe('true');
    expect(stringButton('Auto').getAttribute('aria-pressed')).toBe('false');
    await play('A2', 0);
    expect([text('note'), text('octave'), text('advice')]).toEqual(['E', '2', 'Loosen the string']);
    expect(text('detail')).toMatch(/^500 cents high/);

    stringButton('E2').click();
    expect(stringButton('Auto').getAttribute('aria-pressed')).toBe('true');
    await pass(500);
    expect(text('note')).toBe('A');

    stringButton('E2').click();
    stringButton('Auto').click();
    expect(stringButton('E2').getAttribute('aria-pressed')).toBe('false');
  });
});

describe('reference tone and chime', () => {
  it('pauses listening, so that the app does not tune to itself', async () => {
    await listen();
    await choose('preset', 'guitar');
    audio.sound = quiet();
    await pass(300);
    const { Tuner } = await import('../src/tuner');
    const update = vi.spyOn(Tuner.prototype, 'update');

    expect(text('tone')).toBe('Play E2');
    await press('tone');
    expect(state()).toBe('tone');
    expect(audio.sounding.map((o) => o.frequency.value)).toEqual([midiToFrequency(40, 432)]);
    await play('E2', 0, 432, 1000);
    expect(update).not.toHaveBeenCalled();
    expect(text('detail')).toBe('80.9 Hz, listening is paused');

    stringButton('D3').click();
    expect(audio.sounding[0]!.frequency.value).toBeCloseTo(midiToFrequency(50, 432), 6);
    await choose('a4', '434');
    expect(audio.sounding[0]!.frequency.value).toBeCloseTo(midiToFrequency(50, 434), 6);

    await press('tone');
    // The tone rings out for 0.2 s, and the window then still holds it for 0.17 s.
    await pass(340);
    expect(update).not.toHaveBeenCalled();
    expect(audio.sounding).toEqual([]);
    await pass(100);
    expect(update).toHaveBeenCalled();
  });

  it.each([
    [400, 'Hold it there'],
    [1500, 'In tune'],
  ])('counts nothing heard before it: %i ms of a note, then half a second anew', async (ms, before) => {
    await listen();
    await play('A3', 0, 432, ms);
    expect(text('advice')).toBe(before);
    await press('tone');
    await press('tone');
    // Listening goes on 0.37 s after the tone.
    await pass(420);
    expect([state(), text('advice'), lit()]).toEqual(['live', 'Hold it there', false]);
    await pass(400);
    expect(lit()).toBe(false);
    await pass(200);
    expect([text('advice'), lit()]).toEqual(['In tune', true]);
  });

  it('plays the picked string, else the one being tuned, else the first', async () => {
    await listen();
    await choose('preset', 'guitar');
    expect(text('tone')).toBe('Play E2');
    await play('G3', -10);
    expect(text('tone')).toBe('Play G3');
    expect(turn()).toBeCloseTo(6, 0);
    await press('tone');
    await pass(1000);
    expect([text('note'), text('advice'), turn()]).toEqual(['G', 'Reference tone', 0]);
    await press('tone');
    stringButton('B3').click();
    expect(text('tone')).toBe('Play B3');
  });

  it('plays the string of the last tone again, until another is heard', async () => {
    await listen();
    await choose('preset', 'guitar');
    await play('G3', -10);
    audio.sound = quiet();
    await press('tone');
    await press('tone');
    await pass(500);
    expect([audio.sounding, text('tone')]).toEqual([[], 'Play G3']);
    await press('tone');
    expect(audio.sounding.map((o) => o.frequency.value)).toEqual([midiToFrequency(parseNote('G3'), 432)]);

    await press('tone');
    await play('A2', 0, 432, 1500);
    expect(text('tone')).toBe('Play A2');
    audio.sound = quiet();
    await pass(3500);
    expect([state(), text('tone')]).toEqual(['ready', 'Play E2']);
  });

  it.each(['silent', 'sounding'])('starts at the first string of a shorter tuning, tone %s', async (tones) => {
    await open();
    await choose('preset', 'guitar-7');
    stringButtons().at(-1)!.click();
    await press('tone');
    expect(audio.sounding[0]!.frequency.value).toBeCloseTo(midiToFrequency(parseNote('E4'), 432), 6);
    if (tones === 'silent') await press('tone');

    await choose('preset', 'ukulele');
    expect(text('tone')).toBe(tones === 'silent' ? 'Play G4' : 'Stop tone');
    if (tones === 'silent') {
      await pass(300);
      await press('tone');
    }
    expect(audio.sounding.map((o) => o.frequency.value)).toEqual([midiToFrequency(parseNote('G4'), 432)]);
  });

  it('plays the note of the stepper, from C1 to C8, when chromatic', async () => {
    await open();
    expect(text('tone-note')).toBe('A4');
    await press('tone-up');
    await press('tone');
    expect(text('tone-note')).toBe('A♯4');
    expect(audio.sounding[0]!.frequency.value).toBeCloseTo(midiToFrequency(70, 432), 6);
    // Without the microphone the start button stays within reach.
    expect($('mic').hidden).toBe(false);
    for (let i = 0; i < 60; i++) $('tone-up').click();
    expect(text('tone-note')).toBe('C8');
    for (let i = 0; i < 100; i++) $('tone-down').click();
    expect(text('tone-note')).toBe('C1');
  });

  it('labels the stepper on screen, and once for screen readers', async () => {
    await open();
    const label = [...$('stepper').querySelectorAll('span')].find((s) => s.textContent === 'Reference tone')!;
    expect(label.getAttribute('aria-hidden')).toBe('true');
    expect($('stepper').getAttribute('aria-label')).toBe('Note of the reference tone');
  });

  it('chimes once in the reference in use, and the note that settled stays lit meanwhile', async () => {
    await listen('/?a4=434');
    const { Tuner } = await import('../src/tuner');
    const update = vi.spyOn(Tuner.prototype, 'update');
    await play('A3', 0, 434, 560);
    expect(audio.oscillators.map((o) => o.frequency.value)).toEqual([868, 1302]);
    const before = update.mock.calls.length;
    await pass(400);
    expect(update.mock.calls.length - before).toBeLessThanOrEqual(1);
    expect([state(), lit()]).toEqual(['live', true]);
    await pass(2000);
    expect(update.mock.calls.length - before).toBeGreaterThan(30);
    expect(audio.oscillators).toHaveLength(2);
    expect([state(), lit()]).toEqual(['live', true]);
  });

  it('does not chime when that is switched off', async () => {
    await listen();
    await press('chime');
    await play('A3', 0);
    expect(text('advice')).toBe('In tune');
    expect(audio.oscillators).toEqual([]);
  });
});

describe('microphone', () => {
  it('is asked for only on a press, without voice processing', async () => {
    await open();
    await pass(1000);
    expect([state(), audio.requests.length]).toEqual(['off', 0]);
    await press('mic-start');
    expect(audio.requests).toEqual([
      { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
    ]);
    expect($('mic').hidden).toBe(true);
    expect(document.activeElement).toBe($('tuner'));
  });

  it('starts by itself where the browser already allows it', async () => {
    audio.permission = 'granted';
    await open();
    expect(state()).toBe('ready');
  });

  it('shows the start button when sound is held back until a tap', async () => {
    audio.permission = 'granted';
    audio.mayRun = false;
    await open();
    await pass(600);
    expect([state(), $('mic').hidden, text('mic-start')]).toEqual(['off', false, 'Start listening']);
    audio.mayRun = true;
    await press('mic-start');
    expect(state()).toBe('ready');
    expect(audio.requests).toHaveLength(1);
  });

  it('offers to go on when the browser interrupts sound', async () => {
    await listen();
    audio.context!.become('interrupted');
    expect([state(), $('mic').hidden]).toEqual(['off', false]);
    await press('mic-start');
    expect(state()).toBe('ready');
  });

  it.each([
    ['NotAllowedError', /blocked/, /settings/],
    ['NotFoundError', /No microphone/, /Plug one in/],
    ['NotReadableError', /in use/, /Another app/],
    ['TypeError', /did not start/, /reload/],
  ])('explains %s and tries again', async (name, title, advice) => {
    audio.answer = name;
    await listen();
    expect(state()).toBe('problem');
    expect(text('mic-title')).toMatch(title);
    expect(text('mic-text')).toMatch(advice);
    expect(text('spoken')).toMatch(title);
    expect(text('mic-start')).toBe('Try again');
    audio.answer = 'allow';
    await press('mic-start');
    expect(state()).toBe('ready');
  });

  it('explains a page that is not on https', async () => {
    vi.stubGlobal('isSecureContext', false);
    define(navigator, 'mediaDevices', undefined);
    await listen();
    expect([state(), text('mic-title')]).toEqual(['problem', 'This address is not secure']);
  });

  it('explains a browser that is too old', async () => {
    define(navigator, 'mediaDevices', undefined);
    await listen();
    expect([state(), text('mic-title')]).toEqual(['problem', 'This browser is too old']);
    vi.stubGlobal('AudioContext', undefined);
    await open();
    await press('tone');
    expect([state(), text('mic-title')]).toEqual(['problem', 'This browser is too old']);
  });

  it('explains losing the microphone, and tries again', async () => {
    await listen();
    await play('A3', 0);
    audio.streams[0]!.track.unplug();
    await pass(0);
    expect([state(), text('mic-title'), text('note'), lit()]).toEqual([
      'problem',
      'The microphone went away',
      '',
      false,
    ]);
    audio.sound = null;
    await press('mic-start');
    expect(state()).toBe('ready');
  });

  it('takes a device that came back at another rate on the second try, and reads it right', async () => {
    await listen();
    await play('A3', 0, 432, 3000);
    expect(text('detail')).toMatch(/^0 cents off, 216\.0 Hz/);
    await press('tone');
    audio.streams[0]!.track.unplug();
    audio.rate = 44100;
    await pass(0);
    const old = audio.context!;

    await press('mic-start');
    expect([state(), text('mic-title')]).toEqual(['problem', 'The microphone did not start']);
    expect([old.state, audio.openStreams.length]).toEqual(['closed', 0]);

    await press('mic-start');
    expect(state()).toBe('ready');
    expect(audio.context!.sampleRate).toBe(44100);
    audio.sound = tone(midiToFrequency(parseNote('A3') - 0.12, 432), { sampleRate: 44100 });
    await pass(1000);
    const low = /^(\d+) cents low, (\S+) Hz, aiming for 216\.0 Hz$/;
    expect(text('detail')).toMatch(low);
    const [, cents, hz] = low.exec(text('detail')!)!;
    expect(Math.abs(Number(cents) - 12)).toBeLessThanOrEqual(1);
    expect(Math.abs(1200 * Math.log2(Number(hz) / 216) + 12)).toBeLessThan(1);
  });

  it('makes the tone anew for a device at another rate', async () => {
    await listen();
    await press('tone');
    audio.streams[0]!.track.unplug();
    audio.rate = 44100;
    const old = audio.context;
    await press('mic-start');
    await press('mic-start');
    expect(audio.context).not.toBe(old);
    const wave = vi.spyOn(audio.context!, 'createPeriodicWave');
    await press('tone');
    // A browser refuses a wave that another context made.
    expect(wave).toHaveBeenCalledOnce();
  });

  it('tells screen readers that it went away while a reference tone plays', async () => {
    await listen();
    await press('tone');
    await pass(2000);
    expect(text('spoken')).toBe('');
    audio.streams[0]!.track.unplug();
    await pass(0);
    expect([state(), text('advice'), $('mic').hidden]).toEqual(['tone', 'Reference tone', false]);
    expect(text('spoken')).toMatch(/^The microphone went away\. /);
  });

  it('says when the device mutes it, in place of asking for a note', async () => {
    await listen();
    audio.sound = quiet();
    await pass(100);
    const track = audio.streams[0]!.track;
    track.mute(true);
    expect([state(), text('advice')]).toEqual(['ready', 'The microphone is muted']);
    expect(text('detail')).toMatch(/^Your device has muted it/);
    expect(text('spoken')).toMatch(/^The microphone is muted\. /);
    await pass(100);
    expect(text('advice')).toBe('The microphone is muted');
    track.mute(false);
    expect([text('advice'), text('detail')]).toEqual(['Play a note', '']);
  });

  it('lets the line hang alone over the panel, until a tone has a note to show', async () => {
    await open();
    expect([state(), $('reading').hidden, $('mic').hidden]).toEqual(['off', true, false]);
    await press('tone');
    expect([state(), $('reading').hidden, $('mic').hidden]).toEqual(['tone', false, false]);
    await press('tone');
    expect($('reading').hidden).toBe(true);
    await press('mic-start');
    expect([$('reading').hidden, $('mic').hidden]).toEqual([false, true]);

    await play('A3', -30);
    expect(turn()).toBeCloseTo(18, 0);
    audio.context!.become('interrupted');
    await pass(2000);
    expect([$('reading').hidden, $('mic').hidden, turn()]).toEqual([true, false, 0]);
  });

  it('stops a microphone that is allowed after the page was hidden, and asks again when shown', async () => {
    audio.answer = 'wait';
    await listen();
    expect(state()).toBe('asking');
    await show(true);
    const late = audio.waiting[0]!.allow();
    await pass(0);
    expect(late.track.readyState).toBe('ended');
    expect(state()).toBe('off');
    audio.answer = 'allow';
    await show(false);
    expect(state()).toBe('ready');
    expect(audio.openStreams).toHaveLength(1);
  });

  it('keeps one microphone when the button is pressed twice, whichever answer comes first', async () => {
    audio.answer = 'wait';
    await listen();
    await press('mic-start');
    const second = audio.waiting[1]!.allow();
    await pass(0);
    const first = audio.waiting[0]!.allow();
    await pass(0);
    expect([first.track.readyState, second.track.readyState]).toEqual(['ended', 'live']);
    expect(state()).toBe('ready');
  });

  it('does not let an old refusal end a newer request', async () => {
    audio.answer = 'wait';
    await listen();
    await press('mic-start');
    audio.waiting[0]!.refuse('NotAllowedError');
    await pass(0);
    expect(state()).toBe('asking');
    audio.waiting[1]!.allow();
    await pass(0);
    expect(state()).toBe('ready');
  });

  it('is released with the tone when the page is hidden, and comes back when it is shown', async () => {
    await listen();
    await press('tone');
    await show(true);
    expect(audio.openStreams).toEqual([]);
    await pass(300);
    expect(audio.sounding).toEqual([]);
    await show(false);
    expect(audio.openStreams).toHaveLength(1);
    expect(state()).toBe('ready');
  });

  it('rests the sound while the page is hidden, once the tone has rung out', async () => {
    await listen();
    await press('tone');
    await show(true);
    await pass(200);
    expect([audio.context!.state, audio.sounding.length]).toEqual(['running', 0]);
    await pass(1000);
    expect(audio.context!.state).toBe('suspended');
    await show(false);
    expect([audio.context!.state, state()]).toEqual(['running', 'ready']);

    // A quick look away must not cut off what plays or listens after it.
    await show(true);
    await pass(100);
    await show(false);
    await pass(1000);
    expect([audio.context!.state, state()]).toEqual(['running', 'ready']);
  });

  it('leaves the sound at rest when shown again if it was not listening', async () => {
    await open();
    await press('tone');
    await show(true);
    await pass(1000);
    await show(false);
    await pass(1000);
    expect(audio.context!.state).toBe('suspended');
    await press('tone');
    expect([audio.context!.state, audio.sounding.length]).toEqual(['running', 1]);
  });

  it('stays off after hiding if it was off before', async () => {
    await open();
    await show(true);
    await show(false);
    expect(audio.requests).toEqual([]);
  });

  it('keeps the screen awake while listening, and copes with a refusal or a late answer', async () => {
    await listen();
    expect(locks.request).toHaveBeenCalledExactlyOnceWith('screen');
    await show(true);
    expect(locks.released).toBe(1);

    let answer!: (lock: { release: () => Promise<void> }) => void;
    locks.request.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await show(false);
    await show(true);
    answer({ release: async () => void locks.released++ });
    await pass(0);
    expect(locks.released).toBe(2);

    // Not a spy: those handle the rejection themselves, and an unhandled one must fail the run.
    define(navigator, 'wakeLock', { request: () => Promise.reject(new DOMException('', 'NotAllowedError')) });
    await show(false);
    expect(state()).toBe('ready');
    define(navigator, 'wakeLock', undefined);
    await listen();
    expect(state()).toBe('ready');
  });
});

describe('settings', () => {
  it('lists every pitch from 400 to 480, with the common ones first', async () => {
    await open();
    const [common, all] = [...$('a4').querySelectorAll('optgroup')].map((group) =>
      [...group.querySelectorAll('option')].map((option) => Number(option.value)),
    );
    expect(common).toEqual([415, 432, 434, 440, 442]);
    expect(all).toEqual(Array.from({ length: 81 }, (_, i) => 400 + i));
    expect($<HTMLSelectElement>('preset').options).toHaveLength(PRESETS.length);
  });

  it('go through every pitch with the arrow keys on the closed list', async () => {
    await open('/?a4=430');
    const list = $<HTMLSelectElement>('a4');
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      // What a browser does for the down arrow.
      const next = list.selectedIndex + 1;
      list.selectedIndex = next;
      list.dispatchEvent(new Event('change', { bubbles: true }));
      await pass(0);
      expect(list.selectedIndex).toBe(next);
      seen.push(list.value);
    }
    expect(seen).toEqual(['431', '432', '433', '434', '435', '436']);
    expect(saved().a4).toBe(436);
  });

  it('survive a reload', async () => {
    await open();
    await choose('a4', '434');
    await choose('preset', 'ukulele');
    await choose('tolerance', '5');
    await choose('theme', 'dark');
    for (const id of ['octaves', 'flats', 'chime', 'glow']) await press(id);
    const expected = {
      a4: 434,
      preset: 'ukulele',
      tolerance: 5,
      theme: 'dark',
      octaves: false,
      flats: true,
      chime: false,
      glow: false,
    };
    expect(saved()).toEqual(expected);

    await open();
    for (const [id, value] of Object.entries(expected)) {
      const field = $(id) as HTMLSelectElement | HTMLInputElement;
      const shown = 'checked' in field ? field.checked : field.value;
      expect([id, String(shown)]).toEqual([id, String(value)]);
    }
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(stringButtons()).toHaveLength(5);
  });

  it('take the pitch from the address before the saved one, until another is chosen', async () => {
    localStorage.setItem('plumb.settings', '{"a4":440}');
    await open('/?a4=434');
    expect($<HTMLSelectElement>('a4').value).toBe('434');
    await choose('a4', '442');
    expect(location.search).toBe('');
    await open(location.pathname + location.search);
    expect($<HTMLSelectElement>('a4').value).toBe('442');
  });

  it.each([
    ['/', 'not json', '432'],
    ['/', '{"a4":"<b>","preset":"x","tolerance":99,"theme":7,"chime":"no"}', '432'],
    ['/', 'null', '432'],
    ['/?a4=', '{"a4":440}', '440'],
    ['/?a4=<img src=x>', '{"a4":440}', '440'],
    ['/?a4=9999', '{}', '480'],
    ['/?a4=433.6', '{}', '434'],
  ])('cope with %s and %s', async (address, stored, a4) => {
    localStorage.setItem('plumb.settings', stored);
    await open(address);
    expect($<HTMLSelectElement>('a4').value).toBe(a4);
    expect($<HTMLSelectElement>('preset').value).toBe('chromatic');
    expect($<HTMLSelectElement>('tolerance').value).toBe('3');
    expect(document.querySelector('img')).toBeNull();
  });

  it('work without storage', async () => {
    const blocked = () => {
      throw new DOMException('', 'SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
    await open();
    await choose('a4', '440');
    expect($<HTMLSelectElement>('a4').value).toBe('440');
  });

  it('use the tolerance that was picked', async () => {
    await listen();
    await play('A3', 4);
    expect(text('advice')).toBe('Lower the pitch');
    await choose('tolerance', '5');
    await pass(1000);
    expect(text('advice')).toBe('In tune');
  });
});

describe('access', () => {
  it('gives every control a name', async () => {
    await open();
    await choose('preset', 'guitar-half-down');
    const nameless = [...document.querySelectorAll<HTMLElement>('button, select, input')].filter((control) => {
      const label = [...((control as HTMLInputElement).labels ?? [])]
        .flatMap((l) => [...l.childNodes])
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join('');
      const own = control.tagName === 'BUTTON' ? control.textContent : '';
      return !/\w/.test(control.getAttribute('aria-label') ?? label + own);
    });
    expect(nameless.map((control) => control.id)).toEqual([]);
    for (const group of document.querySelectorAll('[role=group]')) {
      expect(group.getAttribute('aria-label')).toBeTruthy();
    }
  });

  it('keeps the octave in the name of a string when octave numbers are off', async () => {
    await open();
    await choose('preset', 'guitar');
    await press('octaves');
    expect(stringButton('E2').querySelector('.visually-hidden')!.textContent).toBe('2');
  });

  it.each(['Done', 'Escape'])('moves focus into the settings sheet, and back with %s', async (way) => {
    await open();
    const sheet = $('settings');
    await press('open-settings');
    expect(sheet.classList.contains('open')).toBe(true);
    expect([sheet.getAttribute('role'), sheet.getAttribute('aria-modal')]).toEqual(['dialog', 'true']);
    expect($('open-settings').getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe($('close-settings'));
    expect($('page').hasAttribute('inert')).toBe(true);
    expect($('page').contains(sheet)).toBe(false);

    if (way === 'Done') await press('close-settings');
    else document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sheet.classList.contains('open')).toBe(false);
    expect(sheet.hasAttribute('role')).toBe(false);
    expect($('page').hasAttribute('inert')).toBe(false);
    expect($('open-settings').getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe($('open-settings'));
  });

  it('frees the page when the window grows while the sheet is open', async () => {
    await open();
    await press('open-settings');
    media.wide = true;
    queries.find(({ query }) => query.includes('min-width'))!.list.dispatchEvent(new Event('change'));
    expect($('page').hasAttribute('inert')).toBe(false);
    expect($('settings').hasAttribute('role')).toBe(false);
    expect(document.activeElement).toBe($('tuner'));
  });
});

describe('install and update', () => {
  it('says how to install, and offers the dialog where there is one', async () => {
    await open();
    expect($('install').hidden).toBe(true);
    expect(text('install-text')).toMatch(/iPhone and iPad.*Share.*Add to Home Screen.*computer.*browser’s own menu/);
    const prompt = vi.fn(async () => {});
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), { prompt }));
    expect($('install').hidden).toBe(false);
    await press('install');
    expect(prompt).toHaveBeenCalledOnce();
    expect($('install').hidden).toBe(true);
    expect(document.activeElement).toBe($('install-text'));
  });

  it('shows the update bar when a new version waits, and Reload switches to it', async () => {
    vi.stubEnv('PROD', true);
    const waiting = { postMessage: vi.fn() };
    const registration = Object.assign(new EventTarget(), { waiting, active: {}, installing: null });
    define(navigator, 'serviceWorker', Object.assign(new EventTarget(), { register: async () => registration }));
    await open();
    expect($('update').hidden).toBe(false);
    await press('reload');
    expect(waiting.postMessage).toHaveBeenCalledOnce();
  });
});
