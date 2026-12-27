import type { OpenScalePackage } from '@pebl-web/scales';
import type { StudyInfo } from '@pebl-web/studies';
import type {
  CustomScript,
  StoredDataFile,
  StoredDataFileContentRecord,
  StoredDataFileMeta,
} from '../types/catalog';

export const DB_NAME = 'pebl-web-workbench';
export const DB_VERSION = 2;

type StoreName = 'studies' | 'scales' | 'scripts' | 'dataFileMeta' | 'dataFileContents';

let dbPromise: Promise<IDBDatabase> | null = null;
let openDb: IDBDatabase | null = null;

export function toDataFileMeta(file: StoredDataFile): StoredDataFileMeta {
  return {
    id: file.id,
    path: file.path,
    sourceTask: file.sourceTask,
    subjectNum: file.subjectNum,
    format: file.format,
    updatedAt: file.updatedAt,
    sizeBytes: file.sizeBytes,
  };
}

function normalizeMigratedRecord(raw: Partial<StoredDataFile>): {
  meta: StoredDataFileMeta;
  body: StoredDataFileContentRecord;
} | null {
  if (!raw || typeof raw.id !== 'string' || raw.id.length === 0) return null;
  const content = typeof raw.content === 'string' ? raw.content : '';
  const format =
    raw.format === 'csv' || raw.format === 'json' || raw.format === 'txt' ? raw.format : 'txt';
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now();
  const sizeBytes =
    typeof raw.sizeBytes === 'number' && Number.isFinite(raw.sizeBytes)
      ? raw.sizeBytes
      : content.length;

  return {
    meta: {
      id: raw.id,
      path: typeof raw.path === 'string' ? raw.path : raw.id,
      sourceTask: typeof raw.sourceTask === 'string' ? raw.sourceTask : 'unknown',
      subjectNum: typeof raw.subjectNum === 'string' ? raw.subjectNum : '',
      format,
      updatedAt,
      sizeBytes,
    },
    body: {
      id: raw.id,
      content,
    },
  };
}

function openDatabase(): Promise<IDBDatabase> {
  if (openDb) return Promise.resolve(openDb);
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const upgradeTx = req.transaction;
        if (!upgradeTx) {
          throw new Error('IndexedDB upgrade transaction unavailable');
        }

        if (!db.objectStoreNames.contains('studies')) {
          db.createObjectStore('studies', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('scales')) {
          db.createObjectStore('scales', { keyPath: 'definition.scale_info.code' });
        }
        if (!db.objectStoreNames.contains('scripts')) {
          db.createObjectStore('scripts', { keyPath: 'id' });
        }

        const metaStore = db.objectStoreNames.contains('dataFileMeta')
          ? upgradeTx.objectStore('dataFileMeta')
          : db.createObjectStore('dataFileMeta', { keyPath: 'id' });
        if (!metaStore.indexNames.contains('by_updatedAt')) {
          metaStore.createIndex('by_updatedAt', 'updatedAt');
        }

        const contentStore = db.objectStoreNames.contains('dataFileContents')
          ? upgradeTx.objectStore('dataFileContents')
          : db.createObjectStore('dataFileContents', { keyPath: 'id' });

        // Atomic v1 -> v2 migration: stream existing v1 `dataFiles` via cursor into
        // split `dataFileMeta` + `dataFileContents`, then drop legacy `dataFiles` store.
        // If any step errors, the versionchange transaction aborts cleanly with 0 data loss.
        if (db.objectStoreNames.contains('dataFiles')) {
          const legacyStore = upgradeTx.objectStore('dataFiles');
          const cursorReq = legacyStore.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor) {
              const split = normalizeMigratedRecord(cursor.value as Partial<StoredDataFile>);
              if (split) {
                metaStore.put(split.meta);
                contentStore.put(split.body);
              }
              cursor.continue();
            } else {
              db.deleteObjectStore('dataFiles');
            }
          };
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        openDb = db;
        db.onversionchange = () => {
          db.close();
          if (openDb === db) openDb = null;
          dbPromise = null;
        };
        db.onclose = () => {
          if (openDb === db) openDb = null;
          dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        dbPromise = null;
        openDb = null;
        reject(req.error ?? new Error('Failed to open IndexedDB'));
      };
    });
  }
  return dbPromise;
}

/** Closes cached IndexedDB handle (intended for unit tests and clean teardown). */
export function dbResetConnectionForTests(): void {
  if (openDb) {
    try {
      openDb.close();
    } catch {
      // ignore close errors
    }
  }
  openDb = null;
  dbPromise = null;
}

function executeSingleStoreTx<T>(
  db: IDBDatabase,
  storeName: StoreName,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    let result!: T;
    let settled = false;

    tx.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    tx.onerror = () => {
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error(`IndexedDB transaction failed on ${storeName}`));
      }
    };
    tx.onabort = () => {
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error(`IndexedDB transaction aborted on ${storeName}`));
      }
    };

    try {
      const req = fn(tx.objectStore(storeName));
      req.onsuccess = () => {
        result = req.result;
      };
      req.onerror = () => {
        if (!settled) {
          settled = true;
          reject(req.error ?? new Error(`IndexedDB request failed on ${storeName}`));
        }
      };
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

function runSingleStoreTx<T>(
  storeName: StoreName,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  if (openDb) {
    return executeSingleStoreTx(openDb, storeName, mode, fn);
  }
  return openDatabase().then((db) => executeSingleStoreTx(db, storeName, mode, fn));
}

function executeWriteTx(
  db: IDBDatabase,
  storeNames: StoreName[],
  fn: (tx: IDBTransaction) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite');
    let settled = false;
    tx.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    tx.onerror = () => {
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error('IndexedDB write transaction failed'));
      }
    };
    tx.onabort = () => {
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error('IndexedDB write transaction aborted'));
      }
    };
    try {
      fn(tx);
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // ignore abort error
      }
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

function runWriteTx(storeNames: StoreName[], fn: (tx: IDBTransaction) => void): Promise<void> {
  // Dispatch synchronously if DB is already open so beforeunload/pagehide flushes commit reliably.
  if (openDb) {
    return executeWriteTx(openDb, storeNames, fn);
  }
  return openDatabase().then((db) => executeWriteTx(db, storeNames, fn));
}

export interface WorkspaceBootstrapSnapshot {
  studies: StudyInfo[];
  scales: OpenScalePackage[];
  scripts: CustomScript[];
  dataFileCount: number;
}

/**
 * Loads lightweight startup state in ONE single multi-store readonly transaction:
 * studies + scales + scripts + dataFileMeta.count() (0 file bodies read on boot!).
 */
export async function dbGetBootstrapSnapshot(): Promise<WorkspaceBootstrapSnapshot> {
  const db = await openDatabase();
  return new Promise<WorkspaceBootstrapSnapshot>((resolve, reject) => {
    const tx = db.transaction(['studies', 'scales', 'scripts', 'dataFileMeta'], 'readonly');
    let studies: StudyInfo[] = [];
    let scales: OpenScalePackage[] = [];
    let scripts: CustomScript[] = [];
    let dataFileCount = 0;

    const rStudies = tx.objectStore('studies').getAll() as IDBRequest<StudyInfo[]>;
    const rScales = tx.objectStore('scales').getAll() as IDBRequest<OpenScalePackage[]>;
    const rScripts = tx.objectStore('scripts').getAll() as IDBRequest<CustomScript[]>;
    const rCount = tx.objectStore('dataFileMeta').count();

    rStudies.onsuccess = () => {
      studies = rStudies.result;
    };
    rScales.onsuccess = () => {
      scales = rScales.result;
    };
    rScripts.onsuccess = () => {
      scripts = rScripts.result;
    };
    rCount.onsuccess = () => {
      dataFileCount = rCount.result;
    };

    tx.oncomplete = () => resolve({ studies, scales, scripts, dataFileCount });
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB bootstrap transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB bootstrap transaction aborted'));
  });
}

/** Seeds starter studies and/or starter scales in ONE single multi-store readwrite transaction. */
export async function dbSeedStarters(
  studies: StudyInfo[],
  scales: OpenScalePackage[],
): Promise<void> {
  const stores: StoreName[] = [];
  if (studies.length > 0) stores.push('studies');
  if (scales.length > 0) stores.push('scales');
  if (stores.length === 0) return;

  await runWriteTx(stores, (tx) => {
    if (studies.length > 0) {
      const sStore = tx.objectStore('studies');
      for (const st of studies) sStore.put(st);
    }
    if (scales.length > 0) {
      const scStore = tx.objectStore('scales');
      for (const sc of scales) scStore.put(sc);
    }
  });
}

// --- Studies ---

export async function dbGetAllStudies(): Promise<StudyInfo[]> {
  return runSingleStoreTx('studies', 'readonly', (s) => s.getAll() as IDBRequest<StudyInfo[]>);
}

export async function dbPutStudy(study: StudyInfo): Promise<void> {
  await runWriteTx(['studies'], (tx) => {
    tx.objectStore('studies').put(study);
  });
}

export async function dbPutStudiesBatch(studies: StudyInfo[]): Promise<void> {
  if (studies.length === 0) return;
  await runWriteTx(['studies'], (tx) => {
    const store = tx.objectStore('studies');
    for (const st of studies) store.put(st);
  });
}

export async function dbDeleteStudy(id: string): Promise<void> {
  await runWriteTx(['studies'], (tx) => {
    tx.objectStore('studies').delete(id);
  });
}

// --- Scales ---

export async function dbGetAllScales(): Promise<OpenScalePackage[]> {
  return runSingleStoreTx('scales', 'readonly', (s) => s.getAll() as IDBRequest<OpenScalePackage[]>);
}

export async function dbPutScale(pkg: OpenScalePackage): Promise<void> {
  await runWriteTx(['scales'], (tx) => {
    tx.objectStore('scales').put(pkg);
  });
}

export async function dbPutScalesBatch(scales: OpenScalePackage[]): Promise<void> {
  if (scales.length === 0) return;
  await runWriteTx(['scales'], (tx) => {
    const store = tx.objectStore('scales');
    for (const pkg of scales) store.put(pkg);
  });
}

export async function dbDeleteScale(code: string): Promise<void> {
  await runWriteTx(['scales'], (tx) => {
    tx.objectStore('scales').delete(code);
  });
}

// --- Scripts ---

export async function dbGetAllScripts(): Promise<CustomScript[]> {
  return runSingleStoreTx('scripts', 'readonly', (s) => s.getAll() as IDBRequest<CustomScript[]>);
}

export async function dbPutScript(script: CustomScript): Promise<void> {
  await runWriteTx(['scripts'], (tx) => {
    tx.objectStore('scripts').put(script);
  });
}

export async function dbDeleteScript(id: string): Promise<void> {
  await runWriteTx(['scripts'], (tx) => {
    tx.objectStore('scripts').delete(id);
  });
}

// --- Data Files (Split Meta + Content Stores) ---

export async function dbCountDataFiles(): Promise<number> {
  return runSingleStoreTx('dataFileMeta', 'readonly', (s) => s.count());
}

export async function dbGetAllDataFileMetas(): Promise<StoredDataFileMeta[]> {
  const metas = await runSingleStoreTx(
    'dataFileMeta',
    'readonly',
    (s) => s.getAll() as IDBRequest<StoredDataFileMeta[]>,
  );
  metas.sort((a, b) => b.updatedAt - a.updatedAt);
  return metas;
}

export async function dbGetRecentDataFileMetas(limit: number): Promise<StoredDataFileMeta[]> {
  if (limit <= 0) return [];
  const db = await openDatabase();
  return new Promise<StoredDataFileMeta[]>((resolve, reject) => {
    const tx = db.transaction('dataFileMeta', 'readonly');
    const idx = tx.objectStore('dataFileMeta').index('by_updatedAt');
    const out: StoredDataFileMeta[] = [];
    const req = idx.openCursor(null, 'prev');
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor && out.length < limit) {
        out.push(cursor.value as StoredDataFileMeta);
        cursor.continue();
      }
    };
    req.onerror = () => reject(req.error ?? new Error('Failed to read recent data file metadata'));
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed on dataFileMeta'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted on dataFileMeta'));
  });
}

export async function dbGetDataFileContent(id: string): Promise<string | null> {
  const record = await runSingleStoreTx(
    'dataFileContents',
    'readonly',
    (s) => s.get(id) as IDBRequest<StoredDataFileContentRecord | undefined>,
  );
  return record ? record.content : null;
}

/** Fetches multiple file contents in ONE single readonly transaction (for Combine CSV / ZIP export). */
export async function dbGetDataFileContentsByIds(ids: string[]): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(ids));
  const out = new Map<string, string>();
  if (uniqueIds.length === 0) return out;

  const db = await openDatabase();
  return new Promise<Map<string, string>>((resolve, reject) => {
    const tx = db.transaction('dataFileContents', 'readonly');
    const store = tx.objectStore('dataFileContents');
    for (const id of uniqueIds) {
      const req = store.get(id) as IDBRequest<StoredDataFileContentRecord | undefined>;
      req.onsuccess = () => {
        if (req.result) {
          out.set(id, req.result.content);
        }
      };
    }
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error ?? new Error('Failed to batch read data file contents'));
    tx.onabort = () => reject(tx.error ?? new Error('Batch content read transaction aborted'));
  });
}

/** Joins metadata and contents in 1 readonly tx (not used on startup; kept for full export/compat). */
export async function dbGetAllDataFiles(): Promise<StoredDataFile[]> {
  const db = await openDatabase();
  return new Promise<StoredDataFile[]>((resolve, reject) => {
    const tx = db.transaction(['dataFileMeta', 'dataFileContents'], 'readonly');
    let metas: StoredDataFileMeta[] = [];
    let bodies: StoredDataFileContentRecord[] = [];
    const rMeta = tx.objectStore('dataFileMeta').getAll() as IDBRequest<StoredDataFileMeta[]>;
    const rBody = tx
      .objectStore('dataFileContents')
      .getAll() as IDBRequest<StoredDataFileContentRecord[]>;

    rMeta.onsuccess = () => {
      metas = rMeta.result;
    };
    rBody.onsuccess = () => {
      bodies = rBody.result;
    };
    tx.oncomplete = () => {
      const bodyMap = new Map<string, string>();
      for (const b of bodies) bodyMap.set(b.id, b.content);
      const joined: StoredDataFile[] = metas.map((m) => ({
        ...m,
        content: bodyMap.get(m.id) ?? '',
      }));
      joined.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(joined);
    };
    tx.onerror = () => reject(tx.error ?? new Error('Failed to read all data files'));
    tx.onabort = () => reject(tx.error ?? new Error('Read all data files transaction aborted'));
  });
}

/**
 * Atomically writes all files' metadata + contents in ONE single multi-store readwrite transaction,
 * returning the updated total count of stored data files without an extra transaction.
 */
export async function dbPutDataFilesBatch(files: StoredDataFile[]): Promise<number> {
  if (files.length === 0) return dbCountDataFiles();
  let nextCount = 0;
  await runWriteTx(['dataFileMeta', 'dataFileContents'], (tx) => {
    const metaStore = tx.objectStore('dataFileMeta');
    const contentStore = tx.objectStore('dataFileContents');
    for (const file of files) {
      metaStore.put(toDataFileMeta(file));
      contentStore.put({ id: file.id, content: file.content } satisfies StoredDataFileContentRecord);
    }
    const countReq = metaStore.count();
    countReq.onsuccess = () => {
      nextCount = countReq.result;
    };
  });
  return nextCount;
}

export async function dbPutDataFile(file: StoredDataFile): Promise<void> {
  await dbPutDataFilesBatch([file]);
}

export async function dbDeleteDataFile(id: string): Promise<number> {
  let nextCount = 0;
  await runWriteTx(['dataFileMeta', 'dataFileContents'], (tx) => {
    const metaStore = tx.objectStore('dataFileMeta');
    metaStore.delete(id);
    tx.objectStore('dataFileContents').delete(id);
    const countReq = metaStore.count();
    countReq.onsuccess = () => {
      nextCount = countReq.result;
    };
  });
  return nextCount;
}

export async function dbDeleteDataFilesBatch(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await runWriteTx(['dataFileMeta', 'dataFileContents'], (tx) => {
    const metaStore = tx.objectStore('dataFileMeta');
    const contentStore = tx.objectStore('dataFileContents');
    for (const id of ids) {
      metaStore.delete(id);
      contentStore.delete(id);
    }
  });
}

export async function dbClearDataFiles(): Promise<void> {
  await runWriteTx(['dataFileMeta', 'dataFileContents'], (tx) => {
    tx.objectStore('dataFileMeta').clear();
    tx.objectStore('dataFileContents').clear();
  });
}
