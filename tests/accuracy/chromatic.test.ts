import { STRING } from '../synth';
import { itReads } from './measure';

const C2_TO_C7 = Array.from({ length: 61 }, (_, i) => 36 + i);
itReads('every note C2 to C7', C2_TO_C7, { harmonics: STRING }, 0.5);
