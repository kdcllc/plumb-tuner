/** Stand-ins for the browser's own audio APIs. The app's AudioEngine runs unchanged on top. */

export type Sound = Float32Array | null;

/** What the test decides, and what the app did. */
export class FakeAudio {
  /** What the microphone hears. Null gives the empty windows a microphone starts with. */
  sound: Sound = null;
  /** The answer to a microphone request: a stream, an error name, or 'wait' to settle by hand. */
  answer: 'allow' | 'wait' | (string & {}) = 'allow';
  permission: PermissionState = 'prompt';
  /** The rate of the sound device. A context keeps the one it was made with. */
  rate = 48000;
  /** False: sound stays held back until `tap`. */
  mayRun = true;

  readonly requests: MediaStreamConstraints[] = [];
  readonly streams: FakeStream[] = [];
  readonly waiting: { allow: () => FakeStream; refuse: (name: string) => void }[] = [];
  readonly oscillators: FakeOscillator[] = [];
  context: FakeContext | null = null;

  readonly getUserMedia = (constraints: MediaStreamConstraints): Promise<FakeStream> => {
    this.requests.push(constraints);
    const allow = () => {
      const stream = new FakeStream();
      this.streams.push(stream);
      return stream;
    };
    if (this.answer === 'allow') return Promise.resolve(allow());
    if (this.answer !== 'wait') return Promise.reject(new DOMException('', this.answer));
    return new Promise((resolve, reject) => {
      this.waiting.push({
        allow: () => {
          const stream = allow();
          resolve(stream);
          return stream;
        },
        refuse: (name) => reject(new DOMException('', name)),
      });
    });
  };

  /** The latest stream, if it still runs. */
  get openStreams(): FakeStream[] {
    return this.streams.filter((stream) => stream.track.readyState === 'live');
  }

  /** Oscillators that sound at this moment. */
  get sounding(): FakeOscillator[] {
    const now = this.context?.currentTime ?? 0;
    return this.oscillators.filter((o) => o.startAt <= now && now < o.stopAt);
  }

  /** The constructor to put in place of the browser's AudioContext. */
  get Context(): new () => FakeContext {
    const audio = this;
    return class extends FakeContext {
      constructor() {
        super(audio);
        audio.context = this;
      }
    };
  }
}

export class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live';
  muted = false;
  /** Called by the app: a real track fires no event then. */
  stop(): void {
    this.readyState = 'ended';
  }
  /** Unplugged. */
  unplug(): void {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
  /** By the device, not by the app. */
  mute(muted: boolean): void {
    this.muted = muted;
    this.dispatchEvent(new Event(muted ? 'mute' : 'unmute'));
  }
}

export class FakeStream {
  readonly track = new FakeTrack();
  getTracks = () => [this.track];
  getAudioTracks = () => [this.track];
}

class FakeParam {
  value = 0;
  setValueAtTime(value: number): this {
    this.value = value;
    return this;
  }
  setTargetAtTime = this.setValueAtTime;
  linearRampToValueAtTime = this.setValueAtTime;
  exponentialRampToValueAtTime = this.setValueAtTime;
}

class FakeNode {
  connect<T>(to: T): T {
    return to;
  }
  disconnect(): void {}
}

class FakeOscillator extends FakeNode {
  readonly frequency = new FakeParam();
  startAt = Infinity;
  stopAt = Infinity;
  constructor(private readonly context: FakeContext) {
    super();
  }
  setPeriodicWave(): void {}
  start(at = this.context.currentTime): void {
    this.startAt = at;
  }
  stop(at = this.context.currentTime): void {
    this.stopAt = at;
  }
}

class FakeAnalyser extends FakeNode {
  fftSize = 2048;
  constructor(private readonly audio: FakeAudio) {
    super();
  }
  getFloatTimeDomainData(into: Float32Array): void {
    into.fill(0);
    if (this.audio.sound) into.set(this.audio.sound.subarray(0, into.length));
  }
}

export class FakeContext extends EventTarget {
  readonly sampleRate: number;
  readonly destination = new FakeNode();
  state: 'suspended' | 'running' | 'interrupted' | 'closed' = 'suspended';
  private readonly held: (() => void)[] = [];
  private ranFor = 0;
  private runsSince = 0;

  constructor(private readonly audio: FakeAudio) {
    super();
    this.sampleRate = audio.rate;
  }

  /** Starts at zero, and stands still while the context does. */
  get currentTime(): number {
    const running = this.state === 'running' ? performance.now() - this.runsSince : 0;
    return (this.ranFor + running) / 1000;
  }

  /** Stays pending while the browser holds sound back, as the real one does. */
  resume(): Promise<void> {
    if (this.state === 'closed') return Promise.reject(new DOMException('', 'InvalidStateError'));
    if (this.audio.mayRun) {
      this.become('running');
      return Promise.resolve();
    }
    return new Promise((resolve) => this.held.push(resolve));
  }

  suspend = async (): Promise<void> => this.become('suspended');
  close = async (): Promise<void> => this.become('closed');

  become(state: FakeContext['state']): void {
    if (state === this.state) return;
    this.ranFor = this.currentTime * 1000;
    this.runsSince = performance.now();
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
    if (state === 'running') this.held.splice(0).forEach((resolve) => resolve());
  }

  createAnalyser = () => new FakeAnalyser(this.audio);
  createGain = () => Object.assign(new FakeNode(), { gain: new FakeParam() });
  /** Refuses a microphone at another rate, as Firefox does. */
  createMediaStreamSource = () => {
    if (this.audio.rate !== this.sampleRate) throw new DOMException('', 'NotSupportedError');
    return new FakeNode();
  };
  createPeriodicWave = () => ({});
  createOscillator = () => {
    const oscillator = new FakeOscillator(this);
    this.audio.oscillators.push(oscillator);
    return oscillator;
  };
}
