import { fetchWithRetry } from '@pebl-web/engine/net';
import { setActiveAssetCacheVersion } from '../lib/assetCacheVersion';
import { create } from './createStore.js';
import type { BatteryCatalog, ParityReport, UpstreamLock } from '../types/catalog';

export const CATALOG_CACHE_KEY = 'pebl-web-catalog-cache-v1';
const CATALOG_CACHE_NAME = 'pebl-catalog-v1';

export function prepareCatalog(catalog: BatteryCatalog): BatteryCatalog {
  for (let i = 0; i < catalog.tasks.length; i++) {
    const t = catalog.tasks[i];
    if (!t._searchText) {
      t._searchText = `${t.id} ${t.name} ${t.domain} ${t.description}`.toLowerCase();
    }
  }
  return catalog;
}

function getSafeStorage(): Storage | null {
  try {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    if (desc && typeof desc.get === 'function' && typeof window === 'undefined') return null;
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readCachedCatalog(): BatteryCatalog | null {
  const storage = getSafeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BatteryCatalog;
    if (!parsed || !Array.isArray(parsed.tasks)) return null;
    return prepareCatalog(parsed);
  } catch {
    return null;
  }
}

function writeCachedCatalogDeferred(rawJson: string): void {
  const storage = getSafeStorage();
  if (!storage) return;
  const persist = () => {
    try {
      storage.setItem(CATALOG_CACHE_KEY, rawJson);
    } catch {
      // Ignore quota / private-mode storage errors
    }
  };
  if (typeof setTimeout === 'function') {
    setTimeout(persist, 400);
  } else {
    persist();
  }
}

async function readCachedJson<T>(url: string): Promise<T | null> {
  try {
    if (typeof caches === 'undefined' || typeof caches.open !== 'function') return null;
    const cache = await caches.open(CATALOG_CACHE_NAME);
    const hit = await cache.match(url);
    if (hit && hit.ok) return (await hit.json()) as T;
  } catch {
    // ignore Cache Storage errors
  }
  return null;
}

async function writeCachedResponse(url: string, resp: Response): Promise<void> {
  try {
    if (!resp.ok || typeof caches === 'undefined' || typeof caches.open !== 'function') return;
    const cache = await caches.open(CATALOG_CACHE_NAME);
    await cache.put(url, resp);
  } catch {
    // ignore Cache Storage errors
  }
}

interface CatalogState {
  catalog: BatteryCatalog | null;
  parity: ParityReport | null;
  lock: UpstreamLock | null;
  loading: boolean;
  error: string | null;
  loadAll: (force?: boolean) => Promise<void>;
  loadLock: () => Promise<void>;
  loadParity: () => Promise<void>;
}

let lockLoadingPromise: Promise<void> | null = null;
let parityLoadingPromise: Promise<void> | null = null;

export const useCatalogStore = create<CatalogState>((set, get) => ({
  catalog: null,
  parity: null,
  lock: null,
  loading: false,
  error: null,
  loadAll: async (force = false) => {
    if (!force && (get().catalog || get().loading)) return;

    // Stale-while-revalidate: hydrate instantly from localStorage cache on repeat/offline loads
    const cached = !force && !get().catalog ? readCachedCatalog() : null;
    if (cached) {
      set({ catalog: cached, loading: false, error: null });
      // Silently revalidate in the background without blocking startup or clobbering offline cache
      void fetch('/pebl/battery-catalog.json')
        .then(async (resp) => {
          if (!resp.ok) return;
          const rawText = await resp.text();
          const fresh = prepareCatalog(JSON.parse(rawText) as BatteryCatalog);
          const cur = get().catalog;
          if (
            !cur ||
            cur.generatedAt !== fresh.generatedAt ||
            cur.upstreamCommit !== fresh.upstreamCommit ||
            cur.totalTasks !== fresh.totalTasks
          ) {
            set({ catalog: fresh });
          }
          writeCachedCatalogDeferred(rawText);
        })
        .catch(() => {
          // Offline or transient network error — keep cached catalog visible
        });
      return;
    }

    set({ loading: true, error: null });
    try {
      // Fetch only battery-catalog.json on startup; upstream.lock.json is loaded lazily by SettingsPage
      const catResp = await fetchWithRetry('/pebl/battery-catalog.json', { retries: 2, baseDelayMs: 80 });
      if (!catResp.ok) throw new Error(`Failed to load battery catalog (${catResp.status})`);
      const catClone = typeof catResp.clone === 'function' ? catResp.clone() : null;
      const rawText = await catResp.text();
      const catalog = prepareCatalog(JSON.parse(rawText) as BatteryCatalog);
      setActiveAssetCacheVersion(catalog.upstreamCommit || catalog.generatedAt);
      if (catClone) void writeCachedResponse('/pebl/battery-catalog.json', catClone);
      set({ catalog, loading: false, error: null });
      writeCachedCatalogDeferred(rawText);
    } catch (err) {
      // Offline fallback: serve last cached catalog if available
      const cachedCatalog = await readCachedJson<BatteryCatalog>('/pebl/battery-catalog.json');
      if (cachedCatalog) {
        const cachedLock = await readCachedJson<UpstreamLock>('/pebl/upstream.lock.json');
        setActiveAssetCacheVersion(cachedCatalog.upstreamCommit || cachedCatalog.generatedAt);
        set({ catalog: cachedCatalog, lock: cachedLock, loading: false, error: null });
        return;
      }
      set({ error: (err as Error).message, loading: false });
    }
  },
  loadLock: async () => {
    if (get().lock) return;
    if (!lockLoadingPromise) {
      lockLoadingPromise = fetch('/pebl/upstream.lock.json')
        .then(async (resp) => {
          if (resp.ok) {
            const lock = (await resp.json()) as UpstreamLock;
            set({ lock });
          }
        })
        .catch(() => {
          // ignore fetch failure
        })
        .finally(() => {
          lockLoadingPromise = null;
        });
    }
    return lockLoadingPromise;
  },
  loadParity: async () => {
    if (get().parity) return;
    if (!parityLoadingPromise) {
      parityLoadingPromise = fetchWithRetry('/pebl/parity-report.json', { retries: 1, baseDelayMs: 80 })
        .then(async (resp) => {
          if (resp.ok) {
            const parity = (await resp.json()) as ParityReport;
            set({ parity });
          }
        })
        .catch(() => {
          // ignore fetch failure
        })
        .finally(() => {
          parityLoadingPromise = null;
        });
    }
    return parityLoadingPromise;
  },
}));
