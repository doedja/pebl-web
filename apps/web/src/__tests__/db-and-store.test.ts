import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { STARTER_SCALES, type OpenScalePackage } from '@pebl-web/scales';
import { STARTER_STUDIES, type StudyInfo } from '@pebl-web/studies';
import { ContentLruCache } from '../lib/contentCache';
import {
  DB_NAME,
  DB_VERSION,
  dbClearDataFiles,
  dbCountDataFiles,
  dbDeleteDataFile,
  dbGetAllDataFileMetas,
  dbGetAllDataFiles,
  dbGetBootstrapSnapshot,
  dbGetDataFileContent,
  dbGetDataFileContentsByIds,
  dbGetRecentDataFileMetas,
  dbPutDataFile,
  dbPutDataFilesBatch,
  dbPutScalesBatch,
  dbPutStudiesBatch,
  dbResetConnectionForTests,
  dbSeedStarters,
} from '../lib/db';
import {
  resetWorkspaceStoreForTests,
  useWorkspaceStore,
} from '../store/useWorkspaceStore';
import type { StoredDataFile } from '../types/catalog';

// --- Minimal standards-faithful in-memory IndexedDB test harness ---

function readKeyPath(obj: unknown, keyPath: string): unknown {
  const parts = keyPath.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

class MockDOMStringList {
  private readonly items: string[];
  constructor(items: Iterable<string>) {
    this.items = Array.from(items);
  }
  get length(): number {
    return this.items.length;
  }
  contains(name: string): boolean {
    return this.items.includes(name);
  }
  item(i: number): string | null {
    return this.items[i] ?? null;
  }
  [Symbol.iterator](): Iterator<string> {
    return this.items[Symbol.iterator]();
  }
}

interface StoreBacking {
  name: string;
  keyPath: string;
  records: Map<unknown, unknown>;
  indexes: Map<string, string>; // indexName -> keyPath
}

interface DbBacking {
  name: string;
  version: number;
  stores: Map<string, StoreBacking>;
}

interface TxRecord {
  stores: string[];
  mode: IDBTransactionMode;
}

class MockIDBRequest<T = unknown> {
  result!: T;
  error: DOMException | Error | null = null;
  onsuccess: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null = null;
  transaction: MockIDBTransaction | null = null;
}

class MockIDBIndex {
  private readonly store: MockIDBObjectStore;
  private readonly keyPath: string;

  constructor(store: MockIDBObjectStore, keyPath: string) {
    this.store = store;
    this.keyPath = keyPath;
  }

  openCursor(_range?: IDBValidKey | IDBKeyRange | null, direction: IDBCursorDirection = 'next') {
    return this.store._openCursorSorted(
      (val) => readKeyPath(val, this.keyPath) as number | string,
      direction,
    );
  }
}

class MockIDBObjectStore {
  private readonly backing: StoreBacking;
  private readonly tx: MockIDBTransaction;
  private readonly factory: MockIDBFactory;

  constructor(backing: StoreBacking, tx: MockIDBTransaction, factory: MockIDBFactory) {
    this.backing = backing;
    this.tx = tx;
    this.factory = factory;
  }

  get indexNames(): MockDOMStringList {
    return new MockDOMStringList(this.backing.indexes.keys());
  }

  createIndex(name: string, keyPath: string): MockIDBIndex {
    this.backing.indexes.set(name, keyPath);
    return new MockIDBIndex(this, keyPath);
  }

  index(name: string): MockIDBIndex {
    const kp = this.backing.indexes.get(name);
    if (!kp) throw new Error(`Index not found: ${name}`);
    return new MockIDBIndex(this, kp);
  }

  put(value: unknown): MockIDBRequest<unknown> {
    return this.tx._enqueue(() => {
      if (this.factory.failNextPut) {
        this.factory.failNextPut = false;
        throw new Error('QuotaExceededError: simulated write failure');
      }
      const cloned = structuredClone(value);
      const key = readKeyPath(cloned, this.backing.keyPath);
      if (key === undefined) {
        throw new Error(`Missing keyPath "${this.backing.keyPath}" on store "${this.backing.name}"`);
      }
      this.backing.records.set(key, cloned);
      return key;
    });
  }

  get(key: unknown): MockIDBRequest<unknown> {
    return this.tx._enqueue(() => {
      const val = this.backing.records.get(key);
      return val === undefined ? undefined : structuredClone(val);
    });
  }

  getAll(): MockIDBRequest<unknown[]> {
    return this.tx._enqueue(() =>
      Array.from(this.backing.records.values()).map((v) => structuredClone(v)),
    );
  }

  count(): MockIDBRequest<number> {
    return this.tx._enqueue(() => this.backing.records.size);
  }

  delete(key: unknown): MockIDBRequest<undefined> {
    return this.tx._enqueue(() => {
      this.backing.records.delete(key);
      return undefined;
    });
  }

  clear(): MockIDBRequest<undefined> {
    return this.tx._enqueue(() => {
      this.backing.records.clear();
      return undefined;
    });
  }

  openCursor(_range?: IDBValidKey | IDBKeyRange | null, direction: IDBCursorDirection = 'next') {
    return this._openCursorSorted(
      (val) => readKeyPath(val, this.backing.keyPath) as number | string,
      direction,
    );
  }

  _openCursorSorted(
    extractKey: (val: unknown) => number | string,
    direction: IDBCursorDirection,
  ): MockIDBRequest<unknown> {
    const req = new MockIDBRequest<unknown>();
    const entries = Array.from(this.backing.records.entries()).map(([k, v]) => ({
      primaryKey: k,
      sortKey: extractKey(v),
      value: structuredClone(v),
    }));
    entries.sort((a, b) => {
      const cmp = a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0;
      return direction === 'prev' ? -cmp : cmp;
    });

    let index = 0;
    const step = () => {
      this.tx._scheduleStep(() => {
        if (this.tx.aborted) return;
        if (index >= entries.length) {
          req.result = null;
          req.onsuccess?.({ target: req } as unknown as Event);
          return;
        }
        const entry = entries[index++];
        const cursor = {
          key: entry.sortKey,
          primaryKey: entry.primaryKey,
          value: entry.value,
          continue: () => step(),
        };
        req.result = cursor;
        req.onsuccess?.({ target: req } as unknown as Event);
      });
    };
    step();
    return req;
  }
}

class MockIDBTransaction {
  private readonly dbBacking: DbBacking;
  private readonly allowedStores: Set<string>;
  private readonly factory: MockIDBFactory;
  private readonly mode: IDBTransactionMode;
  private readonly snapshot: Map<string, StoreBacking> | null;
  private pendingOps = 0;
  private finished = false;
  aborted = false;
  error: Error | null = null;
  oncomplete: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onabort: ((ev: Event) => void) | null = null;

  constructor(
    dbBacking: DbBacking,
    storeNames: string[],
    mode: IDBTransactionMode,
    factory: MockIDBFactory,
    snapshotForRollback: Map<string, StoreBacking> | null = null,
  ) {
    this.dbBacking = dbBacking;
    this.allowedStores = new Set(storeNames);
    this.mode = mode;
    this.factory = factory;
    this.snapshot = snapshotForRollback;
  }

  objectStore(name: string): MockIDBObjectStore {
    if (this.mode !== 'versionchange' && !this.allowedStores.has(name)) {
      throw new Error(`Store "${name}" not in transaction scope`);
    }
    const backing = this.dbBacking.stores.get(name);
    if (!backing) throw new Error(`Object store not found: ${name}`);
    return new MockIDBObjectStore(backing, this, this.factory);
  }

  abort(): void {
    if (this.aborted || this.finished) return;
    this.aborted = true;
    this.finished = true;
    if (this.snapshot) {
      this.dbBacking.stores = this.snapshot;
    }
    queueMicrotask(() => {
      this.onabort?.({ target: this } as unknown as Event);
    });
  }

  _enqueue<T>(work: () => T): MockIDBRequest<T> {
    const req = new MockIDBRequest<T>();
    this._scheduleStep(() => {
      if (this.aborted) return;
      try {
        req.result = work();
        req.onsuccess?.({ target: req } as unknown as Event);
      } catch (err) {
        this.error = err as Error;
        req.error = err as Error;
        req.onerror?.({ target: req } as unknown as Event);
        this._fail(err as Error);
      }
    });
    return req;
  }

  _scheduleStep(fn: () => void): void {
    this.pendingOps++;
    queueMicrotask(() => {
      try {
        fn();
      } catch (err) {
        this._fail(err as Error);
      } finally {
        this.pendingOps--;
        this._maybeComplete();
      }
    });
  }

  _finishSetup(): void {
    this._maybeComplete();
  }

  private _fail(err: Error): void {
    if (this.aborted || this.finished) return;
    this.aborted = true;
    this.finished = true;
    this.error = err;
    if (this.snapshot) {
      this.dbBacking.stores = this.snapshot;
    }
    queueMicrotask(() => {
      this.onerror?.({ target: this } as unknown as Event);
      this.onabort?.({ target: this } as unknown as Event);
    });
  }

  private _maybeComplete(): void {
    if (this.pendingOps === 0 && !this.aborted && !this.finished) {
      this.finished = true;
      queueMicrotask(() => {
        if (!this.aborted) {
          this.oncomplete?.({ target: this } as unknown as Event);
        }
      });
    }
  }
}

function cloneStoresSnapshot(stores: Map<string, StoreBacking>): Map<string, StoreBacking> {
  const out = new Map<string, StoreBacking>();
  for (const [name, s] of stores) {
    const recClone = new Map<unknown, unknown>();
    for (const [k, v] of s.records) recClone.set(k, structuredClone(v));
    out.set(name, {
      name: s.name,
      keyPath: s.keyPath,
      records: recClone,
      indexes: new Map(s.indexes),
    });
  }
  return out;
}

class MockIDBDatabase {
  private readonly backing: DbBacking;
  private readonly factory: MockIDBFactory;
  onversionchange: (() => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;

  constructor(backing: DbBacking, factory: MockIDBFactory) {
    this.backing = backing;
    this.factory = factory;
  }

  get name(): string {
    return this.backing.name;
  }

  get version(): number {
    return this.backing.version;
  }

  get objectStoreNames(): MockDOMStringList {
    return new MockDOMStringList(this.backing.stores.keys());
  }

  createObjectStore(name: string, options: { keyPath: string }): MockIDBObjectStore {
    const storeBacking: StoreBacking = {
      name,
      keyPath: options.keyPath,
      records: new Map(),
      indexes: new Map(),
    };
    this.backing.stores.set(name, storeBacking);
    return new MockIDBObjectStore(
      storeBacking,
      this.factory._activeUpgradeTx!,
      this.factory,
    );
  }

  deleteObjectStore(name: string): void {
    if (!this.factory._activeUpgradeTx) {
      throw new Error('InvalidStateError: deleteObjectStore outside versionchange');
    }
    this.backing.stores.delete(name);
  }

  transaction(
    storeNames: string | string[],
    mode: IDBTransactionMode = 'readonly',
  ): MockIDBTransaction {
    const list = Array.isArray(storeNames) ? storeNames : [storeNames];
    this.factory.txLog.push({ stores: list, mode });
    const snapshot = mode === 'readwrite' ? cloneStoresSnapshot(this.backing.stores) : null;
    const tx = new MockIDBTransaction(this.backing, list, mode, this.factory, snapshot);
    queueMicrotask(() => tx._finishSetup());
    return tx;
  }

  close(): void {
    this.closed = true;
  }
}

class MockIDBFactory {
  readonly dbs = new Map<string, DbBacking>();
  txLog: TxRecord[] = [];
  failNextOpen = false;
  failNextPut = false;
  _activeUpgradeTx: MockIDBTransaction | null = null;

  resetStats(): void {
    this.txLog = [];
  }

  open(name: string, version?: number): MockIDBRequest<MockIDBDatabase> {
    const req = new MockIDBRequest<MockIDBDatabase>();
    queueMicrotask(() => {
      if (this.failNextOpen) {
        this.failNextOpen = false;
        req.error = new Error('Simulated IndexedDB open failure');
        req.onerror?.({ target: req } as unknown as Event);
        return;
      }

      let backing = this.dbs.get(name);
      const oldVersion = backing ? backing.version : 0;
      const targetVersion = version ?? (backing ? backing.version : 1);

      if (!backing) {
        backing = { name, version: 0, stores: new Map() };
        this.dbs.set(name, backing);
      }

      const db = new MockIDBDatabase(backing, this);
      req.result = db;

      if (targetVersion > oldVersion) {
        const snapshot = cloneStoresSnapshot(backing.stores);
        const upgradeTx = new MockIDBTransaction(
          backing,
          Array.from(backing.stores.keys()),
          'versionchange',
          this,
          snapshot,
        );
        req.transaction = upgradeTx;
        this._activeUpgradeTx = upgradeTx;
        const prevVersion = backing.version;
        backing.version = targetVersion;

        upgradeTx.oncomplete = () => {
          this._activeUpgradeTx = null;
          req.transaction = null;
          req.onsuccess?.({ target: req } as unknown as Event);
        };
        upgradeTx.onerror = () => {
          this._activeUpgradeTx = null;
          req.transaction = null;
          backing!.version = prevVersion;
          req.error = upgradeTx.error ?? new Error('Upgrade transaction failed');
          req.onerror?.({ target: req } as unknown as Event);
        };
        upgradeTx.onabort = () => {
          this._activeUpgradeTx = null;
          req.transaction = null;
          backing!.version = prevVersion;
          if (!req.error) {
            req.error = upgradeTx.error ?? new Error('Upgrade transaction aborted');
            req.onerror?.({ target: req } as unknown as Event);
          }
        };

        try {
          req.onupgradeneeded?.({
            oldVersion,
            newVersion: targetVersion,
            target: req,
          } as unknown as IDBVersionChangeEvent);
          upgradeTx._finishSetup();
        } catch (err) {
          backing.stores = snapshot;
          backing.version = prevVersion;
          this._activeUpgradeTx = null;
          req.transaction = null;
          req.error = err as Error;
          req.onerror?.({ target: req } as unknown as Event);
        }
      } else {
        req.onsuccess?.({ target: req } as unknown as Event);
      }
    });
    return req;
  }

  deleteDatabase(name: string): MockIDBRequest<undefined> {
    const req = new MockIDBRequest<undefined>();
    queueMicrotask(() => {
      this.dbs.delete(name);
      req.onsuccess?.({ target: req } as unknown as Event);
    });
    return req;
  }
}

function makeFile(idx: number, content?: string): StoredDataFile {
  const body =
    content ?? `subnum,trial,rt\n${100 + idx},1,${300 + (idx % 100)}\n${100 + idx},2,${320 + (idx % 100)}\n`;
  return {
    id: `task_${idx % 10}/data/sub_${idx}.csv`,
    path: `data/sub_${idx}.csv`,
    sourceTask: `task_${idx % 10}`,
    subjectNum: String(100 + idx),
    content: body,
    format: 'csv',
    updatedAt: 1_700_000_000_000 + idx * 1000,
    sizeBytes: body.length,
  };
}

function seedLegacyV1Database(factory: MockIDBFactory, files: Array<Partial<StoredDataFile>>): void {
  const dataFilesMap = new Map<unknown, unknown>();
  for (const f of files) {
    dataFilesMap.set(f.id, structuredClone(f));
  }
  const studiesMap = new Map<unknown, unknown>();
  studiesMap.set(STARTER_STUDIES[0].id, structuredClone(STARTER_STUDIES[0]));
  const scalesMap = new Map<unknown, unknown>();
  scalesMap.set(
    STARTER_SCALES[0].definition.scale_info.code,
    structuredClone(STARTER_SCALES[0]),
  );

  factory.dbs.set(DB_NAME, {
    name: DB_NAME,
    version: 1,
    stores: new Map([
      ['studies', { name: 'studies', keyPath: 'id', records: studiesMap, indexes: new Map() }],
      [
        'scales',
        {
          name: 'scales',
          keyPath: 'definition.scale_info.code',
          records: scalesMap,
          indexes: new Map(),
        },
      ],
      ['scripts', { name: 'scripts', keyPath: 'id', records: new Map(), indexes: new Map() }],
      ['dataFiles', { name: 'dataFiles', keyPath: 'id', records: dataFilesMap, indexes: new Map() }],
    ]),
  });
}

let mockIdb: MockIDBFactory;

beforeEach(() => {
  dbResetConnectionForTests();
  resetWorkspaceStoreForTests();
  mockIdb = new MockIDBFactory();
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = mockIdb;
});

// --- Tests ---

describe('ContentLruCache', () => {
  it('enforces maxEntries and refreshes recency on get()', () => {
    const cache = new ContentLruCache(3, 1024 * 1024);
    cache.set('a', 'alpha');
    cache.set('b', 'beta');
    cache.set('c', 'gamma');
    assert.equal(cache.size, 3);

    // Touch 'a' so 'b' becomes LRU
    assert.equal(cache.get('a'), 'alpha');
    cache.set('d', 'delta');

    assert.equal(cache.size, 3);
    assert.equal(cache.has('b'), false);
    assert.equal(cache.has('a'), true);
    assert.equal(cache.has('c'), true);
    assert.equal(cache.has('d'), true);
  });

  it('enforces byte cap while always retaining the single newly inserted oversized file', () => {
    // 100-byte UTF-16 cap (50 chars)
    const cache = new ContentLruCache(20, 100);
    cache.set('f1', 'x'.repeat(20)); // 40 B
    cache.set('f2', 'y'.repeat(20)); // 40 B -> total 80 B
    assert.equal(cache.size, 2);

    cache.set('f3', 'z'.repeat(20)); // +40 B -> 120 B > 100 B -> evicts f1
    assert.equal(cache.size, 2);
    assert.equal(cache.has('f1'), false);
    assert.equal(cache.has('f2'), true);
    assert.equal(cache.has('f3'), true);

    // Single file larger than entire cap: evicts older entries, keeps itself viewable
    cache.set('huge', 'h'.repeat(100)); // 200 B
    assert.equal(cache.size, 1);
    assert.equal(cache.get('huge'), 'h'.repeat(100));
  });

  it('preserves empty string content without treating it as cache miss', () => {
    const cache = new ContentLruCache(5, 1024);
    cache.set('empty', '');
    assert.equal(cache.has('empty'), true);
    assert.equal(cache.get('empty'), '');
    assert.equal(cache.totalBytes, 0);
  });
});

describe('IndexedDB v2 schema, v1->v2 migration & batch primitives', () => {
  it('migrates a pre-populated v1 database (1,500 files + edge cases) losslessly to v2', async () => {
    const legacyFiles: Array<Partial<StoredDataFile>> = [];
    for (let i = 0; i < 1500; i++) {
      legacyFiles.push(makeFile(i));
    }
    // Edge case: empty content and missing sizeBytes
    legacyFiles.push({
      id: 'edge/empty.csv',
      path: 'data/empty.csv',
      sourceTask: 'edge',
      subjectNum: '999',
      content: '',
      format: 'csv',
      updatedAt: 1_800_000_000_000,
    });
    seedLegacyV1Database(mockIdb, legacyFiles);

    const count = await dbCountDataFiles();
    assert.equal(count, 1501);

    // Legacy `dataFiles` store must be removed after atomic migration
    const backing = mockIdb.dbs.get(DB_NAME)!;
    assert.equal(backing.version, DB_VERSION);
    assert.equal(backing.stores.has('dataFiles'), false);
    assert.equal(backing.stores.has('dataFileMeta'), true);
    assert.equal(backing.stores.has('dataFileContents'), true);
    assert.equal(backing.stores.get('dataFileMeta')!.indexes.has('by_updatedAt'), true);

    // Metadata store must NOT carry `content` field and must be sorted descending by updatedAt
    const metas = await dbGetAllDataFileMetas();
    assert.equal(metas.length, 1501);
    assert.equal(metas[0].id, 'edge/empty.csv');
    assert.equal(metas[0].sizeBytes, 0);
    assert.equal('content' in metas[0], false);
    assert.ok(metas[1].updatedAt > metas[2].updatedAt);

    // Spot-check migrated bodies match byte-for-byte including empty file and first/last records
    assert.equal(await dbGetDataFileContent('edge/empty.csv'), '');
    assert.equal(await dbGetDataFileContent(legacyFiles[0].id!), legacyFiles[0].content);
    assert.equal(await dbGetDataFileContent(legacyFiles[749].id!), legacyFiles[749].content);
    assert.equal(await dbGetDataFileContent(legacyFiles[1499].id!), legacyFiles[1499].content);

    // Recent cursor query via by_updatedAt index returns newest N descending
    const recent5 = await dbGetRecentDataFileMetas(5);
    assert.equal(recent5.length, 5);
    assert.equal(recent5[0].id, 'edge/empty.csv');
    assert.equal(recent5[1].id, legacyFiles[1499].id);

    // Existing v1 studies & scales survived intact
    const snap = await dbGetBootstrapSnapshot();
    assert.equal(snap.studies.length, 1);
    assert.equal(snap.scales.length, 1);
    assert.equal(snap.dataFileCount, 1501);
  });

  it('rolls back cleanly if v1 -> v2 migration fails mid-upgrade (0 data loss)', async () => {
    seedLegacyV1Database(mockIdb, [makeFile(1), makeFile(2)]);
    mockIdb.failNextPut = true;

    await assert.rejects(() => dbCountDataFiles(), /QuotaExceededError|Upgrade/);

    // v1 database and legacy `dataFiles` store must still be completely intact
    const backing = mockIdb.dbs.get(DB_NAME)!;
    assert.equal(backing.version, 1);
    assert.equal(backing.stores.has('dataFiles'), true);
    assert.equal(backing.stores.get('dataFiles')!.records.size, 2);

    // Next attempt succeeds cleanly and migrates both files
    const count = await dbCountDataFiles();
    assert.equal(count, 2);
    assert.equal(await dbGetDataFileContent(makeFile(1).id), makeFile(1).content);
  });

  it('executes batch put (50 files), multi-id read, delete, and clear each in 1 single transaction', async () => {
    const batch = Array.from({ length: 50 }, (_, i) => makeFile(i));
    await dbCountDataFiles(); // open DB first
    mockIdb.resetStats();

    // 1. Batch write 50 files -> 1 single atomic readwrite tx across meta + contents
    const countAfterBatch = await dbPutDataFilesBatch(batch);
    assert.equal(countAfterBatch, 50);
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(mockIdb.txLog[0].mode, 'readwrite');
    assert.deepEqual(mockIdb.txLog[0].stores, ['dataFileMeta', 'dataFileContents']);

    // 2. Multi-id content read -> 1 single readonly tx on dataFileContents
    mockIdb.resetStats();
    const map = await dbGetDataFileContentsByIds([batch[0].id, batch[25].id, batch[49].id, 'missing']);
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(mockIdb.txLog[0].mode, 'readonly');
    assert.equal(map.size, 3);
    assert.equal(map.get(batch[25].id), batch[25].content);

    // 3. Delete 1 file -> removes from BOTH meta and content in 1 tx
    mockIdb.resetStats();
    const countAfterDel = await dbDeleteDataFile(batch[0].id);
    assert.equal(countAfterDel, 49);
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(await dbGetDataFileContent(batch[0].id), null);

    // 4. Backward-compat join dbGetAllDataFiles
    const all = await dbGetAllDataFiles();
    assert.equal(all.length, 49);

    // 5. Clear all -> clears BOTH stores in 1 tx
    mockIdb.resetStats();
    await dbClearDataFiles();
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(await dbCountDataFiles(), 0);
    assert.equal(await dbGetDataFileContent(batch[1].id), null);
  });

  it('batches starter studies + scales and standalone batch puts into 1 single transaction', async () => {
    await dbCountDataFiles();
    mockIdb.resetStats();

    await dbSeedStarters([...STARTER_STUDIES], [...STARTER_SCALES]);
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(mockIdb.txLog[0].mode, 'readwrite');
    assert.deepEqual(mockIdb.txLog[0].stores, ['studies', 'scales']);

    mockIdb.resetStats();
    await dbPutStudiesBatch([...STARTER_STUDIES]);
    assert.equal(mockIdb.txLog.length, 1);

    mockIdb.resetStats();
    await dbPutScalesBatch([...STARTER_SCALES]);
    assert.equal(mockIdb.txLog.length, 1);
  });

  it('recovers cleanly after an initial IndexedDB open failure', async () => {
    mockIdb.failNextOpen = true;
    await assert.rejects(() => dbCountDataFiles(), /Simulated IndexedDB open failure/);

    // Subsequent call retries open and succeeds
    await dbPutDataFile(makeFile(1));
    assert.equal(await dbCountDataFiles(), 1);
  });
});

describe('useWorkspaceStore lazy hydration & debounced persistence', () => {
  it('cold empty startup uses exactly 2 IDB transactions (down from 11) and warm startup uses 1 tx without loading file bodies', async () => {
    // Cold empty visit
    await useWorkspaceStore.getState().hydrate();
    assert.equal(mockIdb.txLog.length, 2);
    assert.equal(mockIdb.txLog[0].mode, 'readonly');
    assert.equal(mockIdb.txLog[1].mode, 'readwrite');
    assert.equal(useWorkspaceStore.getState().studies.length, STARTER_STUDIES.length);
    assert.equal(useWorkspaceStore.getState().scales.length, STARTER_SCALES.length);
    assert.equal(useWorkspaceStore.getState().dataFileCount, 0);
    assert.equal(useWorkspaceStore.getState().dataFileMetasLoaded, false);

    // Seed 200 data files on disk, then simulate fresh app boot
    await dbPutDataFilesBatch(Array.from({ length: 200 }, (_, i) => makeFile(i)));
    resetWorkspaceStoreForTests();
    dbResetConnectionForTests();
    mockIdb.resetStats();

    // Warm visit with 200 files -> EXACTLY 1 readonly tx, 0 bodies loaded, 0 metas loaded!
    await useWorkspaceStore.getState().hydrate();
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(mockIdb.txLog[0].mode, 'readonly');
    assert.equal(useWorkspaceStore.getState().dataFileCount, 200);
    assert.equal(useWorkspaceStore.getState().dataFileMetasLoaded, false);
    assert.equal(useWorkspaceStore.getState().dataFileMetas.length, 0);
    assert.equal(Object.keys(useWorkspaceStore.getState().dataFileContents).length, 0);

    // Lazy metadata load on DataPage mount (deduplicates concurrent calls!)
    mockIdb.resetStats();
    const [m1, m2] = await Promise.all([
      useWorkspaceStore.getState().ensureDataFileMetasLoaded(),
      useWorkspaceStore.getState().ensureDataFileMetasLoaded(),
    ]);
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(m1.length, 200);
    assert.equal(m2.length, 200);
    assert.equal(useWorkspaceStore.getState().dataFileMetasLoaded, true);

    // Lazy on-demand content load caches in bounded LRU (second read = 0 IDB txs!)
    mockIdb.resetStats();
    const targetId = m1[0].id;
    const body1 = await useWorkspaceStore.getState().loadDataFileContent(targetId);
    assert.equal(mockIdb.txLog.length, 1);
    assert.ok(body1 && body1.startsWith('subnum,trial,rt'));

    const body2 = await useWorkspaceStore.getState().loadDataFileContent(targetId);
    assert.equal(mockIdb.txLog.length, 1); // cache hit -> 0 extra IDB txs!
    assert.equal(body2, body1);

    // Load 25 distinct files -> bounded LRU keeps at most 20 entries in state!
    for (let i = 0; i < 25; i++) {
      await useWorkspaceStore.getState().loadDataFileContent(m1[i].id);
    }
    assert.equal(Object.keys(useWorkspaceStore.getState().dataFileContents).length, 20);
  });

  it('guards against concurrent delete while content load is in flight and batches saveDataFiles in 1 tx', async () => {
    await useWorkspaceStore.getState().hydrate();
    mockIdb.resetStats();

    const files = Array.from({ length: 15 }, (_, i) => makeFile(i));
    await useWorkspaceStore.getState().saveDataFiles(files);
    assert.equal(mockIdb.txLog.length, 1); // 1 single tx including updated count!
    assert.equal(useWorkspaceStore.getState().dataFileCount, 15);

    // Concurrent load + delete of same file must not leave ghost content in cache
    const id = files[0].id;
    const loadP = useWorkspaceStore.getState().loadDataFileContent(id);
    await useWorkspaceStore.getState().removeDataFile(id);
    await loadP;

    assert.equal(useWorkspaceStore.getState().dataFileContents[id], undefined);
    assert.equal(useWorkspaceStore.getState().dataFileCount, 14);
  });

  it('coalesces 30 study & scale keystrokes into 1 IDB write tx, preserves list order, flushes on demand, and cancels on delete', async () => {
    await useWorkspaceStore.getState().hydrate();
    mockIdb.resetStats();

    const originalStudies = useWorkspaceStore.getState().studies;
    assert.ok(originalStudies.length >= 2);
    // Edit the SECOND study to confirm list order stays stable (does not jump to index 0!)
    const targetStudy: StudyInfo = originalStudies[1];

    for (let i = 1; i <= 30; i++) {
      useWorkspaceStore
        .getState()
        .updateStudyDebounced({ ...targetStudy, study_name: `Protocol ${'A'.repeat(i)}` }, 40);
    }

    // Immediate optimistic state update & stable list index, 0 IDB writes during typing!
    assert.equal(mockIdb.txLog.length, 0);
    assert.equal(useWorkspaceStore.getState().studies[1].id, targetStudy.id);
    assert.equal(useWorkspaceStore.getState().studies[1].study_name, `Protocol ${'A'.repeat(30)}`);

    // Wait for debounce timer to fire -> EXACTLY 1 readwrite tx!
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(mockIdb.txLog[0].mode, 'readwrite');
    assert.deepEqual(mockIdb.txLog[0].stores, ['studies']);

    // Verify persisted value on disk matches final 30-char string
    const snap = await dbGetBootstrapSnapshot();
    const persisted = snap.studies.find((s) => s.id === targetStudy.id)!;
    assert.equal(persisted.study_name, `Protocol ${'A'.repeat(30)}`);

    // Repeat for Scales: 30 keystrokes + explicit flushPendingScaleWrites() -> 1 tx!
    mockIdb.resetStats();
    const targetScale: OpenScalePackage = useWorkspaceStore.getState().scales[1];
    for (let i = 1; i <= 30; i++) {
      useWorkspaceStore.getState().updateScaleDebounced(
        {
          ...targetScale,
          definition: {
            ...targetScale.definition,
            scale_info: {
              ...targetScale.definition.scale_info,
              name: `Scale ${'X'.repeat(i)}`,
            },
          },
        },
        300,
      );
    }
    assert.equal(mockIdb.txLog.length, 0);
    await useWorkspaceStore.getState().flushPendingScaleWrites();
    assert.equal(mockIdb.txLog.length, 1);
    assert.equal(mockIdb.txLog[0].mode, 'readwrite');

    // Deleting a study with a pending debounce cancels the timer so it is NEVER resurrected!
    mockIdb.resetStats();
    useWorkspaceStore
      .getState()
      .updateStudyDebounced({ ...targetStudy, study_name: 'Will be deleted' }, 30);
    await useWorkspaceStore.getState().removeStudy(targetStudy.id);
    await new Promise((r) => setTimeout(r, 70));
    const afterDel = await dbGetBootstrapSnapshot();
    assert.equal(afterDel.studies.find((s) => s.id === targetStudy.id), undefined);

    // Batch scale import writes N scales in 1 single tx!
    mockIdb.resetStats();
    await useWorkspaceStore.getState().saveScalesBatch([...STARTER_SCALES]);
    assert.equal(mockIdb.txLog.length, 1);
    assert.deepEqual(mockIdb.txLog[0].stores, ['scales']);
  });
});
