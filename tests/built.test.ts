import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { JSDOM, VirtualConsole } from 'jsdom';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeAudio } from './fake-audio';
import { tone } from './synth';

/**
 * The files users download. They are built once, fetched once over HTTP by the built worker, and
 * from then on the server is gone: every test gets them from the worker, as an offline visit does.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

let folder: string | undefined;
/** Every built file by its path from the output folder. */
let files: Map<string, Buffer>;
let scope: string;
let worker: ReturnType<typeof startWorker>;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'plumb-built-'));
  await build(folder);
  files = readFolder(folder);
  const host = await serve(files);
  scope = host.scope;
  try {
    const script = await fetch(new URL('sw.js', scope));
    expect(script.status).toBe(200);
    worker = startWorker(await script.text(), scope);
    await worker.lifecycle('install');
    await worker.lifecycle('activate');
  } finally {
    await host.stop();
  }
  await expect(fetch(scope)).rejects.toThrow();
}, 60_000);

afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

/** In a process of its own: Vitest sets NODE_ENV to `test`, and a build under that never registers the worker. */
async function build(outDir: string): Promise<void> {
  const vite = join(ROOT, 'node_modules/vite/bin/vite.js');
  // Vite refuses a second build of a project while one runs. This one shares no output with another.
  const options = ['--outDir', outDir, '--emptyOutDir', '--bypass-lock'];
  await promisify(execFile)(process.execPath, [vite, 'build', ...options], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production' },
    timeout: 50_000, // Under the hook's own limit, so that a hung build is stopped.
  });
}

function readFolder(from: string): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found.set(relative(from, path).split(sep).join('/'), readFileSync(path));
  }
  return found;
}

/** A plain host with the app in a subfolder, on any free port. */
async function serve(content: Map<string, Buffer>): Promise<{ scope: string; stop: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url!, 'http://localhost');
    const name = pathname === '/plumb/' ? 'index.html' : pathname.replace(/^\/plumb\//, '');
    const body = content.get(name);
    if (!body || !pathname.startsWith('/plumb/')) return void response.writeHead(404).end();
    response.writeHead(200, { 'content-type': TYPES[extname(name)] }).end(body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  return {
    scope: `http://127.0.0.1:${(server.address() as AddressInfo).port}/plumb/`,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Runs the built worker as it is. Only the cache is pretend: requests, hashes and network are real. */
function startWorker(code: string, base: string) {
  const WorkerRequest = class extends Request {
    constructor(input: string, init?: RequestInit) {
      super(new URL(input, base), init);
    }
  };
  const network = (request: Request) =>
    fetch(request).catch((cause: unknown) => {
      throw new Error(`Not in the worker, and no network: ${request.url}`, { cause });
    });
  const store = new Map<string, Map<string, Response>>();
  const caches = {
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      const cache = store.get(name)!;
      return {
        addAll: async (requests: Request[]) => {
          // All or nothing, as in browsers.
          const answers = await Promise.all(requests.map(network));
          const refused = answers.find((answer) => !answer.ok);
          if (refused) throw new TypeError(`${refused.status} for ${refused.url}`);
          answers.forEach((answer, i) => cache.set(requests[i]!.url, answer));
        },
        match: async (request: string | Request) =>
          cache.get(typeof request === 'string' ? new URL(request, base).href : request.url)?.clone(),
      };
    },
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
  };
  const handlers = new Map<string, (event: object) => void>();
  const self = {
    registration: { scope: base },
    location: new URL('sw.js', base),
    clients: { claim: async () => {} },
    skipWaiting: () => {},
    addEventListener: (type: string, handler: (event: object) => void) => handlers.set(type, handler),
  };
  new Function('self', 'caches', 'fetch', 'Request', code)(self, caches, network, WorkerRequest);

  return {
    async lifecycle(type: 'install' | 'activate'): Promise<void> {
      let work: Promise<unknown> | undefined;
      handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => (work = promise) });
      expect(work).toBeDefined();
      await work;
    },
    /** What the page gets for this address. */
    async get(address: string, mode: 'navigate' | 'no-cors' = 'no-cors'): Promise<Buffer> {
      const request = new Request(new URL(address, base));
      // Only a browser can make a request of this mode.
      Object.defineProperty(request, 'mode', { value: mode });
      let answer: Promise<Response> | undefined;
      handlers.get('fetch')!({ request, respondWith: (promise: Promise<Response>) => (answer = promise) });
      if (!answer) throw new Error(`The worker leaves ${address} to the network`);
      return Buffer.from(await (await answer).arrayBuffer());
    },
  };
}

/** The addresses that the built page, style and manifest name, whole. */
function named() {
  const page = new JSDOM(files.get('index.html'), { url: scope }).window.document;
  const all = (selector: string, attribute: string) =>
    [...page.querySelectorAll(selector)].map((element) => new URL(element.getAttribute(attribute)!, scope).href);
  const read = (address: string) => files.get(address.slice(scope.length))!.toString();

  const scripts = all('script[src]', 'src');
  const styles = all('link[rel="stylesheet"]', 'href');
  const manifests = all('link[rel="manifest"]', 'href');
  const manifest = JSON.parse(read(manifests[0]!));
  return {
    scripts,
    styles,
    manifests,
    fonts: styles.flatMap((style) =>
      [...read(style).matchAll(/url\(["']?([^)"']+)["']?\)/g)].map((match) => new URL(match[1]!, style).href),
    ),
    icons: [
      ...all('link[rel~="icon"], link[rel="apple-touch-icon"]', 'href'),
      ...manifest.icons.map((icon: { src: string }) => new URL(icon.src, manifests[0]).href),
    ],
    pages: [manifest, ...manifest.shortcuts].map(
      (entry: { start_url?: string; url?: string }) => new URL((entry.start_url ?? entry.url)!, manifests[0]).href,
    ),
  };
}

describe('the built app offline', () => {
  it('opens the page from the worker alone, whatever the reference', async () => {
    const { pages } = named();
    expect(pages).toContain(`${scope}?a4=434`);
    for (const address of [scope, `${scope}?a4=434`, ...pages]) {
      expect((await worker.get(address, 'navigate')).equals(files.get('index.html')!), address).toBe(true);
    }
  });

  it('gets the script, the style, the fonts, the manifest and the icons from the worker alone', async () => {
    const { scripts, styles, fonts, manifests, icons } = named();
    expect([scripts, styles, manifests].map((list) => list.length)).toEqual([1, 1, 1]);
    expect(fonts.length).toBeGreaterThanOrEqual(2);
    expect(icons.length).toBeGreaterThanOrEqual(5);
    for (const address of [...scripts, ...styles, ...fonts, ...manifests, ...icons]) {
      expect(address.startsWith(scope), address).toBe(true);
      const built = files.get(address.slice(scope.length));
      expect(built, address).toBeDefined();
      expect((await worker.get(address)).equals(built!), address).toBe(true);
    }
  });

  it('leaves no built file out of the worker', async () => {
    for (const [name, content] of files) {
      if (name === 'sw.js') continue; // The browser keeps the worker itself.
      expect((await worker.get(name)).equals(content), name).toBe(true);
    }
  });
});

describe('the built script', () => {
  let dom: JSDOM | undefined;
  let audio: FakeAudio;
  let register: ReturnType<typeof vi.fn>;
  let errors: unknown[];

  afterEach(() => dom?.window.close());

  const text = (id: string) => dom!.window.document.getElementById(id)!.textContent;
  const reference = () => dom!.window.document.querySelector<HTMLSelectElement>('#a4')!.value;

  /**
   * Opens the page the worker gives, in a window of its own. jsdom runs no module scripts, and an
   * import here would pass the script through Vite. So the window evaluates the very text the worker
   * gives, inside a strict function: that is what a module without imports and exports amounts to.
   */
  async function open(address: string): Promise<void> {
    audio = new FakeAudio();
    register = vi.fn(async () => Object.assign(new EventTarget(), { installing: null, waiting: null, active: null }));
    errors = [];
    const virtualConsole = new VirtualConsole().on('jsdomError', (error) => errors.push(error));
    const url = new URL(address, scope).href;
    const page = (await worker.get(url, 'navigate')).toString();
    dom = new JSDOM(page, { url, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
    const { window } = dom;
    Object.assign(window, {
      AudioContext: audio.Context,
      isSecureContext: true,
      matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    });
    const browser = {
      mediaDevices: { getUserMedia: audio.getUserMedia },
      permissions: { query: async () => ({ state: audio.permission }) },
      serviceWorker: Object.assign(new EventTarget(), { register }),
    };
    for (const [name, value] of Object.entries(browser)) Object.defineProperty(window.navigator, name, { value });

    const { src } = window.document.querySelector<HTMLScriptElement>('script[type="module"]')!;
    window.eval(`(function () { 'use strict'; ${await worker.get(src)}\n})()`);
  }

  /** Plays an A of 434 Hz to the app until it says what is expected. */
  async function hear434(advice: string): Promise<void> {
    audio.sound = tone(434);
    dom!.window.document.getElementById('mic-start')!.click();
    await vi.waitFor(() => expect(text('advice')).toBe(advice), { timeout: 8000, interval: 20 });
    expect(text('note')! + text('octave')).toBe('A4');
    expect(errors).toEqual([]);
  }

  it('registers the worker beside the page', async () => {
    await open('./');
    await vi.waitFor(() => expect(register).toHaveBeenCalledExactlyOnceWith('./sw.js'));
    expect(files.has('sw.js')).toBe(true);
  });

  it('reads an A of 434 Hz as in tune at 434', async () => {
    await open('./?a4=434');
    expect(reference()).toBe('434');
    await hear434('In tune');
    expect(text('detail')).toBe('0 cents off, 434.0 Hz, aiming for 434.0 Hz');
  }, 15_000);

  it('reads the same tone as sharp at 432, where the app opens', async () => {
    await open('./');
    expect(reference()).toBe('432');
    await hear434('Lower the pitch');
    expect(text('detail')).toBe('8 cents high, 434.0 Hz, aiming for 432.0 Hz');
  }, 15_000);
});

describe('the built files', () => {
  it('come with the licence of the font, unchanged', () => {
    const licence = readFileSync(join(ROOT, 'node_modules/@fontsource/barlow-semi-condensed/LICENSE'));
    expect(files.get('fonts-license.txt')?.equals(licence)).toBe(true);
  });

  it('name no other host to load from', () => {
    const hosts = new Set<string>();
    for (const [name, content] of files) {
      if (['.png', '.woff2'].includes(extname(name))) continue;
      if (name === 'fonts-license.txt') continue; // Its text names its authors' pages, and loads nothing.
      const code = content.toString();
      for (const [address] of code.matchAll(/\b[a-z][a-z\d+.-]*:\/\/[^\s"'`()<>\\]+/gi)) hosts.add(address);
      // Without a scheme, as in "//host/file".
      for (const [, address] of code.matchAll(/["'`(=]\s*(\/\/[\w-]+[.:][^\s"'`()<>\\]*)/g)) hosts.add(address!);
    }
    // The name of a file format, which nothing loads. Finding it shows that the search works.
    expect([...hosts]).toEqual(['http://www.w3.org/2000/svg']);
  });
});
