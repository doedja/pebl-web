import {
  createAbortError,
  fetchWithRetry,
  isAbortError,
  preloadImageUrls,
} from '@pebl-web/engine';
import {
  getActiveAssetCacheVersion,
  onAssetCacheVersionChange,
  resetActiveAssetCacheVersion,
  setActiveAssetCacheVersion,
} from './assetCacheVersion';
import type { BatteryTaskMeta, PeblLibManifest } from '../types/catalog';

export { fetchWithRetry, setActiveAssetCacheVersion };

const ASSET_CACHE_PREFIX = 'pebl-assets-';
const MAX_TASK_BUNDLE_CACHE_ENTRIES = 20;
const MAX_PRELOAD_IMAGES = 120;
const MAX_PRELOAD_TASK_BYTES = 3_500_000;
const MAX_SMALL_IMAGE_COUNT_OVERRIDE = 20;
const FETCH_CONCURRENCY = 6;

const TEXT_EXT_RE = /\.(json|csv|txt|schema|pbl|css|xml|md)$/i;
const ASSET_EXT_RE = /\.(png|jpg|jpeg|gif|bmp|webp|svg|wav|ogg|mp3|ttf|otf)$/i;
const RASTER_IMAGE_EXT_RE = /\.(png|jpg|jpeg|gif|bmp|webp)$/i;
const ABOUT_TXT_RE = /\.about\.txt$/i;
const README_FILE_RE = /(?:^|\/)README(?:\.[^/]*)?$/i;
const THUMBNAIL_PNG_RE = /\.pbl\.png$/i;

let openCachePromise: Promise<Cache | null> | null = null;
let openedCacheVersion: string | null = null;
const pendingCacheWrites: Array<{ url: string; response: Response }> = [];

function getCacheStorage(): CacheStorage | null {
  try {
    if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
      return caches;
    }
  } catch {
    // Sandboxed iframes or opaque origins may throw SecurityError
  }
  return null;
}

function normalizeLang(requestedLang = 'en'): { lang: string; baseLang: string } {
  const lang = (requestedLang || 'en').toLowerCase().trim() || 'en';
  const baseLang = lang.split(/[-_]/)[0] || 'en';
  return { lang, baseLang };
}

function encodePathSegments(rel: string): string {
  return rel
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function openActiveAssetCache(): Promise<Cache | null> {
  const version = getActiveAssetCacheVersion();
  if (!version) return null;
  if (openCachePromise && openedCacheVersion === version) {
    return openCachePromise;
  }
  const storage = getCacheStorage();
  if (!storage) return null;
  openedCacheVersion = version;
  openCachePromise = storage.open(`${ASSET_CACHE_PREFIX}${version}`).catch(() => null);
  return openCachePromise;
}

async function pruneStaleAssetCaches(keepVersion: string): Promise<void> {
  const storage = getCacheStorage();
  if (!storage || typeof storage.keys !== 'function' || typeof storage.delete !== 'function') return;
  const keepName = `${ASSET_CACHE_PREFIX}${keepVersion}`;
  try {
    const keys = await storage.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith(ASSET_CACHE_PREFIX) && k !== keepName)
        .map((k) => storage.delete(k).catch(() => false)),
    );
  } catch {
    // ignore Cache Storage cleanup errors
  }
}

async function flushPendingCacheWrites(): Promise<void> {
  if (pendingCacheWrites.length === 0) return;
  const cache = await openActiveAssetCache();
  if (!cache) return;
  const batch = pendingCacheWrites.splice(0, pendingCacheWrites.length);
  await Promise.all(
    batch.map(({ url, response }) => cache.put(url, response).catch(() => {})),
  );
}

onAssetCacheVersionChange((norm, changed) => {
  openCachePromise = null;
  openedCacheVersion = null;
  if (!norm) return;
  if (changed) {
    // Upstream sync version changed mid-session: drop stale in-memory caches
    resetInMemoryTaskLoaderCaches();
  }
  void flushPendingCacheWrites();
  void pruneStaleAssetCaches(norm);
});

async function matchCachedAsset(
  url: string,
  allowAnyVersionFallback = false,
): Promise<Response | null> {
  const storage = getCacheStorage();
  if (!storage) return null;

  try {
    if (getActiveAssetCacheVersion()) {
      const cache = await openActiveAssetCache();
      if (!cache) return null;
      const hit = await cache.match(url);
      return hit && hit.ok ? hit : null;
    }

    if (allowAnyVersionFallback && typeof storage.keys === 'function') {
      const keys = await storage.keys();
      const assetKeys = keys.filter((k) => k.startsWith(ASSET_CACHE_PREFIX));
      // Prefer versioned manifest caches over the fallback fonts-only bucket
      assetKeys.sort((a, b) => {
        const aFonts = a === `${ASSET_CACHE_PREFIX}fonts` ? 1 : 0;
        const bFonts = b === `${ASSET_CACHE_PREFIX}fonts` ? 1 : 0;
        return aFonts - bFonts;
      });
      for (const key of assetKeys) {
        const cache = await storage.open(key);
        const hit = await cache.match(url);
        if (hit && hit.ok) {
          const suffix = key.slice(ASSET_CACHE_PREFIX.length);
          if (suffix && suffix !== 'fonts' && !getActiveAssetCacheVersion()) {
            setActiveAssetCacheVersion(suffix);
            openCachePromise = Promise.resolve(cache);
            openedCacheVersion = suffix;
          }
          return hit;
        }
      }
    }
  } catch {
    // ignore Cache Storage errors
  }
  return null;
}

async function putCachedAsset(url: string, response: Response | null): Promise<void> {
  if (!response || !response.ok) return;
  const storage = getCacheStorage();
  if (!storage) return;

  if (!getActiveAssetCacheVersion()) {
    if (pendingCacheWrites.length < 120) {
      pendingCacheWrites.push({ url, response });
    }
    return;
  }

  try {
    const cache = await openActiveAssetCache();
    if (cache) {
      await cache.put(url, response);
    }
  } catch {
    // ignore quota / security errors
  }
}

async function fetchCachedText(
  url: string,
  opts: {
    retries?: number;
    baseDelayMs?: number;
    signal?: AbortSignal;
    allow404?: boolean;
    allowAnyVersionFallback?: boolean;
  } = {},
): Promise<string | null> {
  if (opts.signal?.aborted) throw createAbortError();

  const cached = await matchCachedAsset(url, opts.allowAnyVersionFallback ?? false);
  if (cached) {
    if (opts.signal?.aborted) throw createAbortError();
    return cached.text();
  }

  const resp = await fetchWithRetry(url, {
    retries: opts.retries ?? 2,
    baseDelayMs: opts.baseDelayMs ?? 80,
    signal: opts.signal,
  });

  if (resp.status === 404 && opts.allow404) {
    return null;
  }
  if (!resp.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${resp.status})`);
  }

  const toCache = typeof resp.clone === 'function' ? resp.clone() : null;
  const text = await resp.text();
  if (opts.signal?.aborted) throw createAbortError();
  await putCachedAsset(url, toCache);
  return text;
}

/**
 * Non-poisoning, abort-safe shared async resource.
 * - Deduplicates concurrent callers.
 * - Aborts underlying fetch only when ALL waiting callers have aborted.
 * - Clears in-flight state on error or abort so future retries recover cleanly.
 */
interface SharedResourceEntry<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
}

class SharedResource<T> {
  private value: T | null = null;
  private inFlight: SharedResourceEntry<T> | null = null;

  get(loader: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.value !== null) return Promise.resolve(this.value);
    if (signal?.aborted) return Promise.reject(createAbortError());

    if (!this.inFlight || this.inFlight.controller.signal.aborted) {
      const ctrl = new AbortController();
      const entry: SharedResourceEntry<T> = {
        promise: Promise.resolve(undefined as unknown as T),
        controller: ctrl,
        waiters: 0,
      };
      entry.promise = loader(ctrl.signal)
        .then((val) => {
          if (this.inFlight === entry) {
            this.value = val;
            this.inFlight = null;
          }
          return val;
        })
        .catch((err) => {
          if (this.inFlight === entry) {
            this.inFlight = null;
          }
          throw err;
        });
      // Prevent unhandled rejection when a detached generation is aborted with 0 waiters
      entry.promise.catch(() => {});
      this.inFlight = entry;
    }

    const current = this.inFlight;
    current.waiters++;

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        current.waiters = Math.max(0, current.waiters - 1);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (current.waiters === 0 && this.inFlight === current && this.value === null) {
          // Clear synchronously BEFORE abort() so same-tick relaunches (e.g. React StrictMode)
          // start a fresh generation instead of attaching to an aborted promise.
          this.inFlight = null;
          current.controller.abort();
        }
      };
      const onAbort = () => {
        cleanup();
        reject(createAbortError());
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      current.promise.then(
        (v) => {
          cleanup();
          resolve(v);
        },
        (e) => {
          cleanup();
          reject(e);
        },
      );
    });
  }

  reset(): void {
    const prev = this.inFlight;
    this.value = null;
    this.inFlight = null;
    prev?.controller.abort();
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  workerFn: (item: T, signal: AbortSignal) => Promise<R>,
): Promise<R[]> {
  if (signal?.aborted) throw createAbortError();
  if (items.length === 0) return [];

  const localCtrl = new AbortController();
  const onOuterAbort = () => localCtrl.abort();
  if (signal) {
    if (signal.aborted) {
      localCtrl.abort();
      throw createAbortError();
    }
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  const results = new Array<R>(items.length);
  let cursor = 0;
  let firstError: unknown = null;

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  const worker = async () => {
    while (cursor < items.length && !localCtrl.signal.aborted) {
      const idx = cursor++;
      try {
        results[idx] = await workerFn(items[idx], localCtrl.signal);
      } catch (err) {
        if (firstError === null) {
          firstError = err;
          localCtrl.abort();
        }
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    signal?.removeEventListener('abort', onOuterAbort);
  }

  if (firstError !== null) throw firstError;
  if (signal?.aborted) throw createAbortError();
  return results;
}

const manifestResource = new SharedResource<PeblLibManifest>();
const libsResource = new SharedResource<Array<{ name: string; source: string }>>();
const settingsResources = new Map<
  string,
  SharedResource<Array<{ path: string; content: string }>>
>();
const sharedTextResource = new SharedResource<Array<{ path: string; content: string }>>();
const taskBundleCache = new Map<string, LoadedTaskBundle>();

function getTaskBundleFromCache(key: string): LoadedTaskBundle | undefined {
  const hit = taskBundleCache.get(key);
  if (hit) {
    taskBundleCache.delete(key);
    taskBundleCache.set(key, hit);
  }
  return hit;
}

function setTaskBundleInCache(key: string, bundle: LoadedTaskBundle): void {
  taskBundleCache.delete(key);
  while (taskBundleCache.size >= MAX_TASK_BUNDLE_CACHE_ENTRIES) {
    const oldestKey = taskBundleCache.keys().next().value;
    if (oldestKey === undefined) break;
    taskBundleCache.delete(oldestKey);
  }
  taskBundleCache.set(key, bundle);
}

function resetInMemoryTaskLoaderCaches(): void {
  manifestResource.reset();
  libsResource.reset();
  for (const res of settingsResources.values()) res.reset();
  settingsResources.clear();
  sharedTextResource.reset();
  taskBundleCache.clear();
}

export function resetTaskLoaderCaches(): void {
  resetInMemoryTaskLoaderCaches();
  resetActiveAssetCacheVersion();
  openCachePromise = null;
  openedCacheVersion = null;
  pendingCacheWrites.length = 0;
}

/**
 * Filters manifest `media/settings/*` files to exclude README.md and all unused
 * language override files, keeping only default-layout.json, response-modes.json,
 * and (when non-English) the active language's response-modes-<lang>.json.
 */
export function filterMediaSettingsFiles(
  settingsFiles: readonly string[],
  requestedLang = 'en',
): string[] {
  const { lang, baseLang } = normalizeLang(requestedLang);
  return settingsFiles.filter((relPath) => {
    if (README_FILE_RE.test(relPath)) return false;
    const match = relPath.match(
      /^media\/settings\/response-modes\/response-modes-([a-z]{2}(?:[_-][a-z]{2})?)\.json$/i,
    );
    if (match) {
      if (baseLang === 'en') return false;
      const fileLang = match[1].toLowerCase();
      return fileLang === lang || fileLang === baseLang;
    }
    return true;
  });
}

/**
 * Filters a task's files to the text files actually needed at runtime for the
 * requested language (plus English fallback). Excludes *.about.txt, README*,
 * and unused translation files (both JSON and non-JSON like iowa's labels-*.txt).
 */
export function filterTaskTextFiles(
  task: BatteryTaskMeta,
  requestedLang = 'en',
): string[] {
  const { lang, baseLang } = normalizeLang(requestedLang);
  const matchesActiveOrEnglish = (fileLangRaw: string): boolean => {
    const fileLang = fileLangRaw.toLowerCase();
    return (
      fileLang === lang ||
      fileLang === baseLang ||
      fileLang === 'en' ||
      fileLang.startsWith(`${baseLang}_`) ||
      fileLang.startsWith(`${baseLang}-`)
    );
  };

  return task.files.filter((rel) => {
    if (rel === task.entryScript || !TEXT_EXT_RE.test(rel)) return false;
    if (ABOUT_TXT_RE.test(rel) || README_FILE_RE.test(rel)) return false;

    if (rel.startsWith('translations/')) {
      if (rel.endsWith('.json')) {
        const m =
          rel.match(/-([a-z]{2}(?:_[A-Z]{2})?)\.json$/i) ??
          rel.match(/\.([a-z]{2})\.json$/i);
        if (m) return matchesActiveOrEnglish(m[1]);
      } else {
        // Non-JSON translations such as iowa/stroopM translations/labels-<lang>-*.txt
        const m =
          rel.match(/^translations\/labels-([a-z]{2}(?:[_-][a-z]{2})?)(?:[-.]|$)/i) ??
          rel.match(/-([a-z]{2}(?:_[a-z]{2})?)\.[a-z0-9]+$/i);
        if (m) return matchesActiveOrEnglish(m[1]);
      }
    }
    return true;
  });
}

/**
 * Selects raster image asset URLs worth preloading in parallel for a task.
 * Skips unused thumbnails (*.pbl.png), Inkscape source SVGs, and giant image
 * corpora (e.g., emgonogo's 194 JPEGs / 10.8 MB).
 */
export function selectTaskImagesToPreload(task: BatteryTaskMeta): string[] {
  const rasterFiles = task.files.filter(
    (rel) => RASTER_IMAGE_EXT_RE.test(rel) && !THUMBNAIL_PNG_RE.test(rel),
  );
  if (rasterFiles.length === 0 || rasterFiles.length > MAX_PRELOAD_IMAGES) {
    return [];
  }
  if (task.sizeBytes > MAX_PRELOAD_TASK_BYTES && rasterFiles.length > MAX_SMALL_IMAGE_COUNT_OVERRIDE) {
    return [];
  }
  const encodedId = encodeURIComponent(task.id);
  return rasterFiles.map((rel) => `/pebl/battery/${encodedId}/${encodePathSegments(rel)}`);
}

export function loadPeblManifest(signal?: AbortSignal): Promise<PeblLibManifest> {
  return manifestResource.get(async (innerSignal) => {
    const url = '/pebl/pebl-lib-manifest.json';
    const cached = await matchCachedAsset(url, true);
    if (cached) {
      if (innerSignal.aborted) throw createAbortError();
      const manifest = (await cached.json()) as PeblLibManifest;
      setActiveAssetCacheVersion(manifest.upstreamCommit || manifest.generatedAt);
      return manifest;
    }

    const resp = await fetchWithRetry(url, {
      retries: 3,
      baseDelayMs: 80,
      signal: innerSignal,
    });
    if (!resp.ok) {
      throw new Error(`Failed to load ${url} (HTTP ${resp.status})`);
    }
    const toCache = typeof resp.clone === 'function' ? resp.clone() : null;
    const manifest = (await resp.json()) as PeblLibManifest;
    if (innerSignal.aborted) throw createAbortError();
    setActiveAssetCacheVersion(manifest.upstreamCommit || manifest.generatedAt);
    await flushPendingCacheWrites();
    await putCachedAsset(url, toCache);
    return manifest;
  }, signal);
}

export function loadAutoloadLibraries(
  signal?: AbortSignal,
): Promise<Array<{ name: string; source: string }>> {
  return libsResource.get(async (innerSignal) => {
    const manifest = await loadPeblManifest(innerSignal);
    return mapWithConcurrency(
      manifest.autoload,
      FETCH_CONCURRENCY,
      innerSignal,
      async (name, s) => {
        const source = await fetchCachedText(
          `/pebl/pebl-lib/${encodeURIComponent(name)}`,
          { retries: 3, signal: s },
        );
        if (source === null) {
          throw new Error(`Failed to fetch pebl-lib/${name}`);
        }
        return { name, source };
      },
    );
  }, signal);
}

export function loadMediaSettingsFiles(
  requestedLang = 'en',
  signal?: AbortSignal,
): Promise<Array<{ path: string; content: string }>> {
  const { lang } = normalizeLang(requestedLang);
  let resource = settingsResources.get(lang);
  if (!resource) {
    resource = new SharedResource<Array<{ path: string; content: string }>>();
    settingsResources.set(lang, resource);
  }
  return resource.get(async (innerSignal) => {
    const manifest = await loadPeblManifest(innerSignal);
    const files = filterMediaSettingsFiles(manifest.settingsFiles ?? [], lang);
    const loaded = await mapWithConcurrency(
      files,
      FETCH_CONCURRENCY,
      innerSignal,
      async (relPath, s) => {
        const content = await fetchCachedText(`/pebl/${relPath}`, {
          retries: 3,
          signal: s,
          allow404: true,
        });
        if (content === null) return null;
        return { path: relPath, content };
      },
    );
    return loaded.filter((x): x is { path: string; content: string } => x !== null);
  }, signal);
}

export function loadSharedTextFiles(
  signal?: AbortSignal,
): Promise<Array<{ path: string; content: string }>> {
  return sharedTextResource.get(async (innerSignal) => {
    const manifest = await loadPeblManifest(innerSignal);
    const textItems = (manifest.sharedMediaFiles ?? []).filter((item) =>
      item.path.startsWith('media/text/'),
    );
    const chunks = await mapWithConcurrency(
      textItems,
      FETCH_CONCURRENCY,
      innerSignal,
      async (item, s) => {
        const content = await fetchCachedText(item.url, {
          retries: 3,
          signal: s,
          allow404: true,
        });
        if (content === null) return [];
        return [
          { path: item.path, content },
          { path: item.basename, content },
        ];
      },
    );
    return chunks.flat();
  }, signal);
}

export interface LoadedTaskBundle {
  entryScript: string;
  entrySource: string;
  libraries: Array<{ name: string; source: string }>;
  taskFiles: Array<{ path: string; content?: string; assetUrl?: string }>;
}

function buildSharedMediaEntries(
  manifest: PeblLibManifest,
): Array<{ path: string; assetUrl: string }> {
  const out: Array<{ path: string; assetUrl: string }> = [];
  for (const item of manifest.sharedMediaFiles ?? []) {
    if (item.path.startsWith('media/text/')) continue;
    out.push({ path: item.path, assetUrl: item.url });
    // Also register bare basename so upstream LoadSound("correct.ogg") resolves directly!
    if (item.path.startsWith('media/sounds/') || item.path.startsWith('media/images/')) {
      out.push({ path: item.basename, assetUrl: item.url });
    }
  }
  return out;
}

/**
 * Lightweight loader for Studio editor: fetches ONLY the single .pbl entry script
 * (1 request instead of 43+ requests) with retry, Cache Storage, and abort support.
 */
export async function loadTaskEntrySource(
  task: BatteryTaskMeta,
  signal?: AbortSignal,
): Promise<{ entryScript: string; entrySource: string }> {
  const entrySource = await fetchCachedText(task.entryPath, {
    retries: 2,
    signal,
    allowAnyVersionFallback: true,
  });
  if (entrySource === null) {
    throw new Error(`Failed to fetch task script: ${task.entryPath}`);
  }
  return { entryScript: task.entryScript, entrySource };
}

export async function loadBatteryTaskBundle(
  task: BatteryTaskMeta,
  requestedLang = 'en',
  signal?: AbortSignal,
): Promise<LoadedTaskBundle> {
  if (signal?.aborted) throw createAbortError();

  const { lang } = normalizeLang(requestedLang);
  const cacheKey = `${task.id}:${lang}`;
  const imagesToPreload = selectTaskImagesToPreload(task);

  const cachedBundle = getTaskBundleFromCache(cacheKey);
  if (cachedBundle) {
    if (imagesToPreload.length > 0) {
      void preloadImageUrls(imagesToPreload, {
        concurrency: FETCH_CONCURRENCY,
        retries: 3,
        signal,
      });
    }
    return cachedBundle;
  }

  // Compute task-specific text files and asset URLs synchronously BEFORE awaiting
  // shared files, breaking the sequential Wave 3 barrier!
  const textFilesToFetch = filterTaskTextFiles(task, lang);
  const assetFiles = task.files.filter((rel) => ASSET_EXT_RE.test(rel));
  const encodedTaskId = encodeURIComponent(task.id);

  try {
    const textBundlePromise = Promise.all([
      loadPeblManifest(signal),
      loadAutoloadLibraries(signal),
      loadMediaSettingsFiles(lang, signal),
      loadSharedTextFiles(signal),
      fetchCachedText(task.entryPath, {
        retries: 3,
        signal,
        allowAnyVersionFallback: true,
      }),
      mapWithConcurrency(
        textFilesToFetch,
        FETCH_CONCURRENCY,
        signal,
        async (rel, s) => {
          const url = `/pebl/battery/${encodedTaskId}/${encodePathSegments(rel)}`;
          const content = await fetchCachedText(url, {
            retries: 3,
            signal: s,
            allow404: true,
            allowAnyVersionFallback: true,
          });
          if (content === null) return null;
          return { path: rel, content };
        },
      ),
    ]);

    const [manifest, libraries, settings, sharedTexts, entrySource, fetchedTexts] =
      await textBundlePromise;

    // Kick off parallel High-priority raster image preloading right as text bundle completes
    // (never competing with critical manifest/lib fetches on Slow 3G, while preempting low-priority fonts!)
    if (!signal?.aborted && imagesToPreload.length > 0) {
      void preloadImageUrls(imagesToPreload, {
        concurrency: FETCH_CONCURRENCY,
        retries: 3,
        signal,
      });
    }

    if (signal?.aborted) throw createAbortError();
    if (entrySource === null) {
      throw new Error(`Failed to fetch task script: ${task.entryPath}`);
    }

    const taskFiles: LoadedTaskBundle['taskFiles'] = [
      ...buildSharedMediaEntries(manifest),
      ...settings,
      ...sharedTexts,
      ...fetchedTexts.filter((x): x is { path: string; content: string } => x !== null),
      ...assetFiles.map((rel) => ({
        path: rel,
        assetUrl: `/pebl/battery/${encodedTaskId}/${encodePathSegments(rel)}`,
      })),
    ];

    const bundle: LoadedTaskBundle = {
      entryScript: task.entryScript,
      entrySource,
      libraries,
      taskFiles,
    };

    setTaskBundleInCache(cacheKey, bundle);
    return bundle;
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      throw createAbortError();
    }
    throw err;
  }
}

export async function loadInlineScriptBundle(
  scriptName: string,
  source: string,
  extraTaskFiles: LoadedTaskBundle['taskFiles'] = [],
  requestedLang = 'en',
  signal?: AbortSignal,
): Promise<LoadedTaskBundle> {
  if (signal?.aborted) throw createAbortError();
  const [manifest, libraries, settings, sharedTexts] = await Promise.all([
    loadPeblManifest(signal),
    loadAutoloadLibraries(signal),
    loadMediaSettingsFiles(requestedLang, signal),
    loadSharedTextFiles(signal),
  ]);
  if (signal?.aborted) throw createAbortError();
  return {
    entryScript: scriptName,
    entrySource: source,
    libraries,
    taskFiles: [
      ...buildSharedMediaEntries(manifest),
      ...settings,
      ...sharedTexts,
      ...extraTaskFiles,
    ],
  };
}
