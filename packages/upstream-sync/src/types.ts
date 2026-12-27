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

export interface ParameterSchemaItem {
  name: string;
  defaultValue: string | number | boolean;
  type: 'number' | 'boolean' | 'string' | 'select';
  description: string;
  options?: Array<string | number>;
}

export type TaskDomain =
  | 'Attention'
  | 'Memory'
  | 'Executive Function'
  | 'Decision Making'
  | 'Perception & Psychophysics'
  | 'Motor & Timing'
  | 'Surveys & Scales'
  | 'General';

export type TaskReadiness = 'verified' | 'parsed' | 'upstream-issue';

export interface BatteryTaskMeta {
  id: string;
  name: string;
  entryScript: string;
  entryPath: string;
  domain: TaskDomain;
  isCore: boolean;
  readiness: TaskReadiness;
  readinessNotes?: string[];
  description: string;
  citation?: string;
  aboutText?: string;
  languages: string[];
  params: ParameterSchemaItem[];
  thumbnail?: string;
  files: string[];
  sizeBytes: number;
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
  sharedMediaFiles: SharedMediaAsset[];
}

export interface UpstreamBuiltinEntry {
  namespace: string;
  name: string;
  cppFn: string;
  minArgs: number;
  maxArgs: number;
}

export type ParityStatus = 'implemented' | 'stubbed' | 'unsupported' | 'missing';

export interface ParityEntry extends UpstreamBuiltinEntry {
  status: ParityStatus;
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
    unsupported: number;
    missing: number;
    webCapableTotal: number;
    webParityPercent: number;
    registeredPercent: number;
    implementedPercent: number;
    coveragePercent: number;
  };
  byNamespace: Record<
    string,
    { total: number; implemented: number; stubbed: number; unsupported: number; missing: number }
  >;
  entries: ParityEntry[];
  extras: string[];
}
