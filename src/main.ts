import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-700.css';
import './style.css';
import { AudioEngine, MicError, type MicProblem } from './audio';
import { Dial } from './dial';
import { A4_MAX, A4_MIDI, A4_MIN, midiToFrequency, noteName, parseNote, type NoteName } from './notes';
import { PitchDetector } from './pitch';
import { findPreset, PRESETS } from './presets';
import { setupPwa } from './pwa';
import { loadSettings, saveSettings, TOLERANCES, type Settings } from './settings';
import { CLEARLY_OUT, Tuner, type TunerView } from './tuner';

const COMMON_A4 = [415, 432, 434, 440, 442];
const TONE_LOWEST = parseNote('C1');
const TONE_HIGHEST = parseNote('C8');
const READ_MS = 32; // about 30 readings a second
const SPEAK_MS = 1500;
const OTHER_STRING = 100; // cents: further off is most likely another string, and leaves the mark
const UNMARK_MS = 500; // clearly out of tune for this long takes a string's mark away

interface Panel {
  title: string;
  text: string;
  button: string;
}

const PANELS: Record<MicProblem | 'lost' | 'off' | 'asking' | 'paused', Panel> = {
  off: {
    title: 'Let Plumb hear your instrument',
    text: 'The sound is analysed on this device and never recorded or sent anywhere.',
    button: 'Turn on microphone',
  },
  asking: {
    title: 'Waiting for the microphone',
    text: 'Choose Allow when your browser asks. If it does not ask, press the button.',
    button: 'Ask again',
  },
  paused: {
    title: 'Ready to listen',
    text: 'Your browser holds sound back until you tap.',
    button: 'Start listening',
  },
  denied: {
    title: 'The microphone is blocked',
    text: 'Open your browser’s settings for this site, often the icon beside the address. Allow the microphone there, then try again.',
    button: 'Try again',
  },
  missing: {
    title: 'No microphone found',
    text: 'Plug one in or switch it on, then try again.',
    button: 'Try again',
  },
  busy: {
    title: 'The microphone is in use',
    text: 'Another app or tab is using it. End the call or recording there, then try again.',
    button: 'Try again',
  },
  insecure: {
    title: 'This address is not secure',
    text: 'Browsers share the microphone only with pages on https. Open Plumb at an address that starts with https, then try again.',
    button: 'Try again',
  },
  unsupported: {
    title: 'This browser is too old',
    text: 'Update it, or open Plumb in a current Chrome, Edge, Firefox or Safari.',
    button: 'Try again',
  },
  failed: {
    title: 'The microphone did not start',
    text: 'Try again. If that does not help, reload the page or pick another microphone in your device’s settings.',
    button: 'Try again',
  },
  lost: {
    title: 'The microphone went away',
    text: 'It was unplugged, or another app took it. Check it, then try again.',
    button: 'Try again',
  },
};

const MUTED = {
  advice: 'The microphone is muted',
  detail: 'Your device has muted it. Unmute it to tune.',
};

const root = document.documentElement;
const page = byId('page');
const tunerArea = byId('tuner');
const micButton = byId('mic-start');
const stringsRow = byId('strings');
const toneButton = byId('tone');
const presetSelect = byId<HTMLSelectElement>('preset');
const a4Select = byId<HTMLSelectElement>('a4');
const toleranceSelect = byId<HTMLSelectElement>('tolerance');
const themeSelect = byId<HTMLSelectElement>('theme');
const settingsPanel = byId('settings');
const openButton = byId('open-settings');
const closeButton = byId('close-settings');

const wide = matchMedia('(min-width: 960px)');
const darkDevice = matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const settings = loadSettings();
const audio = new AudioEngine();
const dial = new Dial({
  line: byId<SVGGElement>('line'),
  ticks: byId<SVGGElement>('ticks'),
  zone: byId<SVGPathElement>('zone'),
  trace: byId<SVGPathElement>('trace'),
});

/** Listening, or about to again once the page is shown. */
let wanted = false;
let asking = false;
let problem: MicProblem | 'lost' | null = null;

let tuning = findPreset(settings.preset);
let strings = tuning.strings;
let picked: number | null = null;
const done = new Set<number>();
/** Which string is clearly out of tune, and since when. */
let astray: { string: number; since: number } | null = null;
let stepperNote = A4_MIDI;
/** The note of the reference tone that sounds, or sounded last. */
let toneNote = A4_MIDI;
/** The string of that tone, until a string is heard or the tuning changes. */
let toneString: number | null = null;

const tuner = new Tuner(tunerOptions());
let detector: PitchDetector | null = null;
let detectorRate = 0;
/** Null until the microphone has given something to judge. */
let view: TunerView | null = null;

let frame = 0;
let lastFrame = 0;
let lastRead = -Infinity;
let speakTimer = 0;
let toSay = '';
let screenLock: Promise<WakeLockSentinel | null> | null = null;

const SWITCHES = ['octaves', 'flats', 'chime', 'glow'] as const;

fillSelects();
buildStrings();
applySettings();
render();

// ---- Microphone ----

micButton.addEventListener('click', () => void listen());
audio.onMicLost = () => fail('lost');
audio.onChange = () => render();
void listenIfAllowed();

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (wanted) void listen();
    return;
  }
  audio.sleep();
  asking = false;
  forgetNote();
  render();
});

/** Without a tap, but only where the browser does not have to ask. */
async function listenIfAllowed(): Promise<void> {
  try {
    // Not in TypeScript's list, and refused by some browsers.
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    if (status.state !== 'granted' || wanted || problem) return;
  } catch {
    return;
  }
  wanted = true;
  if (!document.hidden) void listen();
}

async function listen(): Promise<void> {
  wanted = true;
  problem = null;
  asking = !audio.listening;
  render();
  try {
    // When false, a hidden page, a lost microphone or another press has taken over.
    if (!(await audio.startMic())) return;
  } catch (error) {
    fail(error instanceof MicError ? error.problem : 'failed');
    return;
  }
  asking = false;
  render();
}

function fail(what: MicProblem | 'lost'): void {
  wanted = false;
  asking = false;
  problem = what;
  forgetNote();
  render();
}

// ---- Listening ----

function wakeLoop(): void {
  if (frame) return;
  lastFrame = performance.now();
  frame = requestAnimationFrame(step);
}

function step(now: number): void {
  if (now - lastRead >= READ_MS) {
    lastRead = now;
    hear(now);
  }
  // A reference tone is not a reading, and the panel comes without one: the line then hangs straight.
  const shown = audio.playing || currentPanel() || view?.state === 'idle' ? null : view;
  const cents = shown?.cents ?? null;
  const live = shown?.state === 'live';
  dial.draw(cents, live, now, Math.max(0, now - lastFrame), reducedMotion.matches);
  lastFrame = now;
  const moving = (audio.listening && audio.running) || !dial.atRest;
  frame = moving ? requestAnimationFrame(step) : 0;
}

function hear(now: number): void {
  // Null while our own tone or chime sounds: the last view then stays as it is.
  const samples = audio.read();
  if (!samples) return;
  if (!detector || detectorRate !== audio.sampleRate) {
    detectorRate = audio.sampleRate;
    detector = new PitchDetector(detectorRate);
  }

  const before = view?.target ?? null;
  view = tuner.update(detector.detect(samples), now);
  if (view.target !== null && view.target !== before) dial.clearTrace();
  if (view.stringIndex !== null) toneString = null;
  markString(view, now);
  if (view.justSettled && settings.chime) audio.chime(settings.a4);
  render();
}

/** Marks a string that is in tune, and takes the mark away once it is clearly not. */
function markString({ state, stringIndex, cents, inTune }: TunerView, now: number): void {
  const off = Math.abs(cents);
  const out = state === 'live' && off > settings.tolerance + CLEARLY_OUT && off <= OTHER_STRING;
  if (stringIndex === null || !out) {
    astray = null;
    if (stringIndex !== null && state === 'live' && inTune) done.add(stringIndex);
    return;
  }
  if (astray?.string !== stringIndex) astray = { string: stringIndex, since: now };
  if (now - astray.since >= UNMARK_MS) done.delete(stringIndex);
}

function tunerOptions() {
  return { a4: settings.a4, strings, lockedString: picked, tolerance: settings.tolerance };
}

/** Starts afresh, for a changed goal. */
function retune(): void {
  tuner.configure(tunerOptions());
  view = null;
  astray = null;
  dial.clearTrace();
}

function forgetNote(): void {
  tuner.reset();
  view = null;
  astray = null;
  dial.clearTrace();
}

// ---- Strings, tuning, reference tone ----

presetSelect.addEventListener('change', () => {
  settings.preset = presetSelect.value;
  tuning = findPreset(settings.preset);
  strings = tuning.strings;
  picked = null;
  toneString = null; // The new tuning may have fewer strings.
  done.clear();
  buildStrings();
  retune();
  moveTone(nextToneNote());
  settingsChanged();
});

a4Select.addEventListener('change', () => {
  settings.a4 = Number(a4Select.value);
  done.clear();
  retune();
  moveTone(toneNote);
  // The address must not bring back its own reference on the next load.
  const address = new URL(location.href);
  address.searchParams.delete('a4');
  history.replaceState(history.state, '', address);
  settingsChanged();
});

byId('tone-down').addEventListener('click', () => stepTone(-1));
byId('tone-up').addEventListener('click', () => stepTone(1));

toneButton.addEventListener('click', () => {
  if (audio.playing) audio.stopTone();
  else playTone(nextToneNote());
  render();
});

function pickString(index: number | null): void {
  picked = index === picked ? null : index;
  retune();
  if (picked !== null) moveTone(strings[picked]!);
  render();
}

function stepTone(by: number): void {
  stepperNote = Math.min(TONE_HIGHEST, Math.max(TONE_LOWEST, stepperNote + by));
  moveTone(stepperNote);
  render();
}

/** What the tone button would play now. */
function nextToneNote(): number {
  if (strings.length === 0) return stepperNote;
  return strings[picked ?? view?.stringIndex ?? toneString ?? 0]!;
}

function moveTone(note: number): void {
  if (audio.playing) playTone(note);
}

function playTone(note: number): void {
  toneNote = note;
  toneString = picked ?? view?.stringIndex ?? toneString;
  forgetNote(); // What was heard before the tone does not count after it.
  try {
    audio.playTone(midiToFrequency(note, settings.a4));
  } catch (error) {
    fail(error instanceof MicError ? error.problem : 'failed');
  }
}

// ---- Settings ----

for (const name of SWITCHES) {
  const box = byId<HTMLInputElement>(name);
  box.addEventListener('change', () => {
    settings[name] = box.checked;
    if (name === 'octaves' || name === 'flats') buildStrings();
    settingsChanged();
  });
}
toleranceSelect.addEventListener('change', () => {
  settings.tolerance = Number(toleranceSelect.value);
  retune();
  settingsChanged();
});
themeSelect.addEventListener('change', () => {
  settings.theme = themeSelect.value as Settings['theme'];
  settingsChanged();
});
darkDevice.addEventListener('change', () => paintBrowser());

openButton.addEventListener('click', openSheet);
closeButton.addEventListener('click', closeSheet);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeSheet();
});
wide.addEventListener('change', closeSheet);

function settingsChanged(): void {
  saveSettings(settings);
  applySettings();
  render();
}

function applySettings(): void {
  presetSelect.value = settings.preset;
  // The common pitches are in the list twice. Setting one jumps to the first, away from the arrow keys.
  if (a4Select.value !== String(settings.a4)) a4Select.value = String(settings.a4);
  toleranceSelect.value = String(settings.tolerance);
  themeSelect.value = settings.theme;
  for (const name of SWITCHES) byId<HTMLInputElement>(name).checked = settings[name];
  root.dataset.theme = settings.theme;
  dial.setTolerance(settings.tolerance);
  paintBrowser();
}

/** Under 960 px the settings are a sheet over the page. From there they are a column, always open. */
function openSheet(): void {
  settingsPanel.classList.add('open');
  settingsPanel.setAttribute('role', 'dialog');
  settingsPanel.setAttribute('aria-modal', 'true');
  openButton.setAttribute('aria-expanded', 'true');
  page.toggleAttribute('inert', true);
  closeButton.focus();
}

function closeSheet(): void {
  if (!settingsPanel.classList.contains('open')) return;
  settingsPanel.classList.remove('open');
  settingsPanel.removeAttribute('role');
  settingsPanel.removeAttribute('aria-modal');
  openButton.setAttribute('aria-expanded', 'false');
  page.toggleAttribute('inert', false);
  // The Settings button is gone from the wide layout.
  (wide.matches ? tunerArea : openButton).focus();
}

// ---- Updates and install ----

const installButton = byId('install');
const installText = byId('install-text');
showInstall(null);
setupPwa({
  onUpdate(apply) {
    byId('update').hidden = false;
    byId('reload').onclick = apply;
  },
  onInstallable: showInstall,
});

function showInstall(install: (() => void) | null): void {
  const hadFocus = document.activeElement === installButton;
  installButton.hidden = install === null;
  installButton.onclick = install;
  if (install) {
    installText.textContent = 'Plumb then opens in its own window, also without a connection.';
  } else if (matchMedia('(display-mode: standalone)').matches) {
    installText.textContent = 'Plumb is installed. It also works without a connection.';
  } else {
    installText.textContent =
      'On iPhone and iPad, tap Share, then Add to Home Screen. On a computer or an Android phone, ' +
      'look for Install in the browser’s own menu. Plumb then also works without a connection.';
  }
  if (hadFocus && install === null) installText.focus();
}

// ---- What the screen shows ----

function render(): void {
  const panel = currentPanel();
  const heard = view && view.state !== 'idle' ? view : null;
  const inTune = heard !== null && heard.inTune && !panel && !audio.playing;

  tunerArea.dataset.state = currentState(panel);
  const light = inTune && settings.glow;
  if (root.classList.contains('true') !== light) {
    root.classList.toggle('true', light);
    paintBrowser();
  }
  renderPanel(panel);
  byId('reading').hidden = panel !== null && !audio.playing;

  // Spoken over a tone too: the microphone can go away while one sounds.
  const trouble = panel && (problem || panel === PANELS.paused) ? `${panel.title}. ${panel.text}` : '';
  if (audio.playing) {
    const frequency = midiToFrequency(toneNote, settings.a4).toFixed(1);
    showReading(toneNote, 'Reference tone', `${frequency} Hz${audio.listening ? ', listening is paused' : ''}`);
    say(trouble);
  } else if (panel) {
    showReading(null, '', '');
    say(trouble);
  } else if (!heard && audio.muted) {
    showReading(null, MUTED.advice, MUTED.detail);
    say(`${MUTED.advice}. ${MUTED.detail}`);
  } else if (!heard) {
    showReading(null, 'Play a note', '');
    say('');
  } else {
    const advice = adviceFor(heard);
    showReading(heard.target, advice, detailFor(heard));
    say(`${spokenName(heard.target!)}, ${advice}`);
  }

  renderStrings(heard);
  setText('tone-note', fullName(stepperNote));
  setText('tone', audio.playing ? 'Stop tone' : `Play ${fullName(nextToneNote())}`);
  toneButton.classList.toggle('on', audio.playing);

  keepAwake(audio.listening && audio.running);
  if (audio.listening || !dial.atRest) wakeLoop();
}

function currentPanel(): Panel | null {
  if (problem) return PANELS[problem];
  if (asking) return PANELS.asking;
  if (!audio.listening) return PANELS.off;
  return audio.running ? null : PANELS.paused;
}

function currentState(panel: Panel | null): string {
  if (audio.playing) return 'tone';
  if (problem) return 'problem';
  if (asking) return 'asking';
  if (panel) return 'off';
  return !view || view.state === 'idle' ? 'ready' : view.state;
}

function renderPanel(panel: Panel | null): void {
  const area = byId('mic');
  if (panel) {
    setText('mic-title', panel.title);
    setText('mic-text', panel.text);
    setText('mic-start', panel.button);
  } else if (area.contains(document.activeElement)) {
    // The button is about to go, and focus must not be lost with it.
    tunerArea.focus({ preventScroll: true });
  }
  area.hidden = panel === null;
}

function showReading(note: number | null, advice: string, detail: string): void {
  const { name, octave } = note === null ? { name: '', octave: '' } : nameOf(note);
  setText('note', name.slice(0, 1));
  setText('accidental', name.slice(1));
  setText('octave', settings.octaves ? String(octave) : '');
  setText('advice', advice);
  setText('detail', detail);
}

function adviceFor({ inTune, cents }: TunerView): string {
  if (inTune) return 'In tune';
  // Close enough already: it only has to last for half a second.
  if (Math.abs(cents) <= settings.tolerance) return 'Hold it there';
  if (strings.length === 0) return cents < 0 ? 'Raise the pitch' : 'Lower the pitch';
  return cents < 0 ? 'Tighten the string' : 'Loosen the string';
}

function detailFor({ cents, frequency, targetFrequency }: TunerView): string {
  const off = Math.abs(Math.round(cents));
  const side = off === 0 ? 'off' : cents < 0 ? 'low' : 'high';
  const distance = `${off} ${off === 1 ? 'cent' : 'cents'} ${side}`;
  return `${distance}, ${frequency.toFixed(1)} Hz, aiming for ${targetFrequency.toFixed(1)} Hz`;
}

function buildStrings(): void {
  const button = (index: number | null, ...label: Node[]) => {
    const face = element('span', 'face', ...label, element('span', 'visually-hidden'));
    const made = element('button', '', face);
    made.type = 'button';
    made.addEventListener('click', () => pickString(index));
    return made;
  };
  stringsRow.replaceChildren(
    button(null, new Text('Auto')),
    ...strings.map((note, index) => {
      const { name, octave } = nameOf(note);
      return button(
        index,
        new Text(name.slice(0, 1)),
        element('span', 'accidental', new Text(name.slice(1))),
        // Two strings can share a letter, so screen readers always hear the octave.
        element('span', settings.octaves ? 'octave' : 'visually-hidden', new Text(String(octave))),
      );
    }),
  );
  stringsRow.hidden = strings.length === 0;
  byId('stepper').hidden = strings.length > 0;
}

function renderStrings(heard: TunerView | null): void {
  [...stringsRow.children].forEach((button, position) => {
    const index = position === 0 ? null : position - 1;
    button.setAttribute('aria-pressed', String(index === picked));
    button.classList.toggle('active', index !== null && index === heard?.stringIndex);
    const settled = index !== null && done.has(index);
    button.classList.toggle('done', settled);
    const note = button.querySelector('.face > :last-child')!;
    const text = settled ? ', tuned' : '';
    if (note.textContent !== text) note.textContent = text;
  });
}

function fillSelects(): void {
  presetSelect.append(...PRESETS.map((p) => new Option(`${p.instrument}, ${p.tuning}`, p.id)));
  toleranceSelect.append(...TOLERANCES.map((cents) => new Option(`${cents} cents`, String(cents))));
  const group = (label: string, values: number[]) => {
    const made = document.createElement('optgroup');
    made.label = label;
    made.append(...values.map((hz) => new Option(`${hz} Hz`, String(hz))));
    return made;
  };
  const all = Array.from({ length: A4_MAX - A4_MIN + 1 }, (_, i) => A4_MIN + i);
  a4Select.append(group('Common', COMMON_A4), group('All', all));
}

// ---- Small helpers ----

/** Gives the browser's own bars the colour of the ground. */
function paintBrowser(): void {
  const ground = getComputedStyle(root).getPropertyValue('--ground').trim();
  if (ground) document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = ground;
}

/** Tells screen readers, but never two things within a second and a half. */
function say(text: string): void {
  toSay = text;
  if (speakTimer || byId('spoken').textContent === text) return;
  setText('spoken', text);
  if (!text) return;
  speakTimer = window.setTimeout(() => {
    speakTimer = 0;
    say(toSay);
  }, SPEAK_MS);
}

/** Keeps the screen on. Browsers may lack this or refuse it, and it may answer late. */
function keepAwake(on: boolean): void {
  if (on === (screenLock !== null)) return;
  if (on) {
    const lock = (navigator.wakeLock as WakeLock | undefined)?.request('screen');
    screenLock = Promise.resolve(lock ?? null).catch(() => null);
  } else {
    void screenLock!.then((lock) => lock?.release()).catch(() => {});
    screenLock = null;
  }
}

/** Some tunings are always spelled with flats. For the others the setting decides. */
function nameOf(note: number): NoteName {
  return noteName(note, tuning.flats || settings.flats);
}

function fullName(note: number): string {
  const { name, octave } = nameOf(note);
  return `${name}${octave}`;
}

function spokenName(note: number): string {
  const { name, octave } = nameOf(note);
  const words = name.replace('♯', ' sharp').replace('♭', ' flat');
  return settings.octaves ? `${words} ${octave}` : words;
}

function setText(id: string, text: string): void {
  const target = byId(id);
  if (target.textContent !== text) target.textContent = text;
}

function byId<T extends Element = HTMLElement>(id: string): T {
  return document.getElementById(id) as unknown as T;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: Node[]
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  made.append(...children);
  return made;
}
