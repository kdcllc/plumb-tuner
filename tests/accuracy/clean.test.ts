import { SINE, STRING } from '../synth';
import { itReads, STRINGS } from './measure';

itReads('pure sine', STRINGS, { harmonics: SINE }, 0.5);
itReads('string tone', STRINGS, { harmonics: STRING }, 0.5);
