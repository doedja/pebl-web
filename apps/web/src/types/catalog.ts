export interface ParameterSchemaItem {
  name: string;
  defaultValue: string | number | boolean;
  type: 'number' | 'boolean' | 'string' | 'select';
  description: string;
  options?: Array<string | number>;
}

export type TaskReadiness = 'verified' | 'parsed' | 'upstream-issue';

export interface BatteryTaskMeta {
  id: string;
  name: string;
  entryScript: string;
  entryPath: string;
  domain: string;
  isCore: boolean;
  readiness?: TaskReadiness;
  readinessNotes?: string[];
  description: string;
  citation?: string;
  aboutText?: string;
  languages: string[];
  params: ParameterSchemaItem[];
  thumbnail?: string;
  files: string[];
  sizeBytes: number;
  _searchText?: string;
}

export interface BatteryCatalog {
  generatedAt: string;
  upstreamCommit: string;
  peblVersion: string;
  totalTasks: number;
  coreTasks: number;
  domains: Record<string, number>;
  tasks: BatteryTaskMeta[];
}

export interface SharedMediaAsset {
  path: string;
  basename: string;
  url: string;
}

export interface PeblLibManifest {
  generatedAt: string;
  upstreamCommit: string;
  autoload: string[];
  allFiles: string[];
  settingsFiles: string[];
  sharedMediaFiles?: SharedMediaAsset[];
}

export interface UpstreamLock {
  repo: string;
  branch: string;
  commitSha: string;
  commitDate: string;
  peblVersion: string;
  syncedAt: string;
  counts: {
    batteryTasks: number;
    coreTasks: number;
    peblLibFiles: number;
    mediaFiles: number;
    rgbColors: number;
    upstreamBuiltins: number;
  };
}

export interface ParityEntry {
  namespace: string;
  name: string;
  cppFn: string;
  minArgs: number;
  maxArgs: number;
  status: 'implemented' | 'stubbed' | 'unsupported' | 'missing';
  category?: string;
  note?: string;
}

export interface ParityReport {
  generatedAt: string;
  upstreamCommit: string;
  summary: {
    total: number;
    implemented: number;
    stubbed: number;
    unsupported?: number;
    missing: number;
    webCapableTotal?: number;
    webParityPercent?: number;
    registeredPercent?: number;
    implementedPercent?: number;
    coveragePercent: number;
  };
  byNamespace: Record<
    string,
    { total: number; implemented: number; stubbed: number; unsupported?: number; missing: number }
  >;
  entries: ParityEntry[];
  extras: string[];
}

export interface CustomScript {
  id: string;
  name: string;
  description: string;
  code: string;
  updatedAt: number;
}

export interface StoredDataFile {
  id: string; // e.g. taskId/path or scale/code/id
  path: string;
  sourceTask: string;
  subjectNum: string;
  content: string;
  format: 'csv' | 'txt' | 'json';
  updatedAt: number;
  sizeBytes: number;
}

/** Lightweight metadata stored in IndexedDB `dataFileMeta` (no file body). */
export type StoredDataFileMeta = Omit<StoredDataFile, 'content'>;

/** File body record stored in IndexedDB `dataFileContents`. */
export interface StoredDataFileContentRecord {
  id: string;
  content: string;
}
