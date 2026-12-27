import { STRING, THIN } from '../synth';
import { itReads, STRINGS } from './measure';

itReads('string tone fading fast', STRINGS, { harmonics: STRING, decay: 0.3 }, 1);
// One 0.17 s window of a low bass string is only five periods, so noise shows most there.
// The app shows the median of seven windows: tests/tuner.test.ts checks that figure.
itReads('string tone with noise 20 dB below', STRINGS, { harmonics: STRING, noiseDb: -20 }, 3);
itReads('fundamental nearly missing', STRINGS, { harmonics: THIN }, 1);
