import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Globe, MagnifyingGlass, Play, Rows, SquaresFour } from '../components/Icons';
import { preloadRunnerPage } from '../lib/routePreload';
import { useStoreShallow } from '../store/createStore';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import type { BatteryTaskMeta } from '../types/catalog';

type ReadinessFilter = 'all' | 'verified' | 'core';
type ViewMode = 'grid' | 'table';

let drawerLoaded = false;
const loadTaskInspectorDrawer = () =>
  import('../components/TaskInspectorDrawer').then((m) => {
    drawerLoaded = true;
    return { default: m.TaskInspectorDrawer };
  });
const LazyTaskInspectorDrawer = lazy(loadTaskInspectorDrawer);

// Shared singleton IntersectionObserver gates below-the-fold thumbnails to prevent
// Chromium's 2500px-3000px Slow-3G native lazy-load connection storm.
const thumbCallbacks = new WeakMap<Element, () => void>();
const revealedThumbIds = new Set<string>();
let sharedThumbObserver: IntersectionObserver | null = null;

function getThumbObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!sharedThumbObserver) {
    sharedThumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = thumbCallbacks.get(entry.target);
            if (cb) {
              thumbCallbacks.delete(entry.target);
              sharedThumbObserver?.unobserve(entry.target);
              cb();
            }
          }
        }
      },
      { rootMargin: '200px 0px' },
    );
  }
  return sharedThumbObserver;
}

const EAGER_THUMB_COUNT = 6;

function TaskStatusChip({ task }: { task: BatteryTaskMeta }) {
  if (task.readiness === 'upstream-issue') {
    return (
      <span
        title={task.readinessNotes?.join('; ')}
        className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--warn-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warn)]"
      >
        <span className="status-dot bg-[var(--warn)]" />
        Issue
      </span>
    );
  }
  if (task.readiness === 'verified') {
    return (
      <span className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--ok-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ok)]">
        <span className="status-dot bg-[var(--ok)]" />
        Verified
      </span>
    );
  }
  if (task.isCore) {
    return (
      <span className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
        <span className="status-dot bg-[var(--accent)]" />
        Core
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
      <span className="status-dot bg-[var(--ink-faint)]" />
      Parsed
    </span>
  );
}

const BatteryTaskCard = memo(function BatteryTaskCard({
  task,
  eagerThumb,
  onInspect,
  onLaunch,
}: {
  task: BatteryTaskMeta;
  eagerThumb: boolean;
  onInspect: (task: BatteryTaskMeta) => void;
  onLaunch: (task: BatteryTaskMeta) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [thumbVisible, setThumbVisible] = useState(
    () => eagerThumb || revealedThumbIds.has(task.id) || typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    if (eagerThumb) {
      setThumbVisible(true);
      return;
    }
    if (thumbVisible || !task.thumbnail) return;
    const el = cardRef.current;
    const obs = getThumbObserver();
    if (!el || !obs) {
      setThumbVisible(true);
      return;
    }
    thumbCallbacks.set(el, () => {
      revealedThumbIds.add(task.id);
      setThumbVisible(true);
    });
    obs.observe(el);
    return () => {
      thumbCallbacks.delete(el);
      obs.unobserve(el);
    };
  }, [eagerThumb, thumbVisible, task.id, task.thumbnail]);

  const showImg = Boolean(task.thumbnail) && (eagerThumb || thumbVisible);

  return (
    <div
      ref={cardRef}
      onPointerEnter={preloadRunnerPage}
      onMouseEnter={preloadRunnerPage}
      className="battery-card card-hover flex flex-col justify-between overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]"
    >
      <button
        type="button"
        onClick={() => onInspect(task)}
        className="flex flex-1 flex-col text-left"
      >
        {task.thumbnail && (
          <div className="h-28 w-full overflow-hidden border-b border-[var(--border)] bg-[#0f1115]">
            {showImg && (
              <img
                src={task.thumbnail}
                alt={`${task.name} preview`}
                decoding="async"
                fetchPriority={eagerThumb ? 'high' : 'low'}
                className="h-full w-full object-contain"
              />
            )}
          </div>
        )}

        <div className="flex w-full flex-1 flex-col p-4 pb-3">
          <div className="flex w-full items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="truncate text-[14.5px] font-semibold tracking-tight text-[var(--ink)]">
                {task.name}
              </h2>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                <span className="truncate">{task.domain}</span>
                <span>·</span>
                <span className="font-mono">{task.id}</span>
              </div>
            </div>
            <div className="shrink-0">
              <TaskStatusChip task={task} />
            </div>
          </div>

          <p className="mt-2.5 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
            {task.description}
          </p>
        </div>
      </button>

      <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-4 py-2.5">
        <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
          <span className="flex items-center gap-1" title="Available languages">
            <Globe size={13} />
            {task.languages.length}
          </span>
          <span>{task.params.length} params</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onInspect(task)}
            className="btn-press rounded-md px-2 py-1 text-xs font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)]"
          >
            Configure
          </button>
          <button
            type="button"
            onPointerEnter={preloadRunnerPage}
      onMouseEnter={preloadRunnerPage}
            onFocus={preloadRunnerPage}
            onClick={() => onLaunch(task)}
            className="btn-press inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
          >
            <Play size={11} weight="fill" />
            Run
          </button>
        </div>
      </div>
    </div>
  );
});

const BatteryTaskRow = memo(function BatteryTaskRow({
  task,
  onInspect,
  onLaunch,
}: {
  task: BatteryTaskMeta;
  onInspect: (task: BatteryTaskMeta) => void;
  onLaunch: (task: BatteryTaskMeta) => void;
}) {
  return (
    <tr
      onClick={() => onInspect(task)}
      onPointerEnter={preloadRunnerPage}
      onMouseEnter={preloadRunnerPage}
      className="battery-row cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]/55"
    >
      <td className="px-4 py-2.5">
        <div className="font-medium text-[var(--ink)]">{task.name}</div>
        <div className="font-mono text-[10.5px] text-[var(--ink-muted)]">{task.id}</div>
      </td>
      <td className="hidden px-3 py-2.5 text-[var(--ink-muted)] md:table-cell">{task.domain}</td>
      <td className="px-3 py-2.5">
        <TaskStatusChip task={task} />
      </td>
      <td className="hidden px-3 py-2.5 text-right font-mono tabular-nums text-[var(--ink-muted)] sm:table-cell">
        {task.params.length}
      </td>
      <td className="hidden px-3 py-2.5 text-right font-mono tabular-nums text-[var(--ink-muted)] sm:table-cell">
        {task.languages.length}
      </td>
      <td className="hidden px-3 py-2.5 text-right font-mono tabular-nums text-[var(--ink-muted)] lg:table-cell">
        {(task.sizeBytes / 1024).toFixed(0)} KB
      </td>
      <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => onInspect(task)}
            className="btn-press rounded-md px-2 py-1 text-[11px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)]"
          >
            Configure
          </button>
          <button
            type="button"
            onPointerEnter={preloadRunnerPage}
      onMouseEnter={preloadRunnerPage}
            onFocus={preloadRunnerPage}
            onClick={() => onLaunch(task)}
            className="btn-press inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
          >
            <Play size={10} weight="fill" />
            Run
          </button>
        </div>
      </td>
    </tr>
  );
});

export function BatteryPage() {
  const { catalog, loading, error } = useStoreShallow(useCatalogStore, (s) => ({
    catalog: s.catalog,
    loading: s.loading,
    error: s.error,
  }));

  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [selectedDomain, setSelectedDomain] = useState<string>('All');
  const [readinessFilter, setReadinessFilter] = useState<ReadinessFilter>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [inspected, setInspected] = useState<BatteryTaskMeta | null>(null);
  const [drawerEverOpened, setDrawerEverOpened] = useState(false);
  const deferredDrawerReady = useDeferredValue(drawerEverOpened);
  const searchRef = useRef<HTMLInputElement>(null);

  // Press `/` outside inputs to focus search quickly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (['input', 'textarea', 'select'].includes(t.tagName.toLowerCase()) ||
          t.isContentEditable ||
          t.closest('.cm-editor'))
      ) {
        return;
      }
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { verifiedCount, issueCount } = useMemo(() => {
    let verified = 0;
    let issues = 0;
    for (const t of catalog?.tasks ?? []) {
      if (t.readiness === 'verified') verified++;
      else if (t.readiness === 'upstream-issue') issues++;
    }
    return { verifiedCount: verified, issueCount: issues };
  }, [catalog]);

  const domains = useMemo(() => {
    if (!catalog) return ['All'];
    return ['All', ...Object.keys(catalog.domains).sort()];
  }, [catalog]);

  const filtered = useMemo(() => {
    if (!catalog) return [];
    const q = deferredQuery.trim().toLowerCase();
    return catalog.tasks.filter((t) => {
      if (readinessFilter === 'verified' && t.readiness !== 'verified') return false;
      if (readinessFilter === 'core' && !t.isCore) return false;
      if (selectedDomain !== 'All' && t.domain !== selectedDomain) return false;
      if (q) {
        const hay = t._searchText ?? `${t.id} ${t.name} ${t.domain} ${t.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, deferredQuery, selectedDomain, readinessFilter]);

  const handleInspect = useCallback((task: BatteryTaskMeta) => {
    setDrawerEverOpened(true);
    setInspected(task);
  }, []);

  const handleCloseDrawer = useCallback(() => {
    setInspected(null);
  }, []);

  const launchTask = useCallback((task: BatteryTaskMeta) => {
    const { subjectNum, language, navigate } = useAppStore.getState();
    navigate({
      page: 'run',
      taskId: task.id,
      subject: subjectNum,
      lang: task.languages.includes(language) ? language : task.languages[0] ?? 'en',
    });
  }, []);

  if (loading && !catalog) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-3 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <div className="h-7 w-52 animate-pulse rounded-md bg-[var(--surface-subtle)]" />
            <div className="h-4 w-80 animate-pulse rounded-md bg-[var(--surface-subtle)]" />
          </div>
          <div className="h-9 w-72 animate-pulse rounded-md bg-[var(--surface-subtle)]" />
        </div>
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 9 }).map((_, i) => (
            <div
              key={i}
              className="h-40 animate-pulse rounded-lg border border-[var(--border)] bg-[var(--surface)]"
            />
          ))}
        </div>
      </div>
    );
  }

  if (error && !catalog) {
    return (
      <div className="mx-auto max-w-xl px-6 py-16 text-center">
        <h2 className="text-lg font-semibold">Failed to load PEBL battery catalog</h2>
        <p className="mt-2 text-sm text-[var(--ink-muted)]">{error}</p>
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            onClick={() => void useCatalogStore.getState().loadAll(true)}
            className="btn-press rounded-md bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
          >
            Retry
          </button>
        </div>
        <p className="mt-4 font-mono text-xs text-[var(--ink-muted)]">
          Run <code>pnpm sync:upstream</code> to populate <code>apps/web/public/pebl/</code>.
        </p>
      </div>
    );
  }

  const mountDrawer = drawerEverOpened && (drawerLoaded || deferredDrawerReady);

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      {/* Header + Inline Metric Strip */}
      <div className="flex flex-col gap-4 border-b border-[var(--border)] pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.025em]">Experiment Battery</h1>
          {catalog && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-muted)]">
              <span>
                <strong className="font-mono font-medium tabular-nums text-[var(--ink)]">
                  {catalog.totalTasks}
                </strong>{' '}
                upstream tasks
              </span>
              <span className="text-[var(--border-strong)]">/</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="status-dot bg-[var(--ok)]" />
                <strong className="font-mono font-medium tabular-nums text-[var(--ink)]">
                  {verifiedCount}
                </strong>{' '}
                verified
              </span>
              <span className="text-[var(--border-strong)]">/</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="status-dot bg-[var(--accent)]" />
                <strong className="font-mono font-medium tabular-nums text-[var(--ink)]">
                  {catalog.coreTasks}
                </strong>{' '}
                core
              </span>
              {issueCount > 0 && (
                <>
                  <span className="text-[var(--border-strong)]">/</span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="status-dot bg-[var(--warn)]" />
                    <strong className="font-mono font-medium tabular-nums text-[var(--ink)]">
                      {issueCount}
                    </strong>{' '}
                    upstream JSON issues
                  </span>
                </>
              )}
              {catalog.upstreamCommit && (
                <span className="rounded-[5px] border border-[var(--border)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                  {catalog.upstreamCommit.slice(0, 8)}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Search + Segmented Readiness + View Switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 focus-within:border-[var(--accent)]">
            <MagnifyingGlass size={14} className="shrink-0 text-[var(--ink-muted)]" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tasks..."
              aria-label="Search battery tasks"
              className="w-44 bg-transparent text-xs text-[var(--ink)] outline-none placeholder:text-[var(--ink-faint)] sm:w-52"
            />
            <kbd className="hidden sm:inline-flex">/</kbd>
          </div>

          <div
            role="group"
            aria-label="Filter by readiness"
            className="flex items-center rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5"
          >
            {(
              [
                ['all', 'All'],
                ['verified', 'Verified'],
                ['core', 'Core'],
              ] as const
            ).map(([id, label]) => {
              const active = readinessFilter === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setReadinessFilter(id)}
                  className={`btn-press rounded-[5px] px-2.5 py-1 text-xs font-medium ${
                    active
                      ? 'bg-[var(--surface-elevated)] text-[var(--ink)] shadow-[0_1px_2px_oklch(0_0_0_/_0.08)]'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="Layout view"
            className="flex items-center rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5"
          >
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              aria-pressed={viewMode === 'grid'}
              className={`btn-press rounded-[5px] p-1.5 ${
                viewMode === 'grid'
                  ? 'bg-[var(--surface-elevated)] text-[var(--ink)] shadow-[0_1px_2px_oklch(0_0_0_/_0.08)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              <SquaresFour size={14} weight={viewMode === 'grid' ? 'fill' : 'regular'} />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-label="Table view"
              aria-pressed={viewMode === 'table'}
              className={`btn-press rounded-[5px] p-1.5 ${
                viewMode === 'table'
                  ? 'bg-[var(--surface-elevated)] text-[var(--ink)] shadow-[0_1px_2px_oklch(0_0_0_/_0.08)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Rows size={14} weight={viewMode === 'table' ? 'fill' : 'regular'} />
            </button>
          </div>
        </div>
      </div>

      {/* Domain Filter Strip */}
      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        {domains.map((dom) => {
          const active = selectedDomain === dom;
          const count = dom === 'All' ? catalog?.totalTasks ?? 0 : catalog?.domains[dom] ?? 0;
          return (
            <button
              key={dom}
              type="button"
              onClick={() => setSelectedDomain(dom)}
              className={`btn-press rounded-md border px-2.5 py-1 text-xs font-medium ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
              }`}
            >
              <span>{dom}</span>
              <span className={`ml-1.5 font-mono text-[10px] tabular-nums ${active ? 'opacity-90' : 'opacity-60'}`}>
                {count}
              </span>
            </button>
          );
        })}
        <span className="ml-auto font-mono text-[11px] tabular-nums text-[var(--ink-faint)]">
          {filtered.length} shown
        </span>
      </div>

      {/* Results */}
      {filtered.length === 0 ? (
        <div className="mt-16 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-14 text-center">
          <p className="text-sm font-medium text-[var(--ink)]">No experiments match your current filters.</p>
          <p className="mt-1 text-xs text-[var(--ink-muted)]">
            Try clearing the search query or switching readiness filter back to All.
          </p>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setSelectedDomain('All');
              setReadinessFilter('all');
            }}
            className="btn-press mt-4 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
          >
            Reset filters
          </button>
        </div>
      ) : viewMode === 'table' ? (
        <div className="surface-panel mt-5 overflow-x-auto rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--surface-subtle)]/70 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--ink-muted)]">
              <tr>
                <th className="px-4 py-2.5 font-medium">Task</th>
                <th className="hidden px-3 py-2.5 font-medium md:table-cell">Domain</th>
                <th className="px-3 py-2.5 font-medium">Status</th>
                <th className="hidden px-3 py-2.5 text-right font-medium sm:table-cell">Params</th>
                <th className="hidden px-3 py-2.5 text-right font-medium sm:table-cell">Langs</th>
                <th className="hidden px-3 py-2.5 text-right font-medium lg:table-cell">Size</th>
                <th className="px-4 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filtered.map((task) => (
                <BatteryTaskRow
                  key={task.id}
                  task={task}
                  onInspect={handleInspect}
                  onLaunch={launchTask}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((task, idx) => (
            <BatteryTaskCard
              key={task.id}
              task={task}
              eagerThumb={idx < EAGER_THUMB_COUNT}
              onInspect={handleInspect}
              onLaunch={launchTask}
            />
          ))}
        </div>
      )}

      {mountDrawer && (
        <Suspense fallback={null}>
          <LazyTaskInspectorDrawer task={inspected} onClose={handleCloseDrawer} />
        </Suspense>
      )}
    </div>
  );
}
