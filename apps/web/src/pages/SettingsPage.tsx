import { useEffect, useMemo, useState } from 'react';
import { CheckCircle, Gauge, GitBranch, WarningCircle } from '../components/Icons';
import { checkWasmAvailable, type WasmBridgeStatus } from '@pebl-web/wasm-bridge';
import { useStoreShallow } from '../store/createStore';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';

interface TimingBench {
  hz: number;
  meanMs: number;
  sdMs: number;
  drops: number;
  samples: number;
}

export function SettingsPage() {
  const { engineMode, videoWidth, videoHeight, theme } = useStoreShallow(useAppStore, (s) => ({
    engineMode: s.engineMode,
    videoWidth: s.videoWidth,
    videoHeight: s.videoHeight,
    theme: s.theme,
  }));
  const setEngineMode = useAppStore((s) => s.setEngineMode);
  const setResolution = useAppStore((s) => s.setResolution);
  const setTheme = useAppStore((s) => s.setTheme);
  const { parity, lock } = useStoreShallow(useCatalogStore, (s) => ({
    parity: s.parity,
    lock: s.lock,
  }));
  const loadParity = useCatalogStore((s) => s.loadParity);
  const loadLock = useCatalogStore((s) => s.loadLock);

  const [wasmStatus, setWasmStatus] = useState<WasmBridgeStatus | null>(null);
  const [parityFilter, setParityFilter] = useState<
    'all' | 'implemented' | 'stubbed' | 'unsupported' | 'missing'
  >('all');
  const [parityQuery, setParityQuery] = useState('');
  const [benching, setBenching] = useState(false);
  const [bench, setBench] = useState<TimingBench | null>(null);

  useEffect(() => {
    void loadParity();
    void loadLock();
    checkWasmAvailable().then(setWasmStatus).catch(() => {});
  }, [loadParity, loadLock]);

  const filteredParity = useMemo(() => {
    if (!parity) return [];
    const q = parityQuery.trim().toLowerCase();
    return parity.entries.filter((e) => {
      if (parityFilter !== 'all' && e.status !== parityFilter) return false;
      if (q && !`${e.name} ${e.namespace} ${e.cppFn} ${e.note ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [parity, parityFilter, parityQuery]);

  const runBenchmark = () => {
    setBenching(true);
    setBench(null);
    const intervals: number[] = [];
    let last = 0;
    const endAt = performance.now() + 2000;

    const tick = (now: number) => {
      if (last > 0) intervals.push(now - last);
      last = now;
      if (now < endAt) {
        requestAnimationFrame(tick);
      } else {
        const mean = intervals.reduce((a, b) => a + b, 0) / Math.max(1, intervals.length);
        const variance =
          intervals.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / Math.max(1, intervals.length - 1);
        const drops = intervals.filter((dt) => dt > mean * 1.45).length;
        setBench({
          hz: Math.round(1000 / Math.max(1, mean)),
          meanMs: Math.round(mean * 100) / 100,
          sdMs: Math.round(Math.sqrt(variance) * 100) / 100,
          drops,
          samples: intervals.length,
        });
        setBenching(false);
      }
    };
    requestAnimationFrame(tick);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <div className="border-b border-[var(--border)] pb-5">
        <h1 className="text-2xl font-semibold tracking-tight">Settings & Upstream Sync</h1>
        <p className="mt-1 text-sm text-[var(--ink-muted)]">
          Runtime engine selection, display timing profiler, and live parity against{' '}
          <span className="font-mono">stmueller/pebl</span>.
        </p>
      </div>

      {/* Upstream Sync Status */}
      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <GitBranch size={18} className="text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">Upstream Sync Lock</h2>
          </div>
          {lock && (
            <span className="rounded-full bg-[var(--ok-soft)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--ok)]">
              PEBL {lock.peblVersion} · {lock.commitSha.slice(0, 10)}
            </span>
          )}
        </div>

        {lock ? (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { k: 'Battery Tasks', v: `${lock.counts.batteryTasks} (${lock.counts.coreTasks} core)` },
              { k: 'pebl-lib Scripts', v: String(lock.counts.peblLibFiles) },
              { k: 'RGB Color Names', v: String(lock.counts.rgbColors) },
              { k: 'Media Files', v: String(lock.counts.mediaFiles) },
            ].map((item) => (
              <div key={item.k} className="rounded border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
                <div className="text-[11px] text-[var(--ink-muted)]">{item.k}</div>
                <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums">{item.v}</div>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-3 text-xs text-[var(--ink-muted)]">upstream.lock.json not loaded.</p>
        )}

        <div className="mt-4 rounded border border-[var(--border)] bg-[var(--surface-subtle)] p-3 font-mono text-xs text-[var(--ink-muted)]">
          To pull the latest upstream PEBL changes:<br />
          <span className="text-[var(--ink)]">pnpm sync:upstream && pnpm check:parity && pnpm test</span>
        </div>
      </section>

      {/* Runtime Engine + Display */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="text-sm font-semibold">Runtime Engine</h2>
          <div className="mt-3 space-y-2.5">
            <label className="flex cursor-pointer items-start gap-2.5 rounded border border-[var(--border)] p-3">
              <input
                type="radio"
                name="engine"
                checked={engineMode === 'ts'}
                onChange={() => setEngineMode('ts')}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <div>
                <div className="text-xs font-semibold">Pure TypeScript Engine (Recommended)</div>
                <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                  Zero-WASM-size native Canvas 2D + Web Audio + async VM. Full debugger & instant startup.
                </p>
              </div>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded border border-[var(--border)] p-3">
              <input
                type="radio"
                name="engine"
                checked={engineMode === 'wasm'}
                onChange={() => setEngineMode('wasm')}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <div>
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <span>Emscripten C++ WASM Bridge</span>
                  {wasmStatus?.available ? (
                    <CheckCircle size={13} className="text-[var(--ok)]" weight="fill" />
                  ) : (
                    <WarningCircle size={13} className="text-[var(--warn)]" weight="fill" />
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                  {wasmStatus?.available
                    ? 'Installed at /wasm/pebl2.js.'
                    : wasmStatus?.reason ?? 'Optional: run `pnpm build:wasm` to compile upstream C++ core.'}
                </p>
              </div>
            </label>
          </div>
        </section>

        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="text-sm font-semibold">Display & Appearance</h2>
          <div className="mt-3 space-y-3">
            <div>
              <label className="block text-xs text-[var(--ink-muted)]">Logical Experiment Resolution</label>
              <select
                value={`${videoWidth}x${videoHeight}`}
                onChange={(e) => {
                  const [w, h] = e.target.value.split('x').map(Number);
                  setResolution(w, h);
                }}
                className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 font-mono text-xs"
              >
                <option value="1920x1080">1920 × 1080 (Full HD 16:9 — Recommended)</option>
                <option value="1600x1000">1600 × 1000 (16:10 Widescreen)</option>
                <option value="1440x900">1440 × 900 (WXGA+)</option>
                <option value="1280x800">1280 × 800 (16:10 Compact)</option>
                <option value="1024x768">1024 × 768 (Classic 4:3)</option>
                <option value="800x600">800 × 600 (Legacy 4:3)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-[var(--ink-muted)]">Workbench Theme</label>
              <div className="mt-1 flex gap-2">
                {(['light', 'dark'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTheme(t)}
                    className={`btn-press flex-1 rounded border px-3 py-1.5 text-xs font-medium capitalize ${
                      theme === t
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border)] text-[var(--ink-muted)]'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-[var(--border)] pt-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  <Gauge size={14} className="text-[var(--accent)]" />
                  Frame Timing Benchmark
                </div>
                <button
                  type="button"
                  disabled={benching}
                  onClick={runBenchmark}
                  className="btn-press rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium hover:border-[var(--border-strong)] disabled:opacity-50"
                >
                  {benching ? 'Sampling (2s)...' : 'Run 2s Test'}
                </button>
              </div>
              {bench && (
                <div className="mt-2 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                  Measured <strong className="text-[var(--ink)]">{bench.hz} Hz</strong> · mean{' '}
                  {bench.meanMs} ms · jitter SD {bench.sdMs} ms · {bench.drops} dropped ({bench.samples} frames)
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Built-in Function Parity Scorecard */}
      {parity && (() => {
        const total = Math.max(1, parity.summary.total);
        const unsupportedCount = parity.summary.unsupported ?? 0;
        const webTotal = parity.summary.webCapableTotal ?? Math.max(1, total - unsupportedCount);
        const webPct =
          parity.summary.webParityPercent ??
          Math.round((parity.summary.implemented / Math.max(1, webTotal)) * 1000) / 10;
        const implPct = (parity.summary.implemented / total) * 100;
        const stubPct = (parity.summary.stubbed / total) * 100;
        const unsupPct = (unsupportedCount / total) * 100;
        const missPct = (parity.summary.missing / total) * 100;
        return (
          <section className="surface-panel rounded-lg p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">Built-in Function Parity Scorecard</h2>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                  <strong className={webPct === 100 ? 'text-[var(--ok)]' : 'text-[var(--ink)]'}>
                    {webPct}% Web-Capable Parity ({parity.summary.implemented}/{webTotal})
                  </strong>{' '}
                  · {parity.summary.implementedPercent ?? parity.summary.coveragePercent}% of{' '}
                  {parity.summary.total} upstream Functions.h · {parity.summary.stubbed} web gaps ·{' '}
                  {unsupportedCount} sandbox unsupported · {parity.summary.missing} missing
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={parityQuery}
                  onChange={(e) => setParityQuery(e.target.value)}
                  placeholder="Search function or reason..."
                  className="w-48 rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs outline-none focus:border-[var(--accent)]"
                />
                <select
                  value={parityFilter}
                  onChange={(e) => setParityFilter(e.target.value as typeof parityFilter)}
                  className="rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1 text-xs"
                >
                  <option value="all">All</option>
                  <option value="implemented">Implemented</option>
                  <option value="stubbed">Stubbed (Web Gaps)</option>
                  <option value="unsupported">Unsupported (Sandbox)</option>
                  <option value="missing">Missing</option>
                </select>
              </div>
            </div>

            {/* Proportional Parity Bar */}
            <div className="mt-4">
              <div
                className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]"
                aria-label={`Implemented ${implPct.toFixed(1)}%, Stubbed ${stubPct.toFixed(1)}%, Unsupported ${unsupPct.toFixed(1)}%, Missing ${missPct.toFixed(1)}%`}
              >
                <div className="h-full bg-[var(--ok)]" style={{ width: `${implPct}%` }} />
                {stubPct > 0 && (
                  <div className="h-full bg-[var(--warn)]" style={{ width: `${stubPct}%` }} />
                )}
                {unsupPct > 0 && (
                  <div className="h-full bg-[var(--border-strong)]" style={{ width: `${unsupPct}%` }} />
                )}
                {missPct > 0 && (
                  <div className="h-full bg-[var(--err)]" style={{ width: `${missPct}%` }} />
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-4 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="status-dot bg-[var(--ok)]" />
                  Implemented {parity.summary.implemented} ({implPct.toFixed(1)}%)
                </span>
                {parity.summary.stubbed > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="status-dot bg-[var(--warn)]" />
                    Web Gaps {parity.summary.stubbed} ({stubPct.toFixed(1)}%)
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <span className="status-dot bg-[var(--border-strong)]" />
                  Sandbox Boundary {unsupportedCount} ({unsupPct.toFixed(1)}%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="status-dot bg-[var(--err)]" />
                  Missing {parity.summary.missing}
                </span>
              </div>
            </div>

            {/* Namespace Breakdown Grid */}
            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
              {Object.entries(parity.byNamespace).map(([ns, counts]) => {
                const nsUnsup = counts.unsupported ?? 0;
                const nsWebTotal = Math.max(1, counts.total - nsUnsup);
                const nsPct = Math.round((counts.implemented / nsWebTotal) * 100);
                return (
                  <div
                    key={ns}
                    className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)]/70 p-2.5"
                  >
                    <div className="truncate text-[10.5px] font-medium text-[var(--ink-muted)]" title={ns}>
                      {ns.replace(/^PEBL/, '')}
                    </div>
                    <div className="mt-1 flex items-baseline justify-between font-mono text-xs tabular-nums">
                      <span className="font-semibold text-[var(--ink)]">
                        {counts.implemented}/{nsWebTotal}
                      </span>
                      <span className={nsPct === 100 ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}>
                        {nsPct}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[var(--border)]">
                      <div
                        className={`h-full ${nsPct === 100 ? 'bg-[var(--ok)]' : 'bg-[var(--warn)]'}`}
                        style={{ width: `${nsPct}%` }}
                      />
                    </div>
                    {nsUnsup > 0 && (
                      <div className="mt-1 font-mono text-[9.5px] tabular-nums text-[var(--ink-subtle)]">
                        +{nsUnsup} sandbox
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="mt-4 max-h-80 overflow-auto rounded border border-[var(--border)]">
              <table className="w-full text-left font-mono text-xs">
                <thead className="sticky top-0 bg-[var(--surface-subtle)] text-[10px] uppercase text-[var(--ink-muted)]">
                  <tr>
                    <th className="border-b border-[var(--border)] px-3 py-2">Function</th>
                    <th className="border-b border-[var(--border)] px-3 py-2">Namespace</th>
                    <th className="border-b border-[var(--border)] px-3 py-2">Arity</th>
                    <th className="border-b border-[var(--border)] px-3 py-2">Status</th>
                    <th className="border-b border-[var(--border)] px-3 py-2">Boundary / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filteredParity.map((entry) => (
                    <tr key={entry.name}>
                      <td className="px-3 py-1.5 font-medium">{entry.name}</td>
                      <td className="px-3 py-1.5 text-[var(--ink-muted)]">{entry.namespace}</td>
                      <td className="px-3 py-1.5 tabular-nums text-[var(--ink-muted)]">
                        {entry.minArgs}–{entry.maxArgs}
                      </td>
                      <td className="px-3 py-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[10px] uppercase ${
                            entry.status === 'implemented'
                              ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                              : entry.status === 'unsupported'
                                ? 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]'
                                : entry.status === 'stubbed'
                                  ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                                  : 'bg-[var(--err-soft)] text-[var(--err)]'
                          }`}
                        >
                          <span
                            className={`status-dot ${
                              entry.status === 'implemented'
                                ? 'bg-[var(--ok)]'
                                : entry.status === 'unsupported'
                                  ? 'bg-[var(--border-strong)]'
                                  : entry.status === 'stubbed'
                                    ? 'bg-[var(--warn)]'
                                    : 'bg-[var(--err)]'
                            }`}
                          />
                          {entry.status}
                        </span>
                      </td>
                      <td className="max-w-xs truncate px-3 py-1.5 font-sans text-[11px] text-[var(--ink-muted)]" title={entry.note}>
                        {entry.note ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })()}
    </div>
  );
}
