import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { clearImageCache, isAbortError } from '@pebl-web/engine';
import {
  filterMediaSettingsFiles,
  filterTaskTextFiles,
  loadBatteryTaskBundle,
  loadMediaSettingsFiles,
  loadPeblManifest,
  loadSharedTextFiles,
  loadTaskEntrySource,
  resetTaskLoaderCaches,
  selectTaskImagesToPreload,
  setActiveAssetCacheVersion,
} from '../src/lib/taskLoader.ts';
import type { BatteryTaskMeta, PeblLibManifest } from '../src/types/catalog.ts';

const origFetch = globalThis.fetch;
const origCaches = (globalThis as Record<string, unknown>).caches;
const origImage = (globalThis as Record<string, unknown>).Image;

afterEach(() => {
  globalThis.fetch = origFetch;
  if (origCaches === undefined) delete (globalThis as Record<string, unknown>).caches;
  else (globalThis as Record<string, unknown>).caches = origCaches;
  if (origImage === undefined) delete (globalThis as Record<string, unknown>).Image;
  else (globalThis as Record<string, unknown>).Image = origImage;
  resetTaskLoaderCaches();
  clearImageCache();
});

function createMockCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>();
  const storage = {
    async open(name: string) {
      let map = buckets.get(name);
      if (!map) {
        map = new Map<string, Response>();
        buckets.set(name, map);
      }
      return {
        async match(req: string | Request) {
          const key = typeof req === 'string' ? req : req.url;
          const resp = map!.get(key);
          return resp ? resp.clone() : undefined;
        },
        async put(req: string | Request, resp: Response) {
          const key = typeof req === 'string' ? req : req.url;
          map!.set(key, resp.clone());
        },
      };
    },
    async keys() {
      return Array.from(buckets.keys());
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
    async match(req: string | Request) {
      const key = typeof req === 'string' ? req : req.url;
      for (const map of buckets.values()) {
        const hit = map.get(key);
        if (hit) return hit.clone();
      }
      return undefined;
    },
  };
  return { storage, buckets };
}

const SAMPLE_MANIFEST: PeblLibManifest = {
  generatedAt: '2026-12-27T12:36:53.282Z',
  upstreamCommit: 'eb22a0725d765a0597a4905920ad3c603b1c9ae8',
  autoload: ['Utility.pbl', 'Layout.pbl'],
  allFiles: ['Utility.pbl', 'Layout.pbl'],
  settingsFiles: [
    'media/settings/default-layout.json',
    'media/settings/response-modes.json',
    'media/settings/response-modes/README.md',
    'media/settings/response-modes/response-modes-ar.json',
    'media/settings/response-modes/response-modes-de.json',
    'media/settings/response-modes/response-modes-es.json',
    'media/settings/response-modes/response-modes-fr.json',
    'media/settings/response-modes/response-modes-ja.json',
    'media/settings/response-modes/response-modes-zh.json',
  ],
  sharedMediaFiles: [
    { path: 'media/text/Letters.txt', basename: 'Letters.txt', url: '/pebl/media/text/Letters.txt' },
    { path: 'media/sounds/correct.ogg', basename: 'correct.ogg', url: '/pebl/media/sounds/correct.ogg' },
  ],
};

function makeTask(overrides: Partial<BatteryTaskMeta> = {}): BatteryTaskMeta {
  return {
    id: 'stroop-color',
    name: 'Color Stroop',
    entryScript: 'color-stroop.pbl',
    entryPath: '/pebl/battery/stroop-color/color-stroop.pbl',
    domain: 'Executive Function',
    isCore: true,
    description: 'Stroop',
    languages: ['en', 'de', 'fr'],
    params: [],
    files: [
      'color-stroop.pbl',
      'color-stroop.pbl.about.txt',
      'color-stroop.pbl.png',
      'README.md',
      'params/color-stroop.pbl.schema.json',
      'translations/color-stroop.pbl-de.json',
      'translations/color-stroop.pbl-en.json',
      'translations/color-stroop.pbl-fr.json',
    ],
    sizeBytes: 50_000,
    ...overrides,
  };
}

describe('taskLoader filtering rules', () => {
  it('excludes README.md and all unused language settings for en, and includes active lang for de', () => {
    const enFiles = filterMediaSettingsFiles(SAMPLE_MANIFEST.settingsFiles, 'en');
    assert.deepEqual(enFiles, [
      'media/settings/default-layout.json',
      'media/settings/response-modes.json',
    ]);

    const deFiles = filterMediaSettingsFiles(SAMPLE_MANIFEST.settingsFiles, 'de');
    assert.deepEqual(deFiles, [
      'media/settings/default-layout.json',
      'media/settings/response-modes.json',
      'media/settings/response-modes/response-modes-de.json',
    ]);
  });

  it('excludes *.about.txt, README*, unused JSON translations, and unused non-JSON iowa labels-*.txt', () => {
    const iowaTask = makeTask({
      id: 'iowa',
      entryScript: 'iowa.pbl',
      entryPath: '/pebl/battery/iowa/iowa.pbl',
      files: [
        'iowa.pbl',
        'iowa.pbl.about.txt',
        'iowa.pbl.png',
        'README.txt',
        'params/iowa.pbl.schema.json',
        'translations/iowa.pbl-en.json',
        'translations/iowa.pbl-de.json',
        'translations/iowa.pbl-fr.json',
        'translations/labels-en-keyboard.txt',
        'translations/labels-en-mouse.txt',
        'translations/labels-de-keyboard.txt',
        'translations/labels-de-mouse.txt',
        'translations/labels-cn-keyboard.txt',
        'translations/labels-es-mouse.txt',
        'translations/labels-pl-mouse.txt',
      ],
    });

    const enTexts = filterTaskTextFiles(iowaTask, 'en');
    assert.deepEqual(enTexts, [
      'params/iowa.pbl.schema.json',
      'translations/iowa.pbl-en.json',
      'translations/labels-en-keyboard.txt',
      'translations/labels-en-mouse.txt',
    ]);

    const deTexts = filterTaskTextFiles(iowaTask, 'de');
    assert.deepEqual(deTexts, [
      'params/iowa.pbl.schema.json',
      'translations/iowa.pbl-en.json',
      'translations/iowa.pbl-de.json',
      'translations/labels-en-keyboard.txt',
      'translations/labels-en-mouse.txt',
      'translations/labels-de-keyboard.txt',
      'translations/labels-de-mouse.txt',
    ]);
  });

  it('selects raster task images for preloading while skipping thumbnails (*.pbl.png), SVGs, and giant corpora (emgonogo)', () => {
    const bcstTask = makeTask({
      id: 'bcst',
      entryScript: 'cardsort.pbl',
      entryPath: '/pebl/battery/bcst/cardsort.pbl',
      sizeBytes: 670_285,
      files: [
        'cardsort.pbl',
        'cardsort.pbl.png',
        'png/RedCircle1.png',
        'png/BlueStar2.png',
        'svg/RedCircle1.svg',
      ],
    });
    assert.deepEqual(selectTaskImagesToPreload(bcstTask), [
      '/pebl/battery/bcst/png/RedCircle1.png',
      '/pebl/battery/bcst/png/BlueStar2.png',
    ]);

    const emgonogoTask = makeTask({
      id: 'emgonogo',
      entryScript: 'emgonogo.pbl',
      entryPath: '/pebl/battery/emgonogo/emgonogo.pbl',
      sizeBytes: 11_118_167,
      files: [
        'emgonogo.pbl',
        ...Array.from({ length: 194 }, (_, i) => `images/face_${i}.jpg`),
      ],
    });
    assert.deepEqual(selectTaskImagesToPreload(emgonogoTask), []);
  });
});

describe('taskLoader resilience, non-poisoning cache, Wave 3 parallelism, Cache Storage & abort', () => {
  it('never permanently poisons manifest, settings, or shared text caches on failure', async () => {
    delete (globalThis as Record<string, unknown>).caches;

    // 1. Manifest network error clears cache so next call succeeds
    let failManifest = true;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('pebl-lib-manifest.json')) {
        if (failManifest) throw new TypeError('offline');
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    await assert.rejects(() => loadPeblManifest());
    failManifest = false;
    const manifest = await loadPeblManifest();
    assert.equal(manifest.upstreamCommit, SAMPLE_MANIFEST.upstreamCommit);

    // 2. Settings persistent 500 throws and evicts cache so subsequent healthy call succeeds
    let failSettings = true;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('response-modes.json') && failSettings) {
        return new Response('err', { status: 500 });
      }
      return new Response('{"modes":{}}', { status: 200 });
    }) as typeof fetch;

    await assert.rejects(() => loadMediaSettingsFiles('en'));
    failSettings = false;
    const settings = await loadMediaSettingsFiles('en');
    assert.equal(settings.length, 2);

    // 3. Shared text persistent 500 throws and evicts cache so subsequent healthy call succeeds
    let failShared = true;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('Letters.txt') && failShared) {
        return new Response('err', { status: 500 });
      }
      return new Response('A\nB\nC\n', { status: 200 });
    }) as typeof fetch;

    await assert.rejects(() => loadSharedTextFiles());
    failShared = false;
    const shared = await loadSharedTextFiles();
    assert.equal(shared.length, 2);
  });

  it('starts task text fetches in parallel with manifest (no Wave 3 sequential barrier)', async () => {
    delete (globalThis as Record<string, unknown>).caches;
    let releaseManifest!: () => void;
    const manifestGate = new Promise<void>((r) => { releaseManifest = r; });
    const startedBeforeManifest: string[] = [];
    let manifestResolved = false;

    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (!manifestResolved) startedBeforeManifest.push(u);
      if (u.includes('pebl-lib-manifest.json')) {
        await manifestGate;
        manifestResolved = true;
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response('define Start(p){}', { status: 200 });
    }) as typeof fetch;

    const p = loadBatteryTaskBundle(makeTask(), 'en');
    await new Promise((r) => setTimeout(r, 15));

    // Entry script AND task translation/schema must already be fetching BEFORE manifest resolves!
    assert.ok(startedBeforeManifest.some((u) => u.includes('color-stroop.pbl')));
    assert.ok(startedBeforeManifest.some((u) => u.includes('color-stroop.pbl-en.json')));
    assert.ok(startedBeforeManifest.some((u) => u.includes('color-stroop.pbl.schema.json')));

    releaseManifest();
    const bundle = await p;
    assert.equal(bundle.entryScript, 'color-stroop.pbl');
  });

  it('caches bundles in memory and in versioned Cache Storage for 0-network F5 reload & offline', async () => {
    const { storage, buckets } = createMockCacheStorage();
    (globalThis as Record<string, unknown>).caches = storage;

    let netCalls = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      netCalls++;
      const u = String(url);
      if (u.includes('pebl-lib-manifest.json')) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response(`content:${u}`, { status: 200 });
    }) as typeof fetch;

    const task = makeTask();
    const b1 = await loadBatteryTaskBundle(task, 'en');
    assert.equal(b1.entryScript, 'color-stroop.pbl');
    const coldNetCalls = netCalls;
    assert.ok(coldNetCalls > 0);
    assert.ok(buckets.has(`pebl-assets-${SAMPLE_MANIFEST.upstreamCommit}`));

    // In-memory warm repeat: 0 network calls even when offline!
    globalThis.fetch = (async () => {
      throw new TypeError('Network is offline');
    }) as typeof fetch;
    const b2 = await loadBatteryTaskBundle(task, 'en');
    assert.equal(b2, b1);

    // Simulate F5 reload (wipe in-memory caches while preserving Cache Storage) + stay OFFLINE!
    resetTaskLoaderCaches();
    const b3 = await loadBatteryTaskBundle(task, 'en');
    assert.equal(b3.entrySource, b1.entrySource);
    assert.equal(b3.libraries.length, 2);

    // Upstream sync version bump invalidates old bucket automatically
    setActiveAssetCacheVersion('new-commit-9999');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(buckets.has(`pebl-assets-${SAMPLE_MANIFEST.upstreamCommit}`), false);
  });

  it('cancels early-exit fetches cleanly via AbortSignal with zero zombie requests', async () => {
    delete (globalThis as Record<string, unknown>).caches;
    const tspTask = makeTask({
      id: 'tsp',
      entryScript: 'tsp.pbl',
      entryPath: '/pebl/battery/tsp/tsp.pbl',
      files: [
        'tsp.pbl',
        ...Array.from({ length: 40 }, (_, i) => `tours/tour-${i}.txt`),
      ],
    });

    let started = 0;
    let aborted = 0;
    globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
      started++;
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => {
          const u = String(url);
          if (u.includes('pebl-lib-manifest.json')) {
            resolve(new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 }));
          } else {
            resolve(new Response('ok', { status: 200 }));
          }
        }, 50);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          aborted++;
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }) as typeof fetch;

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 15);
    await assert.rejects(
      () => loadBatteryTaskBundle(tspTask, 'en', ac.signal),
      (err) => isAbortError(err),
    );
    const countAtAbort = started;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(started, countAtAbort, 'no additional zombie requests should start after abort');
    assert.ok(started < 20, `bounded concurrency + abort should prevent dumping all 40+ requests (started=${started})`);
    assert.ok(aborted > 0, 'in-flight requests should receive abort signal');
  });

  it('loadTaskEntrySource fetches ONLY the single .pbl entry script (1 request)', async () => {
    delete (globalThis as Record<string, unknown>).caches;
    const urls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response('define Start(p) { Print("hi") }', { status: 200 });
    }) as typeof fetch;

    const res = await loadTaskEntrySource(makeTask());
    assert.equal(res.entryScript, 'color-stroop.pbl');
    assert.match(res.entrySource, /define Start/);
    assert.deepEqual(urls, ['/pebl/battery/stroop-color/color-stroop.pbl']);
  });

  it('clears aborted SharedResource generation synchronously for StrictMode / same-tick relaunch', async () => {
    delete (globalThis as Record<string, unknown>).caches;
    let callCount = 0;
    const resolvers: Array<() => void> = [];
    globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
      const attempt = ++callCount;
      return new Promise<Response>((resolve, reject) => {
        const onAbort = () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        };
        init?.signal?.addEventListener('abort', onAbort, { once: true });
        resolvers.push(() => {
          init?.signal?.removeEventListener('abort', onAbort);
          if (!init?.signal?.aborted) {
            resolve(
              new Response(JSON.stringify({ ...SAMPLE_MANIFEST, upstreamCommit: `attempt-${attempt}` }), {
                status: 200,
              }),
            );
          }
        });
      });
    }) as typeof fetch;

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const ac3 = new AbortController();

    const p1 = loadPeblManifest(ac1.signal);
    const p2 = loadPeblManifest(ac2.signal);
    const check1 = assert.rejects(() => p1, (err) => isAbortError(err));
    const check2 = assert.rejects(() => p2, (err) => isAbortError(err));
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(callCount, 1);

    // Abort all waiters and immediately relaunch synchronously in the same tick
    ac1.abort();
    ac2.abort();
    const p3 = loadPeblManifest(ac3.signal);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(callCount, 2, 'same-tick relaunch must start a fresh non-aborted fetch generation');

    for (const done of resolvers) done();

    await check1;
    await check2;
    const manifest = await p3;
    assert.equal(manifest.upstreamCommit, 'attempt-2');
  });
});
