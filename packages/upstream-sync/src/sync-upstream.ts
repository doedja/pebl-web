import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseLenientJson } from '@pebl-web/engine';
import type {
  BatteryCatalog,
  BatteryTaskMeta,
  ParameterSchemaItem,
  PeblLibManifest,
  TaskDomain,
  UpstreamBuiltinEntry,
  UpstreamLock,
} from './types.js';

const REPO_URL = 'https://github.com/stmueller/pebl.git';
const MAX_ASSET_BYTES = 8 * 1024 * 1024; // 8 MB per file cap for fast web loading

const SPARSE_PATHS = [
  'pebl-lib',
  'battery',
  'media/fonts',
  'media/settings',
  'media/sounds',
  'media/images',
  'media/text',
  'core-battery-manifest.json',
  'src/libs/Functions.h',
  'src/base/grammar.y',
  'src/objects/RGBColorNames.h',
  'COPYING',
  'Makefile',
];

const AUTOLOAD_LIBS = [
  'Utility.pbl',
  'Design.pbl',
  'Graphics.pbl',
  'Math.pbl',
  'UI.pbl',
  'Layout.pbl',
  'HTML.pbl',
  'Transfer.pbl',
];

const VERIFIED_CORE_TASKS = new Set([
  'srt',
  'flanker',
  'gonogo',
  'fourchoice',
  'stroop-color',
  'ANT',
  'BNT',
  'BST',
  'clocktest',
  'crt',
  'dspan',
  'manikin',
  'oddball',
  'pcpt',
  'pcpt-ax',
  'ppvt',
  'stroop-number',
  'stroop-vic',
  'timewall',
  'toav',
  'urns',
  'wpt',
]);

const KNOWN_UPSTREAM_ISSUES: Record<string, { blocking: boolean; note: string }> = {
  mspan: {
    blocking: true,
    note: 'Upstream buildup.pbl calls GetTranslations("buildup", lang), but upstream only ships translations/mspan.pbl-en.json.',
  },
  screencalibrate: {
    blocking: true,
    note: 'Upstream screencalibrate.pbl:35 calls undefined Quote() instead of global gQuote.',
  },
  tapping: {
    blocking: true,
    note: 'Upstream tapping.pbl:358 references gStrings.inst1 while translations/tapping.pbl-en.json defines INST1A–INST1D.',
  },
  SRRT: {
    blocking: true,
    note: 'Upstream SRRT.pbl is an unfinished 20-line stub that exits immediately after initialization.',
  },
  figuralfluency: {
    blocking: true,
    note: 'Upstream figuralfluency.pbl is an incomplete draft (comments out FigTrial and passes vertices=0 to PlotFigure).',
  },
  kohs: {
    blocking: false,
    note: 'Upstream kohs.pbl:10-11 places DONE (y=560) and SAVE (y=580) 20px apart at 30pt font.',
  },
  microscope: {
    blocking: false,
    note: 'Upstream microscope.pbl:14 always prompts for subject ID via GetSubNum(gWin), ignoring --sub.',
  },
  stroopM: {
    blocking: false,
    note: 'Upstream pr-stroop.pbl hardcodes Spanish (gLanguage <- "es") and always prompts via GetSubNum(gWin).',
  },
};

const DOMAIN_KEYWORDS: Array<{ domain: TaskDomain; patterns: string[] }> = [
  {
    domain: 'Attention',
    patterns: [
      'flanker',
      'ant',
      'stroop',
      'attention',
      'vigilance',
      'pcpt',
      'cpt',
      'posner',
      'spatialcue',
      'spatialcuing',
      'antisaccade',
      'oddball',
      'vsearch',
      'search',
      'mot',
      'mullerlyer',
      'mackworth',
      'clocktest',
      'toav',
      'srt',
      'crt',
      'fourchoice',
      'simon',
      'snarc',
      'srrt',
      'global',
      'kanizsa',
      'change',
    ],
  },
  {
    domain: 'Memory',
    patterns: [
      'corsi',
      'dspan',
      'span',
      'nback',
      'memory',
      'sternberg',
      'drm',
      'luckvogel',
      'brownpeterson',
      'itemorder',
      'freerecall',
      'recall',
      'pairassoc',
      'matchtosample',
      'mts',
      'reading',
      'operation',
      'symmetry',
      'objectjudgment',
      'rotation',
      'manikin',
      'pasat',
    ],
  },
  {
    domain: 'Executive Function',
    patterns: [
      'bcst',
      'pcst',
      'wcst',
      'card sort',
      'toh',
      'tol',
      'tower',
      'gonogo',
      'switch',
      'trails',
      'ptrails',
      'connections',
      'plusminus',
      'digitsymbol',
      'symbol',
      'bst',
      'randomgeneration',
      'fluency',
      'bnt',
      'ppvt',
      'rat',
      'wpt',
      'aman',
      'mathproc',
      'inhibition',
      'planning',
    ],
  },
  {
    domain: 'Decision Making',
    patterns: [
      'iowa',
      'igt',
      'bart',
      'balloon',
      'gambl',
      'risk',
      'urns',
      'probrev',
      'bandit',
      'delay',
      'discount',
      'hungry',
      'beads',
      'decision',
      'weather',
      'tnt',
    ],
  },
  {
    domain: 'Perception & Psychophysics',
    patterns: [
      'pattcomp',
      'fitts',
      'mental',
      'line',
      'dot',
      'numerosity',
      'gabor',
      'flicker',
      'color',
      'contrast',
      'pitch',
      'audio',
      'threshold',
      'psychophys',
      'visual',
      'illusion',
      'ebbinghaus',
      'ponzo',
      'horopt',
      'weber',
      'stevens',
      'judgment',
      'aiming',
      'canum',
    ],
  },
  {
    domain: 'Motor & Timing',
    patterns: [
      'tapping',
      'pursuit',
      'rotor',
      'timewall',
      'time',
      'timing',
      'finger',
      'dexterity',
      'motor',
      'track',
      'move',
      'typing',
      'reaction',
    ],
  },
  {
    domain: 'Surveys & Scales',
    patterns: [
      'tlx',
      'sus',
      'sssq',
      'vas',
      'scale',
      'bigfive',
      'survey',
      'affectgrid',
      'tiredness',
      'fatigue',
      'sleep',
      'grit',
      'mood',
      'quest',
      'demog',
      'consent',
      'ebq',
      'pss',
      'eq',
    ],
  },
];

function findRepoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

function runGit(args: string[], cwd?: string): string {
  return execFileSync(
    'git',
    ['-c', 'http.version=HTTP/1.1', ...args],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    },
  ).trim();
}

function ensureUpstreamRepo(cacheDir: string, opts: { locked: boolean; offline: boolean }): {
  commitSha: string;
  commitDate: string;
} {
  fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
  const root = findRepoRoot();
  const lockPath = path.join(root, 'upstream.lock.json');
  const lockedSha =
    opts.locked && fs.existsSync(lockPath)
      ? (JSON.parse(fs.readFileSync(lockPath, 'utf8')) as UpstreamLock).commitSha
      : null;

  if (!fs.existsSync(path.join(cacheDir, '.git'))) {
    console.log(`[sync:upstream] Cloning sparse shallow copy of ${REPO_URL} ...`);
    execFileSync(
      'git',
      [
        '-c',
        'http.version=HTTP/1.1',
        'clone',
        '--depth',
        '1',
        '--filter=blob:none',
        '--no-checkout',
        '--sparse',
        REPO_URL,
        cacheDir,
      ],
      { stdio: 'inherit', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    );
    execFileSync('git', ['sparse-checkout', 'set', '--no-cone', ...SPARSE_PATHS.map((p) => `/${p}`)], {
      cwd: cacheDir,
      stdio: 'inherit',
    });
    if (lockedSha) {
      execFileSync('git', ['-c', 'http.version=HTTP/1.1', 'fetch', '--depth', '1', 'origin', lockedSha], {
        cwd: cacheDir,
        stdio: 'inherit',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      execFileSync('git', ['checkout', lockedSha], { cwd: cacheDir, stdio: 'inherit' });
    } else {
      execFileSync('git', ['checkout'], { cwd: cacheDir, stdio: 'inherit' });
    }
  } else {
    console.log(`[sync:upstream] Updating existing sparse checkout at ${cacheDir} ...`);
    execFileSync('git', ['sparse-checkout', 'set', '--no-cone', ...SPARSE_PATHS.map((p) => `/${p}`)], {
      cwd: cacheDir,
      stdio: 'inherit',
    });
    if (lockedSha) {
      const current = runGit(['rev-parse', 'HEAD'], cacheDir);
      if (current !== lockedSha) {
        if (opts.offline) {
          throw new Error(`Offline locked sync failed: cache is ${current}, lock expects ${lockedSha}`);
        }
        execFileSync('git', ['-c', 'http.version=HTTP/1.1', 'fetch', '--depth', '1', 'origin', lockedSha], {
          cwd: cacheDir,
          stdio: 'inherit',
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        });
        execFileSync('git', ['reset', '--hard', lockedSha], { cwd: cacheDir, stdio: 'inherit' });
      }
    } else if (!opts.offline) {
      execFileSync('git', ['-c', 'http.version=HTTP/1.1', 'fetch', '--depth', '1', 'origin', 'main'], {
        cwd: cacheDir,
        stdio: 'inherit',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      execFileSync('git', ['reset', '--hard', 'FETCH_HEAD'], { cwd: cacheDir, stdio: 'inherit' });
    } else {
      console.log('[sync:upstream] Offline mode: using existing cached commit.');
    }
  }
  const commitSha = runGit(['rev-parse', 'HEAD'], cacheDir);
  const commitDate = runGit(['log', '-1', '--format=%cI'], cacheDir);
  return { commitSha, commitDate };
}

function rmSafe(target: string): void {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

function shouldSkipPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  const base = path.posix.basename(norm);
  if (base === '.DS_Store' || base.endsWith('~') || base.endsWith('.pyc')) return true;
  if (base.endsWith('.zip') || base.endsWith('.config')) return true;
  if (base.includes('-report.html') || base.includes('-report.txt')) return true;
  if (norm.includes('/data/') || norm.startsWith('data/')) return true;
  if (norm.includes('/.git/') || norm.startsWith('.git/') || norm.includes('/.claude/')) return true;
  if (norm.includes('__pycache__/')) return true;
  if (base === 'NotoSansCJK-Regular.ttc') return true;
  return false;
}

function copyFilteredDir(srcDir: string, dstDir: string, baseRel = ''): { count: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  if (!fs.existsSync(srcDir)) return { count, bytes };
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
    if (shouldSkipPath(rel)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(srcPath);
    } catch {
      continue; // Skip broken symlinks
    }
    if (stat.isDirectory()) {
      const sub = copyFilteredDir(srcPath, dstPath, rel);
      count += sub.count;
      bytes += sub.bytes;
    } else if (stat.isFile()) {
      if (stat.size > MAX_ASSET_BYTES) {
        console.log(`  [skip >8MB] ${rel} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`);
        continue;
      }
      fs.copyFileSync(srcPath, dstPath);
      count++;
      bytes += stat.size;
    }
  }
  return { count, bytes };
}

function listFilesRecursive(dir: string, base = ''): Array<{ rel: string; size: number }> {
  const out: Array<{ rel: string; size: number }> = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      out.push({ rel, size: fs.statSync(full).size });
    }
  }
  return out;
}

function detectPeblVersion(cacheDir: string): string {
  const makefile = path.join(cacheDir, 'Makefile');
  if (fs.existsSync(makefile)) {
    const text = fs.readFileSync(makefile, 'utf8');
    const m = text.match(/^PEBL_VERSION\s*[:?]?=\s*([^\s#]+)/m);
    if (m) return m[1].replace(/['"]/g, '');
  }
  return '2.4';
}

function parseValueType(raw: string): {
  defaultValue: string | number | boolean;
  type: ParameterSchemaItem['type'];
} {
  const trimmed = raw.trim();
  if (/^-?\d+$/.test(trimmed)) {
    return { defaultValue: parseInt(trimmed, 10), type: 'number' };
  }
  if (/^-?\d*\.\d+$/.test(trimmed)) {
    return { defaultValue: parseFloat(trimmed), type: 'number' };
  }
  if (trimmed.toLowerCase() === 'true' || trimmed.toLowerCase() === 'false') {
    return { defaultValue: trimmed.toLowerCase() === 'true', type: 'boolean' };
  }
  return { defaultValue: trimmed, type: 'string' };
}

function parseSchemaFile(filePath: string): ParameterSchemaItem[] {
  const text = fs.readFileSync(filePath, 'utf8');
  if (filePath.endsWith('.json')) {
    try {
      const json = JSON.parse(text) as {
        parameters?: Array<{
          name: string;
          type?: string;
          default?: unknown;
          description?: string;
          options?: Array<string | number>;
        }>;
      };
      if (Array.isArray(json.parameters)) {
        return json.parameters.map((p) => {
          const def = p.default;
          const inferredType: ParameterSchemaItem['type'] = p.options?.length
            ? 'select'
            : p.type === 'boolean'
              ? 'boolean'
              : p.type === 'integer' || p.type === 'float' || p.type === 'number' || typeof def === 'number'
                ? 'number'
                : 'string';
          return {
            name: p.name,
            defaultValue:
              typeof def === 'number' || typeof def === 'boolean' || typeof def === 'string'
                ? def
                : String(def ?? ''),
            type: inferredType,
            description: p.description ?? '',
            options: p.options,
          };
        });
      }
    } catch {
      return [];
    }
    return [];
  }
  const items: ParameterSchemaItem[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('|');
    if (parts.length < 2) continue;
    const name = parts[0].trim();
    const rawDef = parts[1].trim();
    const description = parts.slice(2).join('|').trim();
    if (!name) continue;
    const { defaultValue, type } = parseValueType(rawDef);
    items.push({ name, defaultValue, type, description });
  }
  return items;
}

function parseInlineParpairs(pblSource: string): ParameterSchemaItem[] {
  const m = pblSource.match(/parpairs\s*<-\s*\[([\s\S]*?)\]\s*(?:\r?\n|$)/i);
  if (!m) return [];
  const block = m[1];
  const items: ParameterSchemaItem[] = [];
  const re = /\[\s*"([^"]+)"\s*,\s*("[^"]*"|-?\d+(?:\.\d+)?)\s*\](?:\s*#+\s*(.*))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(block)) !== null) {
    const name = match[1];
    const rawVal = match[2];
    const desc = (match[3] ?? '').trim();
    if (rawVal.startsWith('"') && rawVal.endsWith('"')) {
      items.push({ name, defaultValue: rawVal.slice(1, -1), type: 'string', description: desc });
    } else {
      const parsed = parseValueType(rawVal);
      items.push({ name, defaultValue: parsed.defaultValue, type: parsed.type, description: desc });
    }
  }
  return items;
}

function classifyDomain(id: string, name: string, description: string): TaskDomain {
  const hay = `${id} ${name} ${description}`.toLowerCase();
  for (const entry of DOMAIN_KEYWORDS) {
    for (const pat of entry.patterns) {
      if (pat.length <= 3) {
        if (new RegExp(`\\b${pat}\\b`, 'i').test(hay)) return entry.domain;
      } else if (hay.includes(pat)) {
        return entry.domain;
      }
    }
  }
  return 'General';
}

function humanizeTaskName(id: string, pblSource: string): string {
  const m = pblSource.match(/gScriptName\s*<-\s*"([^"]+)"/i);
  if (m && m[1].trim().length > 2) {
    return m[1].replace(/^PEBL\s+/i, '').trim();
  }
  return id
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function extractCitation(aboutText: string): string | undefined {
  const lines = aboutText.split(/\r?\n/);
  const idx = lines.findIndex((l) => /citation|reference|see also/i.test(l) && l.length < 40);
  if (idx >= 0) {
    const slice = lines.slice(idx + 1, idx + 6).join(' ').trim();
    if (slice) return slice.slice(0, 320);
  }
  return undefined;
}

function buildBatteryCatalog(
  batteryDst: string,
  coreSet: Set<string>,
  commitSha: string,
  peblVersion: string,
): BatteryCatalog {
  const tasks: BatteryTaskMeta[] = [];
  const domains: Record<string, number> = {};

  if (fs.existsSync(batteryDst)) {
    const dirs = fs
      .readdirSync(batteryDst, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const dir of dirs) {
      const taskDir = path.join(batteryDst, dir.name);
      const all = listFilesRecursive(taskDir);
      const topPbls = all
        .filter((f) => !f.rel.includes('/') && f.rel.toLowerCase().endsWith('.pbl'))
        .map((f) => f.rel);
      if (topPbls.length === 0) continue;

      // Pick entry script: prefer matching directory name, else first containing define Start(
      let entryScript =
        topPbls.find((f) => f.toLowerCase() === `${dir.name.toLowerCase()}.pbl`) ??
        topPbls.find((f) => {
          const content = fs.readFileSync(path.join(taskDir, f), 'utf8');
          return /\bdefine\s+start\s*\(/i.test(content);
        }) ??
        topPbls[0];

      const pblSource = fs.readFileSync(path.join(taskDir, entryScript), 'utf8');

      // Find about file
      let aboutText: string | undefined;
      const aboutCandidates = [
        `${entryScript}.about.txt`,
        `${dir.name}.pbl.about.txt`,
        '..about.txt',
        'README.md',
        'README.txt',
      ];
      for (const cand of aboutCandidates) {
        const p = path.join(taskDir, cand);
        if (fs.existsSync(p)) {
          aboutText = fs.readFileSync(p, 'utf8').trim();
          break;
        }
      }
      if (!aboutText) {
        const anyAbout = all.find((f) => !f.rel.includes('/') && f.rel.endsWith('.about.txt'));
        if (anyAbout) aboutText = fs.readFileSync(path.join(taskDir, anyAbout.rel), 'utf8').trim();
      }

      const name = humanizeTaskName(dir.name, pblSource);
      const description = aboutText
        ? aboutText
            .split(/\r?\n\r?\n/)
            .map((p) => p.replace(/\s+/g, ' ').trim())
            .find((p) => p.length > 20)
            ?.slice(0, 260) ?? `${name} task from the PEBL Test Battery.`
        : `${name} task from the PEBL Test Battery.`;

      // Parse parameter schema (prefer .schema.json, then .schema, then inline parpairs)
      let params: ParameterSchemaItem[] = [];
      const schemaFiles = all.filter(
        (f) => f.rel.startsWith('params/') && (f.rel.endsWith('.schema.json') || f.rel.endsWith('.schema')),
      );
      const jsonSchema = schemaFiles.find((f) => f.rel.endsWith('.schema.json'));
      const legacySchema = schemaFiles.find((f) => f.rel.endsWith('.schema'));
      if (jsonSchema) {
        params = parseSchemaFile(path.join(taskDir, jsonSchema.rel));
      } else if (legacySchema) {
        params = parseSchemaFile(path.join(taskDir, legacySchema.rel));
      }
      if (params.length === 0) {
        params = parseInlineParpairs(pblSource);
      }

      // Detect translations & validate JSON health (using parseLenientJson matching runtime ParseJSON)
      const langSet = new Set<string>();
      const readinessNotes: string[] = [];
      let hasBlockingJsonError = false;
      for (const f of all) {
        if (f.rel.startsWith('translations/') && f.rel.endsWith('.json')) {
          const lm = f.rel.match(/-([a-z]{2}(?:_[A-Z]{2})?)\.json$/i);
          if (lm) langSet.add(lm[1].toLowerCase());
          const rawJson = fs.readFileSync(path.join(taskDir, f.rel), 'utf8');
          try {
            JSON.parse(rawJson.replace(/^\uFEFF/, ''));
          } catch {
            try {
              parseLenientJson(rawJson);
              // Valid under PEBL lenient parser (BOM / raw control chars / trailing commas) — runtime loads cleanly.
            } catch {
              readinessNotes.push(`Invalid JSON in ${f.rel}`);
              const langCode = lm ? lm[1].toLowerCase() : null;
              if (!langCode || langCode === 'en') {
                hasBlockingJsonError = true;
              }
            }
          }
        }
      }
      if (langSet.size === 0) langSet.add('en');

      const knownIssue = KNOWN_UPSTREAM_ISSUES[dir.name];
      if (knownIssue) {
        readinessNotes.push(knownIssue.note);
      }

      const readiness: BatteryTaskMeta['readiness'] =
        hasBlockingJsonError || knownIssue?.blocking
          ? 'upstream-issue'
          : VERIFIED_CORE_TASKS.has(dir.name)
            ? 'verified'
            : 'parsed';

      // Thumbnail
      const thumbFile =
        all.find((f) => !f.rel.includes('/') && f.rel === `${entryScript}.png`) ??
        all.find((f) => !f.rel.includes('/') && f.rel.toLowerCase().endsWith('.png'));

      const domain = classifyDomain(dir.name, name, description);
      domains[domain] = (domains[domain] ?? 0) + 1;

      const sizeBytes = all.reduce((sum, f) => sum + f.size, 0);
      const isCore = coreSet.has(dir.name);

      tasks.push({
        id: dir.name,
        name,
        entryScript,
        entryPath: `/pebl/battery/${dir.name}/${entryScript}`,
        domain,
        isCore,
        readiness,
        ...(readinessNotes.length > 0 ? { readinessNotes } : {}),
        description,
        citation: aboutText ? extractCitation(aboutText) : undefined,
        aboutText: aboutText?.slice(0, 4000),
        languages: Array.from(langSet).sort(),
        params,
        thumbnail: thumbFile ? `/pebl/battery/${dir.name}/${thumbFile.rel}` : undefined,
        files: all.map((f) => f.rel).sort(),
        sizeBytes,
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    upstreamCommit: commitSha,
    peblVersion,
    totalTasks: tasks.length,
    coreTasks: tasks.filter((t) => t.isCore).length,
    domains,
    tasks,
  };
}

function generateRgbColorsTs(headerPath: string, outPath: string): number {
  const src = fs.readFileSync(headerPath, 'utf8');
  const entries = new Map<string, [number, number, number]>();
  // Match {"name", {r, g, b}} or { "name", r, g, b }
  const re = /"([^"]+)"\s*,\s*\{?\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const name = m[1].toLowerCase().replace(/\s+/g, '');
    const r = Math.min(255, Math.max(0, parseInt(m[2], 10)));
    const g = Math.min(255, Math.max(0, parseInt(m[3], 10)));
    const b = Math.min(255, Math.max(0, parseInt(m[4], 10)));
    entries.set(name, [r, g, b]);
  }
  const lines = [
    '// Auto-generated by `pnpm sync:upstream` from upstream src/objects/RGBColorNames.h.',
    '// Do not edit manually.',
    '',
    'export const RGB_COLOR_NAMES: Record<string, readonly [number, number, number]> = {',
  ];
  for (const [k, [r, g, b]] of Array.from(entries.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`  ${JSON.stringify(k)}: [${r}, ${g}, ${b}],`);
  }
  lines.push('};', '');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  return entries.size;
}

export function parseUpstreamFunctionsHeader(headerPath: string): UpstreamBuiltinEntry[] {
  const src = fs.readFileSync(headerPath, 'utf8');
  const results: UpstreamBuiltinEntry[] = [];
  let currentNs = 'Global';
  let inIfDefPorts = false;

  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    const nsMatch = line.match(/^namespace\s+(PEBL\w+)/);
    if (nsMatch) {
      currentNs = nsMatch[1];
      continue;
    }
    if (line.startsWith('#ifdef PEBL_USEPORTS')) {
      inIfDefPorts = true;
      continue;
    }
    if (line.startsWith('#endif') && inIfDefPorts) {
      inIfDefPorts = false;
      continue;
    }
    if (line.startsWith('//')) continue;
    const entryMatch = line.match(
      /\{\s*\(\s*char\s*\*\s*\)\s*"([A-Z0-9_]+)"\s*,\s*(\w+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}/,
    );
    if (entryMatch) {
      results.push({
        namespace: inIfDefPorts ? `${currentNs} (Ports)` : currentNs,
        name: entryMatch[1].toUpperCase(),
        cppFn: entryMatch[2],
        minArgs: parseInt(entryMatch[3], 10),
        maxArgs: parseInt(entryMatch[4], 10),
      });
    }
  }
  // Deduplicate by name (Functions.h registers CLEAREVENTLOOP twice upstream)
  const seen = new Set<string>();
  return results.filter((e) => {
    if (seen.has(e.name)) return false;
    seen.add(e.name);
    return true;
  });
}

export async function runSyncUpstream(cliArgs = process.argv.slice(2)): Promise<UpstreamLock> {
  const root = findRepoRoot();
  const cacheDir = path.join(root, '.upstream-cache', 'pebl');
  const publicDir = path.join(root, 'apps', 'web', 'public');
  const publicPebl = path.join(publicDir, 'pebl');
  const stagingPebl = path.join(publicDir, '.pebl-staging');
  const backupPebl = path.join(publicDir, '.pebl-backup');

  const locked = cliArgs.includes('--locked');
  const offline = cliArgs.includes('--offline');
  const { commitSha, commitDate } = ensureUpstreamRepo(cacheDir, { locked, offline });
  const peblVersion = detectPeblVersion(cacheDir);

  // Build atomically into staging dir before replacing published tree
  rmSafe(stagingPebl);
  fs.mkdirSync(stagingPebl, { recursive: true });

  // Sync pebl-lib/
  const peblLibDst = path.join(stagingPebl, 'pebl-lib');
  const peblLibSrc = path.join(cacheDir, 'pebl-lib');
  fs.mkdirSync(peblLibDst, { recursive: true });
  const allLibFiles: string[] = [];
  for (const entry of fs.readdirSync(peblLibSrc, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.pbl')) {
      fs.copyFileSync(path.join(peblLibSrc, entry.name), path.join(peblLibDst, entry.name));
      allLibFiles.push(entry.name);
    }
  }
  allLibFiles.sort();

  // Sync media/{fonts,settings,sounds,images,text}
  const mediaDst = path.join(stagingPebl, 'media');
  let mediaFiles = 0;
  for (const sub of ['fonts', 'settings', 'sounds', 'images', 'text']) {
    const res = copyFilteredDir(path.join(cacheDir, 'media', sub), path.join(mediaDst, sub), sub);
    mediaFiles += res.count;
  }

  const settingsFiles = listFilesRecursive(path.join(mediaDst, 'settings'))
    .map((f) => `media/settings/${f.rel.replace(/\\/g, '/')}`)
    .sort();

  // Shared media manifest (sounds, images, text) so LoadSound("correct.ogg") etc. resolve!
  const sharedMediaFiles: PeblLibManifest['sharedMediaFiles'] = [];
  for (const sub of ['sounds', 'images', 'text']) {
    for (const f of listFilesRecursive(path.join(mediaDst, sub))) {
      const rel = `media/${sub}/${f.rel.replace(/\\/g, '/')}`;
      sharedMediaFiles.push({
        path: rel,
        basename: path.posix.basename(rel),
        url: `/pebl/${rel}`,
      });
    }
  }
  sharedMediaFiles.sort((a, b) => a.path.localeCompare(b.path));

  const libManifest: PeblLibManifest = {
    generatedAt: new Date().toISOString(),
    upstreamCommit: commitSha,
    autoload: AUTOLOAD_LIBS.filter((f) => allLibFiles.includes(f)),
    allFiles: allLibFiles,
    settingsFiles,
    sharedMediaFiles,
  };
  fs.writeFileSync(
    path.join(stagingPebl, 'pebl-lib-manifest.json'),
    JSON.stringify(libManifest, null, 2),
    'utf8',
  );

  // Sync battery/
  const batteryDst = path.join(stagingPebl, 'battery');
  copyFilteredDir(path.join(cacheDir, 'battery'), batteryDst);

  // Read core-battery-manifest.json
  const coreManifestPath = path.join(cacheDir, 'core-battery-manifest.json');
  const coreSet = new Set<string>();
  if (fs.existsSync(coreManifestPath)) {
    const parsed = JSON.parse(fs.readFileSync(coreManifestPath, 'utf8')) as { tests?: string[] };
    for (const t of parsed.tests ?? []) coreSet.add(t);
  }

  // Build battery catalog
  const catalog = buildBatteryCatalog(batteryDst, coreSet, commitSha, peblVersion);
  fs.writeFileSync(
    path.join(stagingPebl, 'battery-catalog.json'),
    JSON.stringify(catalog, null, 2),
    'utf8',
  );

  // Generate RGBColorNames TS table
  const rgbCount = generateRgbColorsTs(
    path.join(cacheDir, 'src', 'objects', 'RGBColorNames.h'),
    path.join(root, 'packages', 'engine', 'src', 'objects', 'rgbColors.generated.ts'),
  );

  // Count upstream builtins
  const upstreamBuiltins = parseUpstreamFunctionsHeader(
    path.join(cacheDir, 'src', 'libs', 'Functions.h'),
  );

  const lock: UpstreamLock = {
    repo: 'https://github.com/stmueller/pebl',
    branch: 'main',
    commitSha,
    commitDate,
    peblVersion,
    syncedAt: new Date().toISOString(),
    counts: {
      batteryTasks: catalog.totalTasks,
      coreTasks: catalog.coreTasks,
      peblLibFiles: allLibFiles.length,
      mediaFiles,
      rgbColors: rgbCount,
      upstreamBuiltins: upstreamBuiltins.length,
    },
  };
  fs.writeFileSync(path.join(stagingPebl, 'upstream.lock.json'), JSON.stringify(lock, null, 2), 'utf8');

  // Preserve previous parity-report.json if present (recomputed by pnpm check:parity)
  const prevParity = path.join(publicPebl, 'parity-report.json');
  if (fs.existsSync(prevParity)) {
    fs.copyFileSync(prevParity, path.join(stagingPebl, 'parity-report.json'));
  }

  // Copy GPL-2.0 LICENSE
  const copyingPath = path.join(cacheDir, 'COPYING');
  if (fs.existsSync(copyingPath)) {
    fs.copyFileSync(copyingPath, path.join(root, 'LICENSE'));
  }

  // Atomic swap staging -> public/pebl
  rmSafe(backupPebl);
  if (fs.existsSync(publicPebl)) {
    fs.renameSync(publicPebl, backupPebl);
  }
  try {
    fs.renameSync(stagingPebl, publicPebl);
    rmSafe(backupPebl);
  } catch (err) {
    if (fs.existsSync(backupPebl) && !fs.existsSync(publicPebl)) {
      fs.renameSync(backupPebl, publicPebl);
    }
    throw err;
  }

  fs.writeFileSync(path.join(root, 'upstream.lock.json'), JSON.stringify(lock, null, 2), 'utf8');

  const flagged = catalog.tasks.filter((t) => t.readiness === 'upstream-issue').length;
  console.log('\n[sync:upstream] Complete!');
  console.log(`  Commit:      ${commitSha.slice(0, 12)} (${commitDate})`);
  console.log(`  Version:     ${peblVersion}`);
  console.log(`  Battery:     ${catalog.totalTasks} tasks (${catalog.coreTasks} core, ${flagged} upstream-issue)`);
  console.log(`  pebl-lib:    ${allLibFiles.length} scripts (${libManifest.autoload.length} autoloaded, Debug.pbl opt-in)`);
  console.log(`  Media files: ${mediaFiles} (${sharedMediaFiles.length} indexed shared media)`);
  console.log(`  RGB colors:  ${rgbCount}`);
  console.log(`  Built-ins:   ${upstreamBuiltins.length} registered in Functions.h`);
  return lock;
}
