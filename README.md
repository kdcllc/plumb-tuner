# Plumb

Plumb is a web app that tunes instruments by microphone. It shows a plumb line that leans left when a note is flat, leans right when it is sharp, and hangs straight when it is in tune. It can be installed on a phone or computer, and it works offline after the first visit. Sound is analysed on the device: nothing is recorded, stored or sent.

- The reference pitch (A4) is 432 Hz at first and can be any whole number from 400 to 480 Hz. 432, 434, 440, 442 and 415 are one step away.
- The address can set the reference too, as in `?a4=434`.
- Tunings: chromatic, guitar (standard, drop D, half step down, open G, DADGAD), 7-string guitar, 4 and 5-string bass, ukulele, mandolin, 5-string banjo, violin, viola and cello.
- It plays a reference tone for any string, or for any note from C1 to C8 in chromatic.

## Run it

The installed Vite needs Node 20.19 or later in the 20 line, or 22.12 or later. The tests need more, because of jsdom: 22.22.2 or later in the 22 line, 24.15 or later in the 24 line, or 26 and up.

```sh
npm install        # once
npm run dev        # development server with live reload
npm test           # all tests, the accuracy ones included
npm run accuracy   # only the accuracy tests, printing the figures below
npm run build      # type check, then write the app to dist/
npm run preview    # serve dist/ on this computer
```

The offline worker is part of the build only. To try offline use or installing, run `npm run build` and then `npm run preview`.

### On a phone

Browsers give the microphone only to pages on https or on localhost. A phone on the same network therefore cannot use the plain `http://` address of your computer. Upload `dist/` to an https host and open that address on the phone.

## Host it

Run `npm run build` and upload everything in `dist/` to any static https host. It works in any folder, because every address in it is relative.

- **Give Plumb a folder or host of its own.** At the root of a domain, its offline worker also answers for other apps in subfolders there.
- **Do not let these be cached for long:** `index.html`, `sw.js` and `manifest.webmanifest`. Send them with `Cache-Control: no-cache`. The files in `assets/` have a hash in their names and can be cached for as long as you like. A host that sends no `Cache-Control` header breaks nothing: the worker fetches past the browser's cache, and the old version stays until a full matching set arrives.
- **Allow the microphone.** If the host sends a `Permissions-Policy` header, it must allow it, for example `microphone=(self)`.
- **Serve the files unchanged.** The worker checks each file against its hash. A host that rewrites HTML on the way, by injecting scripts or minifying, leaves the app working online but without an offline copy.

## Accuracy

These figures come from `npm run accuracy`. The tones are synthetic, made in code, so they show how well the pitch detection works and not how a real microphone or instrument behaves. Each tone is one short window of sound, and all but the last row include tones up to 40 cents off their note. The errors are in cents (hundredths of a semitone).

| case | A4 | tones | mean | worst |
| --- | --- | --- | --- | --- |
| pure sine | 432 | 234 | 0.000 | 0.000 |
| pure sine | 434 | 234 | 0.000 | 0.000 |
| pure sine | 440 | 234 | 0.000 | 0.000 |
| string tone | 432 | 234 | 0.000 | 0.002 |
| string tone | 434 | 234 | 0.000 | 0.002 |
| string tone | 440 | 234 | 0.000 | 0.002 |
| every note C2 to C7 | 432 | 549 | 0.001 | 0.012 |
| every note C2 to C7 | 434 | 549 | 0.001 | 0.012 |
| every note C2 to C7 | 440 | 549 | 0.001 | 0.012 |
| 44.1 kHz microphone | 432 | 234 | 0.000 | 0.002 |
| 44.1 kHz microphone | 434 | 234 | 0.000 | 0.002 |
| 44.1 kHz microphone | 440 | 234 | 0.000 | 0.002 |
| 16 kHz headset | 432 | 234 | 0.002 | 0.021 |
| 16 kHz headset | 434 | 234 | 0.002 | 0.021 |
| 16 kHz headset | 440 | 234 | 0.002 | 0.021 |
| fundamental nearly missing | 432 | 234 | 0.000 | 0.002 |
| fundamental nearly missing | 434 | 234 | 0.000 | 0.002 |
| fundamental nearly missing | 440 | 234 | 0.000 | 0.002 |
| string tone fading fast | 432 | 234 | 0.020 | 0.311 |
| string tone fading fast | 434 | 234 | 0.014 | 0.196 |
| string tone fading fast | 440 | 234 | 0.023 | 0.702 |
| string tone with noise 20 dB below | 432 | 234 | 0.099 | 1.661 |
| string tone with noise 20 dB below | 434 | 234 | 0.110 | 2.745 |
| string tone with noise 20 dB below | 440 | 234 | 0.096 | 1.971 |
| stiff E2 string, offset from ideal | 432 | 1 | 0.793 | 0.793 |

The overtones of a stiff string are slightly sharp, so its reading sits a little above the ideal pitch. The last row is that offset.

Plumb hears one note at a time, so play strings singly. Very high notes can read an octave or more low: from about A♯7 with an ordinary microphone, and from about F6 with a 16 kHz headset. Every string in the list of tunings is well below that.

## Not tested

- A real microphone.
- A real instrument.
- Real browsers. The tests run in Node with a simulated page and simulated audio, and the picture checks were still renders outside a browser.
- iPhones: whether listening resumes without a tap after the app was in the background, and whether the reference tone is heard in silent mode.

## Work on it

[docs/design.md](docs/design.md) says how the app behaves, looks and sounds, and how accurate it must be. Code and tests follow it, so change it first.

Feature work runs through agent-kit, a set of Claude Code agents and skills in `.claude/`. Start a feature with `/feature`. [.claude/ORCHESTRATION.md](.claude/ORCHESTRATION.md) describes the process. Do not edit the kit's own files, which are listed in `orchestration-kit.manifest.json`.

The kit's scripts in `_kit/` are not in git, so a fresh clone lacks them. The app does not need them. To restore them, get the `agent-kit` skill from [github.com/kdcllc/skills](https://github.com/kdcllc/skills) and, from the root of this repo, run its `bin/emit.sh --upgrade`. A kit newer than the version in the manifest also updates the files in `.claude/`.

## Font

The app bundles Barlow Semi Condensed, copyright 2017 The Barlow Project Authors, under the SIL Open Font License 1.1. The licence text is in [public/fonts-license.txt](public/fonts-license.txt), and the build copies it to `dist/`.
