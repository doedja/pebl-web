import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseUpstreamFunctionsHeader } from './sync-upstream.js';
import type { ParityEntry, ParityReport, UpstreamLock } from './types.js';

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

export async function runCheckParity(): Promise<ParityReport> {
  const root = findRepoRoot();
  const headerPath = path.join(root, '.upstream-cache', 'pebl', 'src', 'libs', 'Functions.h');
  if (!fs.existsSync(headerPath)) {
    throw new Error('Upstream Functions.h not found. Run `pnpm sync:upstream` first.');
  }

  const lockPath = path.join(root, 'upstream.lock.json');
  const upstreamCommit = fs.existsSync(lockPath)
    ? (JSON.parse(fs.readFileSync(lockPath, 'utf8')) as UpstreamLock).commitSha
    : 'unknown';

  const cacheDir = path.join(root, '.upstream-cache', 'pebl');
  if (upstreamCommit !== 'unknown' && fs.existsSync(path.join(cacheDir, '.git'))) {
    const cacheHead = execFileSync('git', ['-C', cacheDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    if (cacheHead !== upstreamCommit) {
      throw new Error(
        `Upstream cache HEAD (${cacheHead.slice(0, 12)}) does not match upstream.lock.json (${upstreamCommit.slice(0, 12)}). Run \`pnpm sync:upstream\` or \`pnpm sync:upstream --locked\`.`,
      );
    }
  }

  const upstreamEntries = parseUpstreamFunctionsHeader(headerPath);
  if (upstreamEntries.length === 0) {
    throw new Error('Upstream Functions.h parsed 0 entries — refusing to emit misleading parity report.');
  }
  const { BUILTIN_REGISTRY } = await import('@pebl-web/engine');

  const registeredMap = new Map<
    string,
    { status: 'implemented' | 'stubbed' | 'unsupported'; category: string; doc: string }
  >();
  for (const meta of BUILTIN_REGISTRY) {
    registeredMap.set(meta.name.toUpperCase(), {
      status: meta.status,
      category: meta.category,
      doc: meta.doc,
    });
  }

  const entries: ParityEntry[] = [];
  const byNamespace: ParityReport['byNamespace'] = {};
  let implemented = 0;
  let stubbed = 0;
  let unsupported = 0;
  let missing = 0;

  for (const u of upstreamEntries) {
    const found = registeredMap.get(u.name.toUpperCase());
    if (!byNamespace[u.namespace]) {
      byNamespace[u.namespace] = { total: 0, implemented: 0, stubbed: 0, unsupported: 0, missing: 0 };
    }
    byNamespace[u.namespace].total++;
    if (found) {
      if (found.status === 'implemented') {
        implemented++;
        byNamespace[u.namespace].implemented++;
        entries.push({ ...u, status: 'implemented', category: found.category });
      } else if (found.status === 'unsupported') {
        unsupported++;
        byNamespace[u.namespace].unsupported++;
        entries.push({ ...u, status: 'unsupported', category: found.category, note: found.doc });
      } else {
        stubbed++;
        byNamespace[u.namespace].stubbed++;
        entries.push({ ...u, status: 'stubbed', category: found.category, note: found.doc });
      }
    } else {
      missing++;
      byNamespace[u.namespace].missing++;
      entries.push({ ...u, status: 'missing' });
    }
  }

  const upstreamSet = new Set(upstreamEntries.map((u) => u.name.toUpperCase()));
  const extras = BUILTIN_REGISTRY.map((b) => b.name.toUpperCase()).filter((n) => !upstreamSet.has(n)).sort();

  const total = upstreamEntries.length;
  const webCapableTotal = Math.max(0, total - unsupported);
  const webParityPercent = Math.round((implemented / Math.max(1, webCapableTotal)) * 1000) / 10;
  const registeredPercent = Math.round(((implemented + stubbed + unsupported) / total) * 1000) / 10;
  const implementedPercent = Math.round((implemented / total) * 1000) / 10;

  const report: ParityReport = {
    generatedAt: new Date().toISOString(),
    upstreamCommit,
    summary: {
      total,
      implemented,
      stubbed,
      unsupported,
      missing,
      webCapableTotal,
      webParityPercent,
      registeredPercent,
      implementedPercent,
      coveragePercent: implementedPercent,
    },
    byNamespace,
    entries,
    extras,
  };

  const outPath = path.join(root, 'apps', 'web', 'public', 'pebl', 'parity-report.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n[check:parity] PEBL Built-in Function Parity Report');
  console.log(`  Upstream commit:    ${upstreamCommit.slice(0, 12)}`);
  console.log(`  Web-Capable Parity: ${implemented}/${webCapableTotal} (${webParityPercent}%)`);
  console.log(
    `  Total: ${total} | Implemented: ${implemented} (${implementedPercent}%) | Web Gaps (Stubbed): ${stubbed} | Sandbox Unsupported: ${unsupported} | Missing: ${missing} | Registered: ${registeredPercent}%`,
  );
  for (const [ns, s] of Object.entries(byNamespace)) {
    console.log(
      `  - ${ns.padEnd(24)} ${String(s.implemented).padStart(3)} impl / ${String(s.stubbed).padStart(2)} stub / ${String(s.unsupported).padStart(2)} unsup / ${String(s.missing).padStart(2)} miss (of ${s.total})`,
    );
  }
  if (missing > 0) {
    const missNames = entries.filter((e) => e.status === 'missing').map((e) => e.name);
    console.log(`  Missing: ${missNames.join(', ')}`);
  }
  return report;
}
