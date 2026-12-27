import { STRING } from '../synth';
import { itReads, STRINGS } from './measure';

itReads('44.1 kHz microphone', STRINGS, { harmonics: STRING, sampleRate: 44100 }, 0.5);
itReads('16 kHz headset', STRINGS, { harmonics: STRING, sampleRate: 16000 }, 1);
