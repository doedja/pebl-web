import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  Canvas2DRenderer,
  MemoryFS,
  PAudioOut,
  PColor,
  PFont,
  PLabel,
  PWindow,
  TsPeblRuntime,
  WebAudioBackend,
  clearAudioCaches,
  clearImageCache,
  ensureFontFamilyLoaded,
  ensurePeblFontsLoaded,
  fetchWithRetry,
  getAudioCacheStats,
  getImageCacheSize,
  isAbortError,
  loadCachedImage,
  onPeblFontLoaded,
  preloadImageUrls,
  resetPeblFontCacheForTests,
  resolvePeblFontFamily,
  type IAudioBackend,
} from '../index.js';

const origFetch = globalThis.fetch;
const origDocument = (globalThis as Record<string, unknown>).document;
const origFontFace = (globalThis as Record<string, unknown>).FontFace;
const origImage = (globalThis as Record<string, unknown>).Image;
const origWindow = (globalThis as Record<string, unknown>).window;
const origCaches = (globalThis as Record<string, unknown>).caches;

afterEach(() => {
  globalThis.fetch = origFetch;
  if (origDocument === undefined) delete (globalThis as Record<string, unknown>).document;
  else (globalThis as Record<string, unknown>).document = origDocument;
  if (origFontFace === undefined) delete (globalThis as Record<string, unknown>).FontFace;
  else (globalThis as Record<string, unknown>).FontFace = origFontFace;
  if (origImage === undefined) delete (globalThis as Record<string, unknown>).Image;
  else (globalThis as Record<string, unknown>).Image = origImage;
  if (origWindow === undefined) delete (globalThis as Record<string, unknown>).window;
  else (globalThis as Record<string, unknown>).window = origWindow;
  if (origCaches === undefined) delete (globalThis as Record<string, unknown>).caches;
  else (globalThis as Record<string, unknown>).caches = origCaches;
  resetPeblFontCacheForTests();
  clearImageCache();
  clearAudioCaches();
});

describe('fetchWithRetry', () => {
  it('retries transient HTTP 500s and recovers cleanly', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      if (calls < 3) return new Response('err', { status: 500 });
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    const resp = await fetchWithRetry('/test/flaky', { retries: 2, baseDelayMs: 5 });
    assert.equal(resp.status, 200);
    assert.equal(await resp.text(), 'ok');
    assert.equal(calls, 3);
  });

  it('retries transient network TypeErrors and recovers cleanly', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) throw new TypeError('Failed to fetch');
      return new Response('recovered', { status: 200 });
    }) as typeof fetch;

    const resp = await fetchWithRetry('/test/netdrop', { retries: 2, baseDelayMs: 5 });
    assert.equal(resp.status, 200);
    assert.equal(await resp.text(), 'recovered');
    assert.equal(calls, 2);
  });

  it('never retries HTTP 404 or other 4xx responses', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const resp = await fetchWithRetry('/test/missing', { retries: 3, baseDelayMs: 5 });
    assert.equal(resp.status, 404);
    assert.equal(calls, 1);
  });

  it('honors AbortSignal immediately before fetch and during retry backoff', async () => {
    let calls = 0;
    const preAborted = new AbortController();
    preAborted.abort();
    globalThis.fetch = (async () => {
      calls++;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;

    await assert.rejects(
      () => fetchWithRetry('/test/aborted', { signal: preAborted.signal }),
      (err) => isAbortError(err),
    );
    assert.equal(calls, 0);

    // Abort during retry backoff delay
    const midAbort = new AbortController();
    globalThis.fetch = (async () => {
      calls++;
      setTimeout(() => midAbort.abort(), 15);
      return new Response('err', { status: 503 });
    }) as typeof fetch;

    const t0 = performance.now();
    await assert.rejects(
      () => fetchWithRetry('/test/abort-backoff', { retries: 3, baseDelayMs: 500, signal: midAbort.signal }),
      (err) => isAbortError(err),
    );
    assert.equal(calls, 1);
    assert.ok(performance.now() - t0 < 250, 'should abort backoff promptly without waiting 500ms');
  });
});

describe('Lazy on-demand PEBL font loading', () => {
  function setupFontMocks(fetchImpl: (url: string) => Promise<Response>) {
    const addedFonts: Array<{ family: string }> = [];
    const fetchedUrls: string[] = [];

    (globalThis as Record<string, unknown>).document = {
      hidden: false,
      fonts: {
        add: (f: { family: string }) => addedFonts.push(f),
      },
    };
    (globalThis as Record<string, unknown>).FontFace = class MockFontFace {
      family: string;
      source: unknown;
      constructor(family: string, source: unknown) {
        this.family = family;
        this.source = source;
      }
      async load() {
        return this;
      }
    };
    delete (globalThis as Record<string, unknown>).caches;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      fetchedUrls.push(u);
      return fetchImpl(u);
    }) as typeof fetch;

    return { addedFonts, fetchedUrls };
  }

  it('loads only the single requested font family and deduplicates concurrent requests', async () => {
    const { addedFonts, fetchedUrls } = setupFontMocks(
      async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    );

    assert.equal(resolvePeblFontFamily('VeraMono.ttf'), 'PEBL-DejaVuSansMono');
    assert.equal(resolvePeblFontFamily('DejaVuSans.ttf'), 'PEBL-DejaVuSans');

    const [a, b] = await Promise.all([
      ensureFontFamilyLoaded('DejaVuSans.ttf'),
      ensureFontFamilyLoaded('PEBL-DejaVuSans'),
    ]);
    assert.ok(a);
    assert.equal(a, b);
    assert.deepEqual(fetchedUrls, ['/pebl/media/fonts/DejaVuSans.ttf']);
    assert.equal(addedFonts.length, 1);
    assert.equal(addedFonts[0].family, 'PEBL-DejaVuSans');
  });

  it('evicts failed font loads and recovers on subsequent retry without poisoning', async () => {
    let failMode = true;
    const { addedFonts, fetchedUrls } = setupFontMocks(async () => {
      if (failMode) return new Response('err', { status: 404 });
      return new Response(new Uint8Array([4, 5, 6]), { status: 200 });
    });

    const first = await ensureFontFamilyLoaded('DejaVuSerif.ttf');
    assert.equal(first, null);
    assert.equal(addedFonts.length, 0);

    failMode = false;
    const loadedEvents: string[] = [];
    const unsub = onPeblFontLoaded((fam) => loadedEvents.push(fam));
    const second = await ensureFontFamilyLoaded('DejaVuSerif.ttf');
    unsub();

    assert.ok(second);
    assert.equal(addedFonts.length, 1);
    assert.deepEqual(loadedEvents, ['PEBL-DejaVuSerif']);
    assert.equal(fetchedUrls.length, 2);
  });

  it('does not eagerly load all 9 fonts in Canvas2DRenderer constructor; loads lazily on measureLabel', async () => {
    const { fetchedUrls } = setupFontMocks(
      async () => new Response(new Uint8Array([9, 8, 7]), { status: 200 }),
    );
    (globalThis as Record<string, unknown>).window = { devicePixelRatio: 1 };

    let fillRectCalls = 0;
    const fakeCtx = {
      font: '',
      fillStyle: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {},
      restore() {},
      setTransform() {},
      fillRect() { fillRectCalls++; },
      fillText() {},
      measureText(txt: string) { return { width: txt.length * 10 }; },
    };
    const fakeCanvas = {
      width: 1280,
      height: 800,
      style: { cursor: 'default' },
      getContext: () => fakeCtx,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    } as unknown as HTMLCanvasElement;

    const renderer = new Canvas2DRenderer(fakeCanvas);
    // Constructor must NOT fire any eager font fetches!
    assert.equal(fetchedUrls.length, 0);

    const win = new PWindow(new PColor(0, 0, 0), 800, 600);
    renderer.attachWindow(win);
    const font = new PFont('DejaVuSansMono.ttf', 0, new PColor(255, 255, 255), new PColor(0, 0, 0, 0), 20, 1);
    const lbl = new PLabel('Hello', font, (l) => renderer.measureLabel(l));
    win.addChild(lbl);

    // Wait for lazy font promise to settle and trigger re-measure/re-render
    await ensureFontFamilyLoaded('DejaVuSansMono.ttf');
    assert.deepEqual(fetchedUrls, ['/pebl/media/fonts/DejaVuSansMono.ttf']);
    assert.ok(fillRectCalls >= 1, 'should re-render attached window after lazy font loads');

    // Backward-compatible helper also loads only 1 font lazily (not 9)
    ensurePeblFontsLoaded('', 'PEBL-DejaVuSans');
    await ensureFontFamilyLoaded('PEBL-DejaVuSans');
    assert.equal(fetchedUrls.length, 2);

    renderer.dispose();
  });
});

describe('Bounded LRU image cache & parallel preloader', () => {
  function setupMockImage(behavior: (url: string, attempt: number) => 'ok' | 'error' | number) {
    const attempts = new Map<string, number>();
    let inFlight = 0;
    let peakInFlight = 0;

    (globalThis as Record<string, unknown>).Image = class MockImage {
      crossOrigin = '';
      naturalWidth = 100;
      naturalHeight = 80;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() { return this._src; }
      set src(val: string) {
        this._src = val;
        if (!val) return;
        const count = (attempts.get(val) ?? 0) + 1;
        attempts.set(val, count);
        const mode = behavior(val, count);
        inFlight++;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        const delay = typeof mode === 'number' ? mode : 2;
        setTimeout(() => {
          inFlight = Math.max(0, inFlight - 1);
          if (mode === 'error') this.onerror?.();
          else this.onload?.();
        }, delay);
      }
    };

    return {
      attempts,
      getPeakInFlight: () => peakInFlight,
    };
  }

  it('retries transient image load errors, caches successes, and evicts permanent failures', async () => {
    const { attempts } = setupMockImage((url, attempt) => {
      if (url === '/img/flaky.png') return attempt < 3 ? 'error' : 'ok';
      if (url === '/img/broken.png') return 'error';
      return 'ok';
    });

    const flaky = await loadCachedImage('/img/flaky.png', { retries: 3, baseDelayMs: 5 });
    assert.ok(flaky);
    assert.equal(flaky.width, 100);
    assert.equal(attempts.get('/img/flaky.png'), 3);

    // Subsequent call hits LRU cache with 0 additional loads
    const cached = await loadCachedImage('/img/flaky.png');
    assert.equal(cached, flaky);
    assert.equal(attempts.get('/img/flaky.png'), 3);

    // Permanent failure returns null and evicts from cache
    const broken = await loadCachedImage('/img/broken.png', { retries: 1, baseDelayMs: 5 });
    assert.equal(broken, null);
    assert.equal(getImageCacheSize(), 1);
  });

  it('bounds image cache to 250 entries via LRU eviction', async () => {
    setupMockImage(() => 'ok');
    for (let i = 0; i < 260; i++) {
      await loadCachedImage(`/img/card-${i}.png`, { retries: 0 });
    }
    assert.equal(getImageCacheSize(), 250);
  });

  it('preloadImageUrls enforces bounded concurrency and stops on AbortSignal', async () => {
    const { attempts, getPeakInFlight } = setupMockImage(() => 10);
    const urls = Array.from({ length: 20 }, (_, i) => `/img/p-${i}.png`);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 18);

    await preloadImageUrls(urls, { concurrency: 4, retries: 0, signal: ac.signal });
    assert.ok(getPeakInFlight() <= 4, `peak concurrency ${getPeakInFlight()} exceeded 4`);
    assert.ok(attempts.size < 20, `expected early abort to stop remaining preloads, loaded ${attempts.size}`);
  });
});

describe('LoadSound background preload & WebAudioBackend cross-run cache', () => {
  it('invokes audio.preload from LoadSound and LoadAudioFile builtins', async () => {
    const vfs = new MemoryFS();
    vfs.registerAssetUrl('audio/inst1.ogg', '/pebl/battery/dccs/audio/inst1.ogg');
    vfs.registerAssetUrl('audio/inst2.ogg', '/pebl/battery/dccs/audio/inst2.ogg');

    const preloadedPaths: string[] = [];
    const stubAudio: IAudioBackend = {
      preload(audio) {
        if (audio.spec.path) preloadedPaths.push(audio.spec.path);
      },
      async play() {},
      stop() {},
      dispose() {},
    };

    // Run via TsPeblRuntime? TsPeblRuntime uses HeadlessAudioBackend when headless,
    // so verify both via PeblEvaluator directly and via full runtime execution.
    const { parsePebl, PeblEvaluator, HeadlessRenderer, EventController } = await import('../index.js');
    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: stubAudio,
      events: new EventController({ autoReplyForTests: true }),
    });
    const ast = parsePebl(
      `define Start(p) {
        a1 <- LoadSound("audio/inst1.ogg")
        a2 <- LoadAudioFile("audio/inst2.ogg")
      }`,
      'audio-preload-test.pbl',
    );
    ev.loadProgram(ast, true);
    await ev.runStart([]);
    ev.dispose();

    assert.deepEqual(preloadedPaths, ['audio/inst1.ogg', 'audio/inst2.ogg']);

    // Also verify TsPeblRuntime still runs LoadSound cleanly in headless mode
    const rt = new TsPeblRuntime();
    const res = await rt.run({
      entryScript: 'audio-headless.pbl',
      entrySource: `define Start(p) { s <- LoadSound("audio/inst1.ogg") }`,
      headless: true,
      taskFiles: [{ path: 'audio/inst1.ogg', assetUrl: '/pebl/battery/dccs/audio/inst1.ogg' }],
    });
    assert.equal(res.exitCode, 0);
  });

  it('deduplicates preload + play fetches, retries transient 500s, and retains cross-run cache across dispose()', async () => {
    let fetchCount = 0;
    let decodeCount = 0;
    let startCount = 0;

    globalThis.fetch = (async () => {
      fetchCount++;
      if (fetchCount === 1) return new Response('err', { status: 500 });
      return new Response(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]), { status: 200 });
    }) as typeof fetch;

    class MockAudioContext {
      state = 'running';
      destination = {};
      async resume() {}
      async close() {}
      async decodeAudioData(arr: ArrayBuffer) {
        decodeCount++;
        return { duration: 0.2, byteLength: arr.byteLength } as unknown as AudioBuffer;
      }
      createBufferSource() {
        return {
          buffer: null as AudioBuffer | null,
          loop: false,
          onended: null as (() => void) | null,
          connect() {},
          start() {
            startCount++;
            setTimeout(() => this.onended?.(), 1);
          },
          stop() {},
        };
      }
    }

    (globalThis as Record<string, unknown>).window = {
      AudioContext: MockAudioContext,
    };

    const vfs = new MemoryFS();
    vfs.registerAssetUrl('audio/inst1.ogg', '/pebl/battery/dccs/audio/inst1.ogg');
    const sound = new PAudioOut({ type: 'file', path: 'audio/inst1.ogg' });

    const backend1 = new WebAudioBackend();
    // Duplicate preload calls must deduplicate into a single in-flight fetch (with 1 retry for the initial 500)
    backend1.preload(sound, vfs);
    backend1.preload(sound, vfs);

    // Calling play() while preload is in-flight joins the same fetch (no duplicate request!)
    await backend1.play(sound, true, vfs);
    assert.equal(fetchCount, 2, 'expected 1 failed attempt + 1 retry = 2 total fetches');
    assert.equal(decodeCount, 1);
    assert.equal(startCount, 1);
    assert.equal(getAudioCacheStats().rawEntries, 1);
    assert.equal(getAudioCacheStats().decodedEntries, 1);

    // Disposing backend1 must preserve cross-run raw & decoded caches
    backend1.dispose();
    assert.equal(getAudioCacheStats().rawEntries, 1);
    assert.equal(getAudioCacheStats().decodedEntries, 1);

    // A brand-new backend2 (second run) hits decoded cache directly: 0 fetch, 0 decode!
    const backend2 = new WebAudioBackend();
    await backend2.play(sound, true, vfs);
    assert.equal(fetchCount, 2, 'second run should make 0 network fetches');
    assert.equal(decodeCount, 1, 'second run should reuse decoded AudioBuffer');
    assert.equal(startCount, 2);
    backend2.dispose();
  });
});
