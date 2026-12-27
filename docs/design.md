# Plumb: design

Ground truth for behaviour, look and accuracy. Code and tests follow this file.

## What it is

Plumb is an installable web app that tunes instruments by microphone. It opens with A4 = 432 Hz
and takes any whole reference from 400 to 480 Hz, with 432, 434, 440, 442 and 415 one step away.
It works offline after the first visit. Sound is analysed on the device: nothing is recorded,
stored or sent.

The name comes from the plumb line, a weight on a cord that shows true vertical. The app shows a
plumb line that leans left when a note is flat, right when it is sharp, and hangs straight when it
is in tune. The name, artwork, words and code are original. Nothing is taken from another tuner.

## Sound and notes

- Equal temperament, every frequency computed from the chosen A4: `a4 * 2^((midi - 69) / 12)`.
- Detection: normalised square difference function through an FFT, first peak within 93% of the
  best, then sharpened at 2, 4, 8... periods. The window is the power of two at or above 0.15 s,
  so it holds five periods of a low B on a bass.
- Accuracy targets, for one window of a synthetic tone, at A4 = 432, 434 and 440, detuned by up to
  40 cents, over every open string of every preset: 0.5 cent for a clean string tone, 1 cent for
  a tone that fades fast, has almost no fundamental, or comes from a 16 kHz headset, and 3 cents
  with noise 20 dB below. The smoothed reading on noisy bass strings stays within 2 cents.
- The microphone is asked for without echo cancellation, noise suppression or automatic gain.

## Following a note

- A reading counts when clarity is at least 0.9 and it is louder than the room: at least 0.0006
  RMS, and 2.5 times the running noise floor to start or 1.4 times to continue. The floor drops at
  once in a quieter moment and rises by time, not by call: doubling takes at least 20 seconds, and
  it holds still while a note sounds, so a long bowed or blown note is never lost.
- The shown pitch is the median of the last seven readings. A reading more than 0.8 semitone away
  is a slip until three in a row agree, and then it is a new note.
- Chromatic: the target is the nearest note, and moves on only past 60 cents.
- With strings: the nearest string, or the one picked by hand. Within one unbroken note (no gap over
  250 ms) the current
  string is kept until another is 0.3 semitone closer, and a new note starts fresh.
- In tune: within the tolerance (2, 3 or 5 cents, default 3) for half a second. It ends when
  the reading has been outside the tolerance for a quarter of a second, or at once when it is more
  than 2 cents outside. The chime sounds once per note and
  target, however often the note comes and goes.
- After a note fades it stays on screen, dimmed, for 2.5 seconds.

## Tunings

Chromatic; guitar standard, drop D, half step down, open G, DADGAD; 7-string guitar; 4 and
5-string bass; ukulele; mandolin; 5-string banjo; violin; viola; cello.
A tuning that players spell with flats, such as half step down, shows flats whatever the setting.

## Screen

States of `#tuner[data-state]`: `off`, `asking`, `problem`, `ready` (listening, nothing heard),
`live`, `held`, `tone`. The class `true` on `<html>` marks "in tune" and lights the screen.

- **Reading**: the note very large (about 9rem on a phone) with accidental and octave beside it;
  under it plain advice ("Tighten the string", "Loosen the string", or for chromatic "Raise the
  pitch", "Lower the pitch", then "In tune"); under that a detail line such as
  "12 cents low, 158.3 Hz, aiming for 159.4 Hz". With nothing heard: "Play a note".
- **Plumb line**: an SVG. 50 cents is 30 degrees. A band marks the tolerance. A chalk trace of
  the last three seconds rises behind the weight.
- **Strings**: "Auto" and one button per string. Tapping a string stays on it, and tapping it
  again or tapping Auto goes back. A string that has settled in tune is marked as tuned, in text for
  screen readers too. The mark means "done", not "in tune now". It goes when that string is heard
  more than 2 cents outside the tolerance but within a semitone of its note for half a second
  (further off is most likely another string), and all marks go when the tuning or A4 changes.
- **Chromatic**: a stepper, visibly labelled "Reference tone", picks the note of the reference tone (default A4, from C1 to C8).
- **Dials**: native selects for tuning and A4 pitch, and a button that plays the reference tone of
  the picked string, else the string being tuned, else the string of the last tone, else the
  first; in chromatic the stepper's note.
  While a tone or the chime sounds, listening pauses so the app never tunes to itself.
- **Settings**: tolerance, octave numbers, flats, chime, light-up, theme (device, light, dark), how
  to tune, how to install. A full-height sheet under 960 px wide, opened by a button, closed by
  Done or Escape, with focus moved in and back. From 960 px it is a fixed right-hand column, always
  open, and the Settings and Done buttons are gone.
- **Microphone states**, each with a next step: not asked yet, asking, denied (how to allow it in
  the browser's site settings, then Try again), no microphone, in use by another app, page not on
  https, browser too old, and lost while listening.
- Start: if the browser already grants the microphone, listen at once. If audio is held back until
  a tap, show the start button. Hiding the page stops the microphone and any tone. Showing it again
  starts listening if it was listening before. The screen stays awake while listening, where the
  browser allows.
- Settings are saved in `localStorage` under `plumb.settings`. `?a4=434` in the address wins over
  the saved reference.

## Look

The ground is one flat field of chalk blue. When a note is in tune the field flips to near white
with blue ink, so the answer can be seen from across a room and does not rely on hue.

Before the microphone is on, or when it has a problem, there is no reading: the plumb line hangs
straight in the upper part of the screen and the panel with the next step stands below it.

| Token | Light | Light, in tune | Dark | Dark, in tune |
|-------|-------|----------------|------|---------------|
| `--ground` | `#2450d6` | `#f4f7ff` | `#0b1026` | `#2450d6` |
| `--ink` | `#ffffff` | `#1a3aa8` | `#dfe6ff` | `#ffffff` |
| `--weight` (the bob) | `#ffd23f` | `#1a3aa8` | `#ffd23f` | `#ffd23f` |
| `--panel` | `#1a3aa8` | `#dfe7ff` | `#161e42` | `#1a3aa8` |

- The settings column keeps its own colours and never flips.
- Type: Barlow Semi Condensed 500 and 700, bundled, with system fallbacks.
- Flat shapes, one thin line for the cord, no shadows, no gradients, no emoji.
- Touch targets at least 44 px, body text at least 16 px, nothing under 13 px, visible focus,
  AA contrast. No sideways scrolling at 320 px. A phone at 390 x 844 shows everything in
  `off`, `live` and 7-string guitar without scrolling. Short landscape phones may scroll.
- The colour change takes 200 ms. With reduced motion the line and the colours change at once.

## Offline and install

- `manifest.webmanifest` with relative `start_url` and `scope`, an `id` of `plumb-tuner`, `standalone` display, icons
  at 192 and 512 px plus a 512 px maskable one, and shortcuts for 432, 434 and 440 Hz.
- A service worker precaches every built file, each checked against the hash made at build time, so a
  host that serves a mix of old and new files can never leave a broken offline copy. The old version stays
  until a full matching set arrives. A host that rewrites HTML therefore never gets an offline copy.
  Pages come from the cache first. A new version waits
  until the user presses Reload in the update bar. Old caches of this app are deleted, and no others.
- The build works from any folder of any https host, because every address is relative.

## Contracts between files

- `src/pwa.ts` exports `setupPwa({ onUpdate, onInstallable })`. `onUpdate(apply)` is called when a
  new version waits, and `apply()` switches to it and reloads. `onInstallable(install)` is called
  with a function that opens the browser's install dialog, or with null once it has been opened or
  the app is installed.
  It registers `./sw.js` in production builds only and never throws.
- `src/audio.ts` exports `AudioEngine` and `MicError`. `src/settings.ts` exports `Settings`,
  `loadSettings`, `saveSettings`. `src/dial.ts` exports `Dial`.
