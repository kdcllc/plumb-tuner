import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupPwa } from '../src/pwa';
import { buildWorker } from '../vite.config';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));
const SOURCE = read('src/sw.js').toString();
const SCOPE = 'https://host.test/plumb/';

class FakeRequest {
  readonly url: string;
  readonly method: string;
  readonly mode: string;
  readonly cache: string;
  readonly integrity: string;
  constructor(
    url: string,
    init: { method?: string; mode?: string; cache?: string; integrity?: string } = {},
  ) {
    this.url = new URL(url, SCOPE).href;
    this.method = init.method ?? 'GET';
    this.mode = init.mode ?? 'no-cors';
    this.cache = init.cache ?? 'default';
    this.integrity = init.integrity ?? '';
  }
}

/** Like a browser: a body that does not match is an error, and a hash it cannot read is ignored. */
function checkIntegrity(integrity: string, body: string): void {
  const [, algorithm, expected] = /^(sha256|sha384|sha512)-([\w+/=-]+)$/.exec(integrity) ?? [];
  if (algorithm && createHash(algorithm).update(body).digest('base64') !== expected) {
    throw new TypeError('Failed integrity check');
  }
}

/**
 * Runs the emitted worker with a pretend host and pretend caches. The host serves the worker's own
 * build, but for the addresses in `stale`, which it answers with that body and status 200.
 */
function startWorker(
  files: Record<string, string>,
  store = new Map<string, Map<string, string>>(),
  stale: Record<string, string> = {},
) {
  const host: Record<string, string> = { './': files['index.html']!, ...files, ...stale };
  const bodies = new Map(Object.entries(host).map(([path, body]) => [new URL(path, SCOPE).href, body]));
  const serve = (request: FakeRequest) => {
    const body = bodies.get(request.url) ?? `network ${request.url}`;
    // What the HTTP cache would hand out is old.
    const answer = request.cache === 'reload' ? body : `outdated ${body}`;
    checkIntegrity(request.integrity, answer);
    return answer;
  };
  const handlers = new Map<string, (event: object) => void>();
  const fetched: FakeRequest[] = [];
  const fetch = async (request: FakeRequest) => {
    fetched.push(request);
    return `network ${request.url}`;
  };
  const caches = {
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      const cache = store.get(name)!;
      return {
        addAll: async (requests: FakeRequest[]) => {
          // All or nothing, as in browsers.
          const answers = requests.map((request) => [request.url, serve(request)] as const);
          for (const [url, body] of answers) cache.set(url, body);
        },
        match: async (request: string | FakeRequest) =>
          cache.get(typeof request === 'string' ? new URL(request, SCOPE).href : request.url),
      };
    },
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
  };
  const self = {
    registration: { scope: SCOPE },
    location: new URL('sw.js', SCOPE),
    clients: { claim: vi.fn(async () => {}) },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, handler: (event: object) => void) => handlers.set(type, handler),
  };
  const code = buildWorker(SOURCE, new Map(Object.entries(files)));
  new Function('self', 'caches', 'fetch', 'Request', code)(self, caches, fetch, FakeRequest);

  return {
    self,
    store,
    fetched,
    async lifecycle(type: 'install' | 'activate') {
      let work: Promise<unknown> | undefined;
      handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => (work = promise) });
      expect(work).toBeDefined();
      await work;
    },
    message: (data: unknown) => handlers.get('message')!({ data }),
    /** The worker's answer, or undefined when it leaves the request to the browser. */
    request(url: string, init?: ConstructorParameters<typeof FakeRequest>[1]) {
      let answer: Promise<string> | undefined;
      handlers.get('fetch')!({
        request: new FakeRequest(url, init),
        respondWith: (promise: Promise<string>) => (answer = promise),
      });
      return answer;
    },
  };
}

const FILES = { 'index.html': 'page', 'assets/app.js': 'script' };

describe('the worker', () => {
  it('stores every file on install, past the HTTP cache', async () => {
    const worker = startWorker(FILES);
    await worker.lifecycle('install');
    expect(worker.store.size).toBe(1);
    const stored = [...worker.store.values()][0]!;
    expect([...stored]).toEqual([
      [SCOPE, 'page'],
      [`${SCOPE}assets/app.js`, 'script'],
      [`${SCOPE}index.html`, 'page'],
    ]);
  });

  it.each([
    ['./', 'old page'],
    ['index.html', 'old page'],
    ['assets/app.js', 'old script'],
  ])('refuses to install when the host still serves an old %s, and tries again later', async (path, body) => {
    const old = startWorker({ 'index.html': 'old page', 'assets/app.js': 'old script' });
    await old.lifecycle('install');
    await old.lifecycle('activate');

    const mixed = startWorker(FILES, old.store, { [path]: body });
    await expect(mixed.lifecycle('install')).rejects.toThrow('Failed integrity check');
    expect(await old.request('./', { mode: 'navigate' })).toBe('old page');
    expect(await old.request('assets/app.js')).toBe('old script');
    expect(old.fetched).toEqual([]);

    const matching = startWorker(FILES, old.store);
    await matching.lifecycle('install');
    await matching.lifecycle('activate');
    expect(await matching.request('./', { mode: 'navigate' })).toBe('page');
    expect(await matching.request('assets/app.js')).toBe('script');
    expect(matching.fetched).toEqual([]);
  });

  it('answers the page from the cache, whatever the query string', async () => {
    const worker = startWorker(FILES);
    await worker.lifecycle('install');
    for (const url of ['./', './?a4=434', './index.html?a4=440&x=1']) {
      expect(await worker.request(url, { mode: 'navigate' })).toBe('page');
    }
    expect(worker.fetched).toEqual([]);
  });

  it('answers files from the cache first, then from the network', async () => {
    const worker = startWorker(FILES);
    await worker.lifecycle('install');
    expect(await worker.request('assets/app.js')).toBe('script');
    expect(worker.fetched).toEqual([]);
    expect(await worker.request('other.txt')).toBe(`network ${SCOPE}other.txt`);
  });

  it('does not answer a page outside the scope with its own', async () => {
    const worker = startWorker(FILES);
    await worker.lifecycle('install');
    expect(await worker.request('/other/', { mode: 'navigate' })).toBe('network https://host.test/other/');
  });

  it('leaves other origins and other methods alone', async () => {
    const worker = startWorker(FILES);
    await worker.lifecycle('install');
    expect(worker.request('https://elsewhere.test/x.js')).toBeUndefined();
    expect(worker.request('./', { method: 'POST' })).toBeUndefined();
    expect(worker.request('./')).toBeDefined();
  });

  it('deletes its own old caches and no others, then takes the open pages', async () => {
    const old = startWorker({ ...FILES, 'index.html': 'old page' });
    await old.lifecycle('install');
    const [oldName] = [...old.store.keys()];
    const foreign = ['someone-else', 'plumb-tuner https://host.test/ 1', 'plumb-tuner https://host.test/plumb/two/ 1'];
    for (const name of foreign) old.store.set(name, new Map());

    const worker = startWorker(FILES, old.store);
    await worker.lifecycle('install');
    expect(worker.store.size).toBe(foreign.length + 2);
    await worker.lifecycle('activate');
    expect([...worker.store.keys()]).toEqual([...foreign, expect.stringContaining(`plumb-tuner ${SCOPE} `)]);
    expect(worker.store.has(oldName!)).toBe(false);
    expect(worker.self.clients.claim).toHaveBeenCalledOnce();
  });

  it('waits until it is told to take over', async () => {
    const worker = startWorker(FILES);
    await worker.lifecycle('install');
    worker.message('something else');
    expect(worker.self.skipWaiting).not.toHaveBeenCalled();
    worker.message('take-over');
    expect(worker.self.skipWaiting).toHaveBeenCalledOnce();
  });
});

describe('buildWorker', () => {
  const build = (files: Record<string, string>, source = 'code') =>
    buildWorker(source, new Map(Object.entries(files)));
  const version = (worker: string) => /VERSION = "(.+)"/.exec(worker)![1];

  it('lists the page and every file with its hash, but not the worker', () => {
    const hash = (body: string) => `sha256-${createHash('sha256').update(body).digest('base64')}`;
    const list = [
      ['./', hash('page')],
      ['assets/app.js', hash('script')],
      ['index.html', hash('page')],
    ];
    expect(build({ ...FILES, 'sw.js': 'last build' })).toContain(`const FILES = ${JSON.stringify(list)};`);
  });

  it('gives a new version when any content, name or the worker itself changes', () => {
    const before = version(build(FILES));
    expect(before).toBeTruthy();
    expect(version(build({ ...FILES, 'assets/app.js': 'script 2' }))).not.toBe(before);
    expect(version(build({ 'index.html': 'page', 'assets/b.js': 'script' }))).not.toBe(before);
    expect(version(build(FILES, 'code 2'))).not.toBe(before);
  });

  it('gives the same worker for the same files in any order', () => {
    expect(build({ 'assets/app.js': 'script', 'index.html': 'page' })).toBe(build(FILES));
  });
});

class FakeWorker extends EventTarget {
  state = 'installing';
  onstatechange: (() => void) | null = null;
  postMessage = vi.fn();
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  active: FakeWorker | null = null;

  find(): FakeWorker {
    this.installing = new FakeWorker();
    this.dispatchEvent(new Event('updatefound'));
    return this.installing;
  }

  finishInstall(): void {
    const worker = this.installing!;
    [this.installing, this.waiting] = [null, worker];
    worker.state = 'installed';
    worker.onstatechange?.();
  }
}

describe('setupPwa', () => {
  let page: EventTarget;
  let container: EventTarget & { register: ReturnType<typeof vi.fn> };
  let registration: FakeRegistration;
  const reload = vi.fn();
  const onUpdate = vi.fn<(apply: () => void) => void>();
  const onInstallable = vi.fn<(install: (() => void) | null) => void>();

  beforeEach(() => {
    vi.clearAllMocks();
    page = new EventTarget();
    registration = new FakeRegistration();
    container = Object.assign(new EventTarget(), { register: vi.fn(async () => registration) });
    vi.stubEnv('PROD', true);
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', { reload });
    vi.stubGlobal('navigator', { serviceWorker: container });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** Starts the module and waits for the registration to be handled. */
  async function start(): Promise<void> {
    setupPwa({ onUpdate, onInstallable });
    await new Promise((done) => setTimeout(done));
  }
  const switchWorker = () => container.dispatchEvent(new Event('controllerchange'));

  it('registers in production builds only', async () => {
    vi.stubEnv('PROD', false);
    await start();
    expect(container.register).not.toHaveBeenCalled();
    vi.stubEnv('PROD', true);
    await start();
    expect(container.register).toHaveBeenCalledExactlyOnceWith('./sw.js');
  });

  it('does not offer an update or reload on the first install', async () => {
    await start();
    registration.find();
    registration.finishInstall();
    switchWorker();
    expect(onUpdate).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('offers an update, and reloads once, only after it is applied', async () => {
    registration.active = new FakeWorker();
    await start();
    const worker = registration.find();
    expect(onUpdate).not.toHaveBeenCalled();
    registration.finishInstall();
    expect(onUpdate).toHaveBeenCalledOnce();
    expect(worker.postMessage).not.toHaveBeenCalled();

    const apply = onUpdate.mock.calls[0]![0];
    apply();
    apply();
    expect(worker.postMessage).toHaveBeenCalledWith('take-over');
    expect(reload).not.toHaveBeenCalled();
    switchWorker();
    switchWorker();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('offers an update that was waiting, or on its way, before the page started', async () => {
    registration.active = new FakeWorker();
    registration.waiting = new FakeWorker();
    await start();
    expect(onUpdate).toHaveBeenCalledOnce();

    onUpdate.mockClear();
    registration.waiting = null;
    registration.installing = new FakeWorker();
    await start();
    expect(onUpdate).not.toHaveBeenCalled();
    registration.finishInstall();
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it('does not reload when another tab updates, until the update is applied here too', async () => {
    registration.active = new FakeWorker();
    registration.waiting = new FakeWorker();
    await start();
    [registration.active, registration.waiting] = [registration.waiting, null];
    switchWorker();
    expect(reload).not.toHaveBeenCalled();
    onUpdate.mock.calls[0]![0]();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('offers the install dialog and withdraws the offer once it is used or the app is installed', async () => {
    await start();
    const prompt = vi.fn(async () => {});
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
    page.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onInstallable).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    expect(prompt).not.toHaveBeenCalled();

    onInstallable.mock.calls[0]![0]!();
    expect(prompt).toHaveBeenCalledOnce();
    expect(onInstallable).toHaveBeenLastCalledWith(null);

    onInstallable.mockClear();
    page.dispatchEvent(new Event('appinstalled'));
    expect(onInstallable).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('stays quiet when registration fails or the browser has no workers', async () => {
    // An unhandled rejection would fail this run.
    container.register.mockRejectedValue(new Error('refused'));
    await start();
    expect(container.register).toHaveBeenCalledOnce();
    vi.stubGlobal('navigator', {});
    await start();
    expect(onUpdate).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('the manifest', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest').toString());
  /** Width and height from a PNG's header. */
  const size = (path: string) => {
    const png = read(path);
    expect(png.toString('latin1', 1, 4)).toBe('PNG');
    return [png.readUInt32BE(16), png.readUInt32BE(20)];
  };

  it('uses relative addresses, so the app runs from any folder', () => {
    expect(manifest).toMatchObject({ id: 'plumb-tuner', start_url: './', scope: './', display: 'standalone' });
    expect(manifest.shortcuts.map((shortcut: { url: string }) => shortcut.url)).toEqual([
      './?a4=432',
      './?a4=434',
      './?a4=440',
    ]);
  });

  it('has icons of the sizes it states', () => {
    const icons: { src: string; sizes: string; purpose?: string }[] = manifest.icons;
    expect(icons.map(({ sizes, purpose = 'any' }) => `${sizes} ${purpose}`)).toEqual([
      '192x192 any',
      '512x512 any',
      '512x512 maskable',
    ]);
    for (const { src, sizes } of icons) expect(size(`public/${src}`).join('x')).toBe(sizes);
    expect(size('public/icons/apple-touch-icon.png')).toEqual([180, 180]);
    expect(existsSync(new URL('../public/icons/icon.svg', import.meta.url))).toBe(true);
  });
});
