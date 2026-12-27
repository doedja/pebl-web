import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { create, shallowEqual } from '../store/createStore.js';
import {
  parseHashToRoute,
  routeToHash,
  routesEqual,
  syncRouteFromHash,
  useAppStore,
  type AppRoute,
} from '../store/useAppStore.js';
import {
  CATALOG_CACHE_KEY,
  prepareCatalog,
  useCatalogStore,
} from '../store/useCatalogStore.js';
import type { BatteryCatalog, UpstreamLock } from '../types/catalog.js';

function makeSampleCatalog(overrides: Partial<BatteryCatalog> = {}): BatteryCatalog {
  return {
    generatedAt: '2026-12-27T12:00:00.000Z',
    upstreamCommit: 'eb22a0725d765a0597a4905920ad3c603b1c9ae8',
    peblVersion: '2.4',
    totalTasks: 2,
    coreTasks: 1,
    domains: { Attention: 1, 'Executive Function': 1 },
    tasks: [
      {
        id: 'stroop-color',
        name: 'Color Stroop',
        entryScript: 'color-stroop.pbl',
        entryPath: '/pebl/battery/stroop-color/color-stroop.pbl',
        domain: 'Attention',
        isCore: true,
        readiness: 'verified',
        description: 'Classic Stroop interference task.',
        languages: ['en', 'es'],
        params: [],
        files: ['color-stroop.pbl'],
        sizeBytes: 12000,
      },
      {
        id: 'PCST',
        name: 'Card Sorting Task',
        entryScript: 'PCST.pbl',
        entryPath: '/pebl/battery/PCST/PCST.pbl',
        domain: 'Executive Function',
        isCore: false,
        readiness: 'parsed',
        description: 'Wisconsin-style card sorting.',
        languages: ['en'],
        params: [],
        files: ['PCST.pbl'],
        sizeBytes: 90000,
      },
    ],
    ...overrides,
  };
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size; },
  };
}

describe('createStore & shallowEqual', () => {
  it('compares primitives, NaN, arrays, and plain objects shallowly', () => {
    assert.equal(shallowEqual(1, 1), true);
    assert.equal(shallowEqual(NaN, NaN), true);
    assert.equal(shallowEqual(0, -0), false);
    assert.equal(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'x' }), true);
    assert.equal(shallowEqual({ a: 1, b: 'x' }, { a: 1, b: 'y' }), false);
    assert.equal(shallowEqual({ a: 1 }, { a: 1, b: undefined }), false);
    assert.equal(shallowEqual([1, 2, 3], [1, 2, 3]), true);
    assert.equal(shallowEqual([1, 2], [1, 2, 3]), false);
    assert.equal(shallowEqual({ a: [] }, { a: [] }), false);
  });

  it('bails out of subscriber notifications when setState writes identical values', () => {
    const store = create(() => ({ count: 1, name: 'alpha' }));
    let calls = 0;
    const unsub = store.subscribe(() => { calls++; });
    store.setState({ count: 1 });
    assert.equal(calls, 0);
    store.setState({ count: 2 });
    assert.equal(calls, 1);
    assert.equal(store.getState().count, 2);
    assert.equal(store.getState().name, 'alpha');
    store.setState({ count: 2, name: 'alpha' });
    assert.equal(calls, 1);
    unsub();
  });
});

describe('useAppStore navigation & route equality', () => {
  it('checks routesEqual accurately across route variants and param key orders', () => {
    const r1: AppRoute = { page: 'run', taskId: 'stroop-color', subject: '101', lang: 'en', params: { a: 1, b: 'x' } };
    const r2: AppRoute = { page: 'run', taskId: 'stroop-color', subject: '101', lang: 'en', params: { b: 'x', a: 1 } };
    const r3: AppRoute = { page: 'run', taskId: 'stroop-color', subject: '101', lang: 'en', params: { a: 2, b: 'x' } };
    assert.equal(routesEqual(r1, r2), true);
    assert.equal(routesEqual(r1, r3), false);
    assert.equal(routesEqual({ page: 'scales' }, { page: 'scales', mode: 'library' }), true);
    assert.equal(routesEqual({ page: 'studio', taskId: 'PCST' }, { page: 'studio', taskId: 'PCST' }), true);
    assert.equal(routesEqual({ page: 'studio', taskId: 'PCST' }, { page: 'studio' }), false);
  });

  it('deduplicates identical navigate() and syncRouteFromHash() transitions', () => {
    useAppStore.setState({ route: { page: 'battery' } });
    let notifications = 0;
    const unsub = useAppStore.subscribe(() => { notifications++; });
    try {
      useAppStore.getState().navigate({ page: 'battery' });
      assert.equal(notifications, 0);

      useAppStore.getState().navigate({ page: 'studies' });
      assert.equal(notifications, 1);
      assert.deepEqual(useAppStore.getState().route, { page: 'studies' });

      // Duplicate hashchange for the exact same route must not trigger a second render
      syncRouteFromHash(routeToHash({ page: 'studies' }));
      assert.equal(notifications, 1);

      // New hash updates cleanly
      syncRouteFromHash('#/studio/PCST');
      assert.equal(notifications, 2);
      assert.deepEqual(useAppStore.getState().route, parseHashToRoute('#/studio/PCST'));
    } finally {
      unsub();
      useAppStore.setState({ route: { page: 'battery' } });
    }
  });
});

describe('useCatalogStore startup, cache, offline resilience, and lazy lock', () => {
  const origFetch = globalThis.fetch;
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (!origLocalStorageDesc) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', origLocalStorageDesc);
    }
    useCatalogStore.setState({
      catalog: null,
      parity: null,
      lock: null,
      loading: false,
      error: null,
    });
  });

  it('precomputes lowercase _searchText in prepareCatalog', () => {
    const prepared = prepareCatalog(makeSampleCatalog());
    assert.ok(prepared.tasks[0]._searchText?.includes('stroop-color'));
    assert.ok(prepared.tasks[0]._searchText?.includes('color stroop'));
    assert.ok(prepared.tasks[1]._searchText?.includes('pcst'));
  });

  it('loads only battery-catalog.json on startup (never upstream.lock.json) and supports retry after failure', async () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });

    const requestedUrls: string[] = [];
    let shouldFail = true;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (shouldFail) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(makeSampleCatalog()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    // 1. Cold offline failure sets error state
    await useCatalogStore.getState().loadAll();
    assert.equal(useCatalogStore.getState().catalog, null);
    assert.equal(useCatalogStore.getState().loading, false);
    assert.match(useCatalogStore.getState().error ?? '', /Failed to fetch/);
    assert.deepEqual(requestedUrls, [
      '/pebl/battery-catalog.json',
      '/pebl/battery-catalog.json',
      '/pebl/battery-catalog.json',
    ]);

    // 2. Retry succeeds and never blocks on upstream.lock.json
    shouldFail = false;
    await useCatalogStore.getState().loadAll(true);
    assert.equal(useCatalogStore.getState().error, null);
    assert.equal(useCatalogStore.getState().catalog?.totalTasks, 2);
    assert.ok(useCatalogStore.getState().catalog?.tasks[0]._searchText?.includes('stroop'));
    assert.equal(requestedUrls.some((u) => u.includes('upstream.lock.json')), false);
  });

  it('hydrates immediately from localStorage cache when offline and revalidates in background when online', async () => {
    const storage = createMemoryStorage();
    const cachedCat = makeSampleCatalog({ generatedAt: '2026-12-26T00:00:00.000Z' });
    storage.setItem(CATALOG_CACHE_KEY, JSON.stringify(cachedCat));
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });

    // Offline reload with cached catalog must NOT error
    globalThis.fetch = (async () => {
      throw new TypeError('Network offline');
    }) as typeof fetch;

    await useCatalogStore.getState().loadAll();
    assert.equal(useCatalogStore.getState().error, null);
    assert.equal(useCatalogStore.getState().catalog?.generatedAt, '2026-12-26T00:00:00.000Z');
    assert.equal(useCatalogStore.getState().catalog?.tasks.length, 2);

    // Reset store and reload online with newer catalog -> stale-while-revalidate updates to newer version
    useCatalogStore.setState({ catalog: null, loading: false, error: null });
    const newerCat = makeSampleCatalog({ generatedAt: '2026-12-27T18:00:00.000Z', upstreamCommit: '111122223333' });
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(newerCat), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await useCatalogStore.getState().loadAll();
    // Immediately hydrated from cache synchronously before background fetch completes
    assert.equal(useCatalogStore.getState().catalog?.generatedAt, '2026-12-26T00:00:00.000Z');
    // Allow background revalidation microtasks to settle
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(useCatalogStore.getState().catalog?.generatedAt, '2026-12-27T18:00:00.000Z');
    assert.equal(useCatalogStore.getState().catalog?.upstreamCommit, '111122223333');
  });

  it('lazily loads upstream.lock.json via loadLock() and deduplicates concurrent requests', async () => {
    let lockFetchCount = 0;
    const sampleLock: UpstreamLock = {
      repo: 'stmueller/pebl',
      branch: 'master',
      commitSha: 'eb22a0725d765a0597a4905920ad3c603b1c9ae8',
      commitDate: '2026-12-27',
      peblVersion: '2.4',
      syncedAt: '2026-12-27T12:00:00.000Z',
      counts: {
        batteryTasks: 130,
        coreTasks: 39,
        peblLibFiles: 12,
        mediaFiles: 50,
        rgbColors: 752,
        upstreamBuiltins: 288,
      },
    };
    globalThis.fetch = (async (input: string | URL | Request) => {
      assert.equal(String(input), '/pebl/upstream.lock.json');
      lockFetchCount++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(JSON.stringify(sampleLock), { status: 200 });
    }) as typeof fetch;

    await Promise.all([
      useCatalogStore.getState().loadLock(),
      useCatalogStore.getState().loadLock(),
    ]);
    assert.equal(lockFetchCount, 1);
    assert.equal(useCatalogStore.getState().lock?.commitSha, sampleLock.commitSha);
  });
});
