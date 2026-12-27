import { windowSizeFor } from './pitch';

/** Everything that touches the browser's audio: microphone, reference tone, chime. */

export type MicProblem = 'denied' | 'missing' | 'busy' | 'insecure' | 'unsupported' | 'failed';

export class MicError extends Error {
  constructor(readonly problem: MicProblem) {
    super(problem);
  }
}

/** How long starting waits for sound to run. Without a tap, the browser may hold it back for good. */
const RESUME_MS = 500;
/** How long a tone or chime may ring out before the hidden page goes silent. */
const RING_OUT_MS = 400;

export class AudioEngine {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private samples: Float32Array<ArrayBuffer> | null = null;
  private heard = false;
  private attempt = 0;
  private tone: { oscillator: OscillatorNode; gain: GainNode } | null = null;
  private wave: PeriodicWave | null = null;
  private quietUntil = 0;
  private sleepTimer = 0;

  /** Called when the microphone goes away: unplugged, or taken by another app. */
  onMicLost: () => void = () => {};
  /** Called when `running` or `muted` changes by itself. */
  onChange: () => void = () => {};

  get listening(): boolean {
    return this.stream !== null;
  }

  /** False while the browser holds sound back: before the first tap, or during a phone call. */
  get running(): boolean {
    return this.context?.state === 'running';
  }

  /** The device gives silence for the microphone: a mute key, a privacy switch, a phone call. */
  get muted(): boolean {
    return this.stream?.getAudioTracks()[0]?.muted ?? false;
  }

  get playing(): boolean {
    return this.tone !== null;
  }

  get sampleRate(): number {
    return this.context?.sampleRate ?? 0;
  }

  /**
   * Asks for the microphone, or wakes held-back sound if there is one already. Resolves to false
   * if `stopMic` or a later call came in between: the outcome then belongs to that one.
   */
  async startMic(): Promise<boolean> {
    const attempt = ++this.attempt;
    if (!window.isSecureContext) throw new MicError('insecure');
    if (!navigator.mediaDevices?.getUserMedia) throw new MicError('unsupported');
    // Before the first await, so that iOS still counts it as part of the tap.
    const context = this.open();
    void context.resume().catch(() => {});

    if (!this.stream) {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          // Voice processing bends and gates musical notes, so ask for the raw signal.
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
      } catch (error) {
        if (attempt !== this.attempt) return false;
        throw new MicError(problemFrom(error));
      }
      if (attempt !== this.attempt) {
        stop(stream);
        return false;
      }
      this.connect(context, stream);
    }

    await Promise.race([
      context.resume().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, RESUME_MS)),
    ]);
    return attempt === this.attempt;
  }

  stopMic(): void {
    this.attempt++;
    if (this.stream) stop(this.stream);
    this.source?.disconnect();
    this.stream = null;
    this.source = null;
    this.analyser = null;
  }

  /** For a hidden page: lets everything go, and rests until the next `startMic` or `playTone`. */
  sleep(): void {
    this.stopMic();
    this.stopTone();
    clearTimeout(this.sleepTimer);
    this.sleepTimer = window.setTimeout(() => void this.context?.suspend().catch(() => {}), RING_OUT_MS);
  }

  /**
   * The latest window of sound. Null when there is nothing to judge: not listening, the app itself
   * is making noise, or the microphone has only given the empty windows it starts with.
   */
  read(): Float32Array | null {
    if (!this.analyser || !this.samples || !this.context || !this.running) return null;
    if (this.tone || this.context.currentTime < this.quietUntil) return null;
    this.analyser.getFloatTimeDomainData(this.samples);
    this.heard ||= this.samples.some((sample) => sample !== 0);
    return this.heard ? this.samples : null;
  }

  /** Starts the reference tone, or moves the one that sounds to another pitch. */
  playTone(frequency: number): void {
    const context = this.open();
    void context.resume().catch(() => {});
    const now = context.currentTime;
    if (this.tone) {
      this.tone.oscillator.frequency.setTargetAtTime(frequency, now, 0.01);
      return;
    }
    // A few harmonics, so that low strings can be heard on a phone speaker.
    this.wave ??= context.createPeriodicWave(
      new Float32Array(7),
      new Float32Array([0, 1, 0.6, 0.4, 0.25, 0.15, 0.1]),
    );
    const oscillator = context.createOscillator();
    oscillator.setPeriodicWave(this.wave);
    oscillator.frequency.value = frequency;
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.setTargetAtTime(0.35, now, 0.015);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    this.tone = { oscillator, gain };
  }

  stopTone(): void {
    if (!this.tone || !this.context) return;
    const { oscillator, gain } = this.tone;
    const now = this.context.currentTime;
    gain.gain.setTargetAtTime(0, now, 0.03);
    oscillator.stop(now + 0.2);
    this.tone = null;
    this.quiet(this.context, 0.2);
  }

  /** Two soft notes, a fifth apart, in the reference being used. */
  chime(a4: number): void {
    const context = this.context;
    if (!context || !this.running) return;
    [a4 * 2, a4 * 3].forEach((frequency, i) => {
      const start = context.currentTime + i * 0.09;
      const oscillator = context.createOscillator();
      oscillator.frequency.value = frequency;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.12, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.27);
    });
    this.quiet(context, 0.36);
  }

  /** Stops listening until our own sound has left the analysis window too. */
  private quiet(context: AudioContext, seconds: number): void {
    const window = windowSizeFor(context.sampleRate) / context.sampleRate;
    this.quietUntil = Math.max(this.quietUntil, context.currentTime + seconds + window);
  }

  private connect(context: AudioContext, stream: MediaStream): void {
    try {
      this.source = context.createMediaStreamSource(stream);
    } catch {
      // Firefox refuses a microphone at another rate than the context's, which is fixed for life.
      // The next try makes a new one, at the rate the device has now.
      stop(stream);
      this.drop();
      throw new MicError('failed');
    }
    this.stream = stream;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = windowSizeFor(context.sampleRate);
    this.samples = new Float32Array(this.analyser.fftSize);
    this.heard = false;
    this.source.connect(this.analyser);
    // Not fired by our own stop().
    const track = stream.getAudioTracks()[0];
    track?.addEventListener('ended', () => {
      if (this.stream !== stream) return;
      this.stopMic();
      this.onMicLost();
    });
    for (const type of ['mute', 'unmute']) track?.addEventListener(type, () => this.onChange());
  }

  /** Lets the context go, with all that belongs to it. */
  private drop(): void {
    void this.context?.close().catch(() => {});
    this.context = null;
    this.tone = null;
    this.wave = null;
    this.quietUntil = 0; // on the clock of the old context
  }

  private open(): AudioContext {
    clearTimeout(this.sleepTimer);
    if (this.context) return this.context;
    if (typeof AudioContext === 'undefined') throw new MicError('unsupported');
    try {
      this.context = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      throw new MicError('failed');
    }
    this.context.addEventListener('statechange', () => this.onChange());
    return this.context;
  }
}

function stop(stream: MediaStream): void {
  stream.getTracks().forEach((track) => track.stop());
}

function problemFrom(error: unknown): MicProblem {
  switch ((error as DOMException | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing';
    case 'NotReadableError':
    case 'AbortError':
      return 'busy';
    default:
      return 'failed';
  }
}
