import { create } from './createStore';
import type { OpenScalePackage } from '@pebl-web/scales';
import type { StudyInfo } from '@pebl-web/studies';
import { ContentLruCache } from '../lib/contentCache';
import {
  dbClearDataFiles,
  dbDeleteDataFile,
  dbDeleteScale,
  dbDeleteScript,
  dbDeleteStudy,
  dbGetAllDataFileMetas,
  dbGetBootstrapSnapshot,
  dbGetDataFileContent,
  dbPutDataFilesBatch,
  dbPutScale,
  dbPutScalesBatch,
  dbPutScript,
  dbPutStudiesBatch,
  dbPutStudy,
  dbSeedStarters,
  toDataFileMeta,
} from '../lib/db';
import type { CustomScript, StoredDataFile, StoredDataFileMeta } from '../types/catalog';

export const WORKSPACE_WRITE_DEBOUNCE_MS = 300;

function upsertInPlace<T>(items: T[], next: T, getKey: (item: T) => string): T[] {
  const key = getKey(next);
  const idx = items.findIndex((item) => getKey(item) === key);
  if (idx >= 0) {
    const copy = items.slice();
    copy[idx] = next;
    return copy;
  }
  return [next, ...items];
}

function getStudyId(study: StudyInfo): string {
  return study.id;
}

function getScaleCode(pkg: OpenScalePackage): string {
  return pkg.definition.scale_info.code;
}

interface WorkspaceState {
  hydrated: boolean;
  studies: StudyInfo[];
  scales: OpenScalePackage[];
  scripts: CustomScript[];
  dataFileCount: number;
  dataFileMetas: StoredDataFileMeta[];
  dataFileMetasLoaded: boolean;
  dataFileMetasLoading: boolean;
  dataFileContents: Record<string, string>;
  activeTaskParams: Record<string, Record<string, string | number | boolean>>;

  hydrate: () => Promise<void>;
  ensureStarters: () => Promise<void>;
  ensureDataFileMetasLoaded: () => Promise<StoredDataFileMeta[]>;
  loadDataFileContent: (id: string) => Promise<string | null>;
  saveStudy: (study: StudyInfo) => Promise<void>;
  updateStudyDebounced: (study: StudyInfo, delayMs?: number) => void;
  flushPendingStudyWrites: (id?: string) => Promise<void>;
  removeStudy: (id: string) => Promise<void>;

  saveScale: (pkg: OpenScalePackage) => Promise<void>;
  saveScalesBatch: (pkgs: OpenScalePackage[]) => Promise<void>;
  updateScaleDebounced: (pkg: OpenScalePackage, delayMs?: number) => void;
  flushPendingScaleWrites: (code?: string) => Promise<void>;
  removeScale: (code: string) => Promise<void>;

  flushPendingWrites: () => Promise<void>;

  saveScript: (script: CustomScript) => Promise<void>;
  removeScript: (id: string) => Promise<void>;

  saveDataFiles: (files: StoredDataFile[]) => Promise<void>;
  removeDataFile: (id: string) => Promise<void>;
  clearAllDataFiles: () => Promise<void>;

  setTaskParams: (taskId: string, params: Record<string, string | number | boolean>) => void;
  clearTaskParams: (taskId: string) => void;
}

// Module-scoped coordination state (kept outside React render tree for zero overhead)
let hydratePromise: Promise<void> | null = null;
let metasLoadPromise: Promise<StoredDataFileMeta[]> | null = null;
let dataMutationSeq = 0;
let dataClearGen = 0;
const deletedFileGens = new Map<string, number>();

const contentCache = new ContentLruCache();
const inFlightContentLoads = new Map<string, Promise<string | null>>();

const pendingStudies = new Map<string, StudyInfo>();
const studyTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightStudyWrites = new Map<string, Promise<void>>();

const pendingScales = new Map<string, OpenScalePackage>();
const scaleTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightScaleWrites = new Map<string, Promise<void>>();

function cancelStudyDebounce(id: string): void {
  const timer = studyTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    studyTimers.delete(id);
  }
  pendingStudies.delete(id);
}

function cancelScaleDebounce(code: string): void {
  const timer = scaleTimers.get(code);
  if (timer !== undefined) {
    clearTimeout(timer);
    scaleTimers.delete(code);
  }
  pendingScales.delete(code);
}

function trackInFlight(
  map: Map<string, Promise<void>>,
  keys: string[],
  promise: Promise<void>,
): Promise<void> {
  for (const key of keys) {
    map.set(key, promise);
  }
  const cleanup = () => {
    for (const key of keys) {
      if (map.get(key) === promise) {
        map.delete(key);
      }
    }
  };
  promise.then(cleanup, cleanup);
  return promise;
}

async function persistPendingStudy(id: string): Promise<void> {
  const timer = studyTimers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    studyTimers.delete(id);
  }
  const record = pendingStudies.get(id);
  if (!record) {
    await inFlightStudyWrites.get(id);
    return;
  }
  pendingStudies.delete(id);
  const writePromise = trackInFlight(inFlightStudyWrites, [id], dbPutStudy(record));
  await writePromise;
}

async function persistPendingScale(code: string): Promise<void> {
  const timer = scaleTimers.get(code);
  if (timer !== undefined) {
    clearTimeout(timer);
    scaleTimers.delete(code);
  }
  const record = pendingScales.get(code);
  if (!record) {
    await inFlightScaleWrites.get(code);
    return;
  }
  pendingScales.delete(code);
  const writePromise = trackInFlight(inFlightScaleWrites, [code], dbPutScale(record));
  await writePromise;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  hydrated: false,
  studies: [],
  scales: [],
  scripts: [],
  dataFileCount: 0,
  dataFileMetas: [],
  dataFileMetasLoaded: false,
  dataFileMetasLoading: false,
  dataFileContents: {},
  activeTaskParams: {},

  hydrate: async () => {
    if (get().hydrated) return;
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      try {
        const snapshot = await dbGetBootstrapSnapshot();
        let { studies, scales, scripts, dataFileCount } = snapshot;

        // Dynamically import starter fixtures only when empty so @pebl-web/studies and
        // @pebl-web/scales stay out of the initial `/` entry bundle.
        const [seedStudies, seedScales] = await Promise.all([
          studies.length === 0
            ? import('@pebl-web/studies').then((m) => [...m.STARTER_STUDIES])
            : Promise.resolve([]),
          scales.length === 0
            ? import('@pebl-web/scales').then((m) => [...m.STARTER_SCALES])
            : Promise.resolve([]),
        ]);
        if (seedStudies.length > 0 || seedScales.length > 0) {
          await dbSeedStarters(seedStudies, seedScales);
          if (seedStudies.length > 0) studies = seedStudies;
          if (seedScales.length > 0) scales = seedScales;
        }

        scripts.sort((a, b) => b.updatedAt - a.updatedAt);

        set({
          hydrated: true,
          studies,
          scales,
          scripts,
          dataFileCount,
        });
      } catch (err) {
        hydratePromise = null;
        throw err;
      }
    })();
    return hydratePromise;
  },

  ensureStarters: async () => {
    return get().hydrate();
  },

  ensureDataFileMetasLoaded: async () => {
    if (get().dataFileMetasLoaded) {
      return get().dataFileMetas;
    }
    if (metasLoadPromise) {
      return metasLoadPromise;
    }
    set({ dataFileMetasLoading: true });
    metasLoadPromise = (async () => {
      try {
        // Loop at most once if a data file mutation raced with our metadata read
        let seqBefore = dataMutationSeq;
        let metas = await dbGetAllDataFileMetas();
        if (dataMutationSeq !== seqBefore) {
          seqBefore = dataMutationSeq;
          metas = await dbGetAllDataFileMetas();
        }
        set({
          dataFileMetas: metas,
          dataFileCount: metas.length,
          dataFileMetasLoaded: true,
          dataFileMetasLoading: false,
        });
        return metas;
      } catch (err) {
        set({ dataFileMetasLoading: false });
        throw err;
      } finally {
        metasLoadPromise = null;
      }
    })();
    return metasLoadPromise;
  },

  loadDataFileContent: async (id) => {
    const cached = contentCache.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const existing = inFlightContentLoads.get(id);
    if (existing) {
      return existing;
    }

    const clearGenAtStart = dataClearGen;
    const delGenAtStart = deletedFileGens.get(id) ?? 0;

    const loadPromise = (async () => {
      const content = await dbGetDataFileContent(id);
      if (content === null) return null;
      // Guard against file deleted or store cleared while IDB read was in flight
      if (dataClearGen !== clearGenAtStart || (deletedFileGens.get(id) ?? 0) !== delGenAtStart) {
        return null;
      }
      contentCache.set(id, content);
      set({ dataFileContents: contentCache.toRecord() });
      return content;
    })();

    inFlightContentLoads.set(id, loadPromise);
    const cleanup = () => {
      if (inFlightContentLoads.get(id) === loadPromise) {
        inFlightContentLoads.delete(id);
      }
    };
    loadPromise.then(cleanup, cleanup);
    return loadPromise;
  },

  saveStudy: async (study) => {
    const updated = { ...study, modified_date: new Date().toISOString() };
    cancelStudyDebounce(updated.id);
    const prevStudies = get().studies;
    set({ studies: upsertInPlace(prevStudies, updated, getStudyId) });
    try {
      await trackInFlight(inFlightStudyWrites, [updated.id], dbPutStudy(updated));
    } catch (err) {
      // Rollback only if nothing newer replaced this study in memory
      const cur = get().studies.find((s) => s.id === updated.id);
      if (cur === updated) {
        set({ studies: prevStudies });
      }
      throw err;
    }
  },

  updateStudyDebounced: (study, delayMs = WORKSPACE_WRITE_DEBOUNCE_MS) => {
    const updated = { ...study, modified_date: new Date().toISOString() };
    set({ studies: upsertInPlace(get().studies, updated, getStudyId) });
    pendingStudies.set(updated.id, updated);

    const existingTimer = studyTimers.get(updated.id);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      studyTimers.delete(updated.id);
      void persistPendingStudy(updated.id).catch((err) => {
        console.error('Failed to persist debounced study update:', err);
      });
    }, delayMs);
    studyTimers.set(updated.id, timer);
  },

  flushPendingStudyWrites: async (id) => {
    if (id !== undefined) {
      await persistPendingStudy(id);
      return;
    }
    for (const timer of studyTimers.values()) {
      clearTimeout(timer);
    }
    studyTimers.clear();

    const batch = Array.from(pendingStudies.values());
    pendingStudies.clear();

    const prior = Array.from(new Set(inFlightStudyWrites.values()));
    let nextWrite: Promise<void> | null = null;
    if (batch.length === 1) {
      nextWrite = trackInFlight(inFlightStudyWrites, [batch[0].id], dbPutStudy(batch[0]));
    } else if (batch.length > 1) {
      nextWrite = trackInFlight(
        inFlightStudyWrites,
        batch.map((s) => s.id),
        dbPutStudiesBatch(batch),
      );
    }

    if (prior.length > 0) {
      await Promise.all(prior);
    }
    if (nextWrite) {
      await nextWrite;
    }
  },

  removeStudy: async (id) => {
    cancelStudyDebounce(id);
    const inFlight = inFlightStudyWrites.get(id);
    if (inFlight) {
      await inFlight.catch(() => {});
    }
    await dbDeleteStudy(id);
    set({ studies: get().studies.filter((s) => s.id !== id) });
  },

  saveScale: async (pkg) => {
    const code = getScaleCode(pkg);
    cancelScaleDebounce(code);
    const prevScales = get().scales;
    set({ scales: upsertInPlace(prevScales, pkg, getScaleCode) });
    try {
      await trackInFlight(inFlightScaleWrites, [code], dbPutScale(pkg));
    } catch (err) {
      const cur = get().scales.find((s) => getScaleCode(s) === code);
      if (cur === pkg) {
        set({ scales: prevScales });
      }
      throw err;
    }
  },

  saveScalesBatch: async (pkgs) => {
    if (pkgs.length === 0) return;
    const codes: string[] = [];
    let nextScales = get().scales;
    for (const pkg of pkgs) {
      const code = getScaleCode(pkg);
      codes.push(code);
      cancelScaleDebounce(code);
      nextScales = upsertInPlace(nextScales, pkg, getScaleCode);
    }
    const prevScales = get().scales;
    set({ scales: nextScales });
    try {
      await trackInFlight(inFlightScaleWrites, codes, dbPutScalesBatch(pkgs));
    } catch (err) {
      if (get().scales === nextScales) {
        set({ scales: prevScales });
      }
      throw err;
    }
  },

  updateScaleDebounced: (pkg, delayMs = WORKSPACE_WRITE_DEBOUNCE_MS) => {
    const code = getScaleCode(pkg);
    set({ scales: upsertInPlace(get().scales, pkg, getScaleCode) });
    pendingScales.set(code, pkg);

    const existingTimer = scaleTimers.get(code);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      scaleTimers.delete(code);
      void persistPendingScale(code).catch((err) => {
        console.error('Failed to persist debounced scale update:', err);
      });
    }, delayMs);
    scaleTimers.set(code, timer);
  },

  flushPendingScaleWrites: async (code) => {
    if (code !== undefined) {
      await persistPendingScale(code);
      return;
    }
    for (const timer of scaleTimers.values()) {
      clearTimeout(timer);
    }
    scaleTimers.clear();

    const batch = Array.from(pendingScales.values());
    pendingScales.clear();

    const prior = Array.from(new Set(inFlightScaleWrites.values()));
    let nextWrite: Promise<void> | null = null;
    if (batch.length === 1) {
      const c = getScaleCode(batch[0]);
      nextWrite = trackInFlight(inFlightScaleWrites, [c], dbPutScale(batch[0]));
    } else if (batch.length > 1) {
      nextWrite = trackInFlight(
        inFlightScaleWrites,
        batch.map(getScaleCode),
        dbPutScalesBatch(batch),
      );
    }

    if (prior.length > 0) {
      await Promise.all(prior);
    }
    if (nextWrite) {
      await nextWrite;
    }
  },

  removeScale: async (code) => {
    cancelScaleDebounce(code);
    const inFlight = inFlightScaleWrites.get(code);
    if (inFlight) {
      await inFlight.catch(() => {});
    }
    await dbDeleteScale(code);
    set({ scales: get().scales.filter((s) => getScaleCode(s) !== code) });
  },

  flushPendingWrites: async () => {
    await Promise.all([get().flushPendingStudyWrites(), get().flushPendingScaleWrites()]);
  },

  saveScript: async (script) => {
    await dbPutScript(script);
    const list = get().scripts.filter((s) => s.id !== script.id);
    set({ scripts: [script, ...list].sort((a, b) => b.updatedAt - a.updatedAt) });
  },

  removeScript: async (id) => {
    await dbDeleteScript(id);
    set({ scripts: get().scripts.filter((s) => s.id !== id) });
  },

  saveDataFiles: async (files) => {
    if (files.length === 0) return;
    dataMutationSeq++;
    const nextCount = await dbPutDataFilesBatch(files);

    let cacheChanged = false;
    const warmSingle = files.length === 1 && get().dataFileMetasLoaded;
    for (const f of files) {
      if (contentCache.has(f.id) || warmSingle) {
        contentCache.set(f.id, f.content);
        cacheChanged = true;
      }
    }

    if (get().dataFileMetasLoaded) {
      const map = new Map<string, StoredDataFileMeta>();
      for (const m of get().dataFileMetas) map.set(m.id, m);
      for (const f of files) map.set(f.id, toDataFileMeta(f));
      const sorted = Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
      set({
        dataFileMetas: sorted,
        dataFileCount: sorted.length,
        ...(cacheChanged ? { dataFileContents: contentCache.toRecord() } : {}),
      });
    } else {
      set({
        dataFileCount: nextCount,
        ...(cacheChanged ? { dataFileContents: contentCache.toRecord() } : {}),
      });
    }
  },

  removeDataFile: async (id) => {
    dataMutationSeq++;
    deletedFileGens.set(id, (deletedFileGens.get(id) ?? 0) + 1);
    const nextCount = await dbDeleteDataFile(id);
    const evicted = contentCache.delete(id);

    if (get().dataFileMetasLoaded) {
      const nextMetas = get().dataFileMetas.filter((f) => f.id !== id);
      set({
        dataFileMetas: nextMetas,
        dataFileCount: nextMetas.length,
        ...(evicted ? { dataFileContents: contentCache.toRecord() } : {}),
      });
    } else {
      set({
        dataFileCount: nextCount,
        ...(evicted ? { dataFileContents: contentCache.toRecord() } : {}),
      });
    }
  },

  clearAllDataFiles: async () => {
    dataMutationSeq++;
    dataClearGen++;
    deletedFileGens.clear();
    await dbClearDataFiles();
    contentCache.clear();
    set({
      dataFileMetas: [],
      dataFileCount: 0,
      dataFileContents: {},
    });
  },

  setTaskParams: (taskId, params) => {
    set({
      activeTaskParams: {
        ...get().activeTaskParams,
        [taskId]: params,
      },
    });
  },

  clearTaskParams: (taskId) => {
    const next = { ...get().activeTaskParams };
    delete next[taskId];
    set({ activeTaskParams: next });
  },
}));

// Flush any pending debounced Study/Scale edits on tab hide/close so zero keystrokes are ever lost.
if (typeof window !== 'undefined') {
  const flushOnUnload = () => {
    if (pendingStudies.size > 0 || pendingScales.size > 0) {
      void useWorkspaceStore.getState().flushPendingWrites().catch(() => {});
    }
  };
  window.addEventListener('pagehide', flushOnUnload);
  window.addEventListener('beforeunload', flushOnUnload);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushOnUnload();
      }
    });
  }
}

/** Resets store and module-level caches/timers (intended exclusively for unit tests). */
export function resetWorkspaceStoreForTests(): void {
  for (const timer of studyTimers.values()) clearTimeout(timer);
  for (const timer of scaleTimers.values()) clearTimeout(timer);
  studyTimers.clear();
  scaleTimers.clear();
  pendingStudies.clear();
  pendingScales.clear();
  inFlightStudyWrites.clear();
  inFlightScaleWrites.clear();
  inFlightContentLoads.clear();
  contentCache.clear();
  deletedFileGens.clear();
  hydratePromise = null;
  metasLoadPromise = null;
  dataMutationSeq = 0;
  dataClearGen = 0;

  useWorkspaceStore.setState({
    hydrated: false,
    studies: [],
    scales: [],
    scripts: [],
    dataFileCount: 0,
    dataFileMetas: [],
    dataFileMetasLoaded: false,
    dataFileMetasLoading: false,
    dataFileContents: {},
    activeTaskParams: {},
  });
}
