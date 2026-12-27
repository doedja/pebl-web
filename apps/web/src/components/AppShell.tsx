import { type ReactNode, useEffect, useRef } from 'react';
import {
  Books,
  ChartBar,
  Code,
  Flask,
  Gear,
  ListChecks,
  MagnifyingGlass,
  Moon,
  Sun,
  User,
} from './Icons';
import { useAppStore, type AppRoute } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface AppShellProps {
  route: AppRoute;
  isRoutePending?: boolean;
  children: ReactNode;
}

interface NavItem {
  id: AppRoute['page'];
  label: string;
  shortcut: string;
  chord: string;
  icon: typeof Flask;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Research',
    items: [
      { id: 'battery', label: 'Battery', shortcut: 'G B', chord: 'b', icon: Flask },
      { id: 'studies', label: 'Studies & Chains', shortcut: 'G S', chord: 's', icon: Books },
      { id: 'scales', label: 'Scales & Builder', shortcut: 'G Q', chord: 'q', icon: ListChecks },
    ],
  },
  {
    title: 'Workbench',
    items: [
      { id: 'studio', label: 'Code Studio', shortcut: 'G C', chord: 'c', icon: Code },
      { id: 'data', label: 'Data Workbench', shortcut: 'G D', chord: 'd', icon: ChartBar },
      { id: 'settings', label: 'Settings & Sync', shortcut: 'G P', chord: 'p', icon: Gear },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

const LANGUAGE_CODES = [
  'en', 'es', 'de', 'fr', 'it', 'nl', 'pt', 'pl',
  'tr', 'zh', 'ja', 'ko', 'ru', 'ar', 'he', 'ur',
] as const;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  if (target.closest('.cm-editor')) return true;
  return false;
}

function SidebarVersionLabel() {
  const version = useCatalogStore((s) => s.catalog?.peblVersion ?? s.lock?.peblVersion ?? '2.4');
  return (
    <div className="font-mono text-[10.5px] text-[var(--ink-muted)]">
      v{version} · TypeScript
    </div>
  );
}

function SidebarWorkspaceStatus() {
  const commit = useCatalogStore((s) => s.catalog?.upstreamCommit ?? s.lock?.commitSha ?? null);
  const fileCount = useWorkspaceStore((s) => s.dataFileCount);

  return (
    <div className="flex items-center justify-between px-1 font-mono text-[10.5px] text-[var(--ink-muted)]">
      <span className="flex items-center gap-1.5">
        <span className="status-dot bg-[var(--ok)]" />
        <span>{commit ? commit.slice(0, 8) : 'offline'}</span>
      </span>
      <button
        type="button"
        onClick={() => useAppStore.getState().navigate({ page: 'data' })}
        className="tabular-nums hover:text-[var(--ink)]"
        title="Open Data Workbench"
      >
        {fileCount} {fileCount === 1 ? 'file' : 'files'}
      </button>
    </div>
  );
}

function SubjectInputControl() {
  const subjectNum = useAppStore((s) => s.subjectNum);
  return (
    <label className="flex items-center gap-1.5 border-r border-[var(--border)] px-2.5 py-1 text-xs">
      <User size={13} className="text-[var(--ink-muted)]" />
      <span className="hidden text-[var(--ink-muted)] sm:inline">Sub</span>
      <input
        type="text"
        value={subjectNum}
        onChange={(e) => useAppStore.getState().setSubjectNum(e.target.value)}
        aria-label="Subject ID"
        className="w-14 bg-transparent font-mono text-xs tabular-nums text-[var(--ink)] outline-none"
      />
    </label>
  );
}

function LanguageSelectControl() {
  const language = useAppStore((s) => s.language);
  return (
    <label className="flex items-center gap-1 px-2 py-1 text-xs">
      <select
        value={language}
        onChange={(e) => useAppStore.getState().setLanguage(e.target.value)}
        aria-label="Default language"
        className="bg-transparent font-mono text-xs text-[var(--ink)] uppercase outline-none"
      >
        {LANGUAGE_CODES.map((code) => (
          <option key={code} value={code} className="bg-[var(--surface)] text-[var(--ink)]">
            {code.toUpperCase()}
          </option>
        ))}
      </select>
    </label>
  );
}

function ThemeToggleButton() {
  const theme = useAppStore((s) => s.theme);
  return (
    <button
      type="button"
      onClick={() => useAppStore.getState().toggleTheme()}
      aria-label="Toggle color theme"
      className="btn-press rounded-md border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
    >
      {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}

export function AppShell({ route, isRoutePending = false, children }: AppShellProps) {
  const chordPendingRef = useRef<number>(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        useAppStore.getState().setCommandOpen(true);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target)) return;
      const key = e.key.toLowerCase();
      const now = performance.now();
      if (key === 'g') {
        chordPendingRef.current = now;
        return;
      }
      if (chordPendingRef.current && now - chordPendingRef.current <= 700) {
        const hit = ALL_NAV_ITEMS.find((item) => item.chord === key);
        if (hit) {
          e.preventDefault();
          chordPendingRef.current = 0;
          useAppStore.getState().navigate({ page: hit.id } as AppRoute);
        } else {
          chordPendingRef.current = 0;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const isStageRoute = route.page === 'run' || route.page === 'chain';
  const activeNav = ALL_NAV_ITEMS.find((n) => n.id === route.page);
  const ActiveIcon = activeNav?.icon ?? Flask;

  // Keep a single stable DOM/Fiber skeleton across workbench and stage routes so
  // React never unmounts & remounts the <Suspense> boundary (avoiding React 19's
  // 300ms Suspense fallback throttle on cold task launches!).
  return (
    <div
      className={
        isStageRoute
          ? 'min-h-[100dvh] bg-[#0b0d10] text-[#f2f4f8]'
          : 'flex min-h-[100dvh] bg-[var(--bg)] text-[var(--ink)]'
      }
    >
      {!isStageRoute && (
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-[var(--accent)] focus:px-3 focus:py-1.5 focus:text-xs focus:font-medium focus:text-[var(--accent-ink)]"
        >
          Skip to main content
        </a>
      )}

      {/* Left Sidebar Rail */}
      {!isStageRoute && (
        <aside className="hidden w-60 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] md:flex">
          <div className="flex h-14 items-center gap-2.5 border-b border-[var(--border)] px-4">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 64 64"
              className="h-7 w-7 shrink-0"
              fill="none"
              aria-hidden="true"
            >
              <rect width="64" height="64" rx="16" fill="#2663EB" />
              <path
                fill="#FAF9F6"
                d="M21.5 13H27.5A2.5 2.5 0 0 1 30 15.5V27.5A2.5 2.5 0 0 1 27.5 30H15.5A2.5 2.5 0 0 1 13 27.5V21.5A8.5 8.5 0 0 1 21.5 13Z"
              />
              <path
                fill="#FAF9F6"
                d="M36.5 13H42.5A8.5 8.5 0 0 1 51 21.5V27.5A2.5 2.5 0 0 1 48.5 30H36.5A2.5 2.5 0 0 1 34 27.5V15.5A2.5 2.5 0 0 1 36.5 13Z"
              />
              <path
                fill="#FAF9F6"
                d="M15.5 34H27.5A2.5 2.5 0 0 1 30 36.5V48.5A2.5 2.5 0 0 1 27.5 51H21.5A8.5 8.5 0 0 1 13 42.5V36.5A2.5 2.5 0 0 1 15.5 34Z"
              />
              <circle cx="42.5" cy="42.5" r="8.5" fill="#FAF9F6" />
            </svg>
            <div className="leading-tight">
              <div className="text-sm font-semibold tracking-tight">PEBL Web</div>
              <SidebarVersionLabel />
            </div>
          </div>

          <nav className="flex flex-1 flex-col gap-5 p-2.5" aria-label="Primary navigation">
            {NAV_GROUPS.map((group) => (
              <div key={group.title}>
                <div className="mb-1.5 px-2.5 text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--ink-faint)]">
                  {group.title}
                </div>
                <div className="flex flex-col gap-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = route.page === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => useAppStore.getState().navigate({ page: item.id } as AppRoute)}
                        aria-current={active ? 'page' : undefined}
                        className={`btn-press group flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] font-medium ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Icon size={16} weight={active ? 'fill' : 'regular'} className="shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        <span
                          className={`hidden font-mono text-[9.5px] tracking-tight lg:inline ${
                            active
                              ? 'text-[var(--accent)]/70'
                              : 'text-[var(--ink-faint)] opacity-0 transition-opacity group-hover:opacity-100'
                          }`}
                        >
                          {item.shortcut}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          {/* Compact Workspace Status + Quick Jump */}
          <div className="space-y-2 border-t border-[var(--border)] p-3">
            <SidebarWorkspaceStatus />
            <button
              type="button"
              onClick={() => useAppStore.getState().setCommandOpen(true)}
              className="btn-press flex w-full items-center justify-between rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
            >
              <span className="flex items-center gap-1.5">
                <MagnifyingGlass size={13} />
                Quick jump...
              </span>
              <kbd>⌘K</kbd>
            </button>
          </div>
        </aside>
      )}

      {/* Main Content Area */}
      <div className={isStageRoute ? 'min-h-[100dvh] w-full' : 'flex min-w-0 flex-1 flex-col'}>
        {/* Top Bar (56px) */}
        {!isStageRoute && (
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)]/92 px-4 backdrop-blur-md">
            {isRoutePending && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-[var(--accent)]/80"
              />
            )}

            {/* Mobile nav switcher */}
            <div className="flex items-center gap-1 overflow-x-auto md:hidden">
              {ALL_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = route.page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => useAppStore.getState().navigate({ page: item.id } as AppRoute)}
                    aria-label={item.label}
                    className={`btn-press rounded-md p-2 ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'text-[var(--ink-muted)]'
                    }`}
                  >
                    <Icon size={17} weight={active ? 'fill' : 'regular'} />
                  </button>
                );
              })}
            </div>

            <div className="hidden items-center gap-2 text-xs md:flex">
              <ActiveIcon size={14} weight="duotone" className="text-[var(--ink-muted)]" />
              <span className="font-medium text-[var(--ink)]">{activeNav?.label ?? 'Workbench'}</span>
              {activeNav && (
                <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-faint)]">
                  {activeNav.shortcut}
                </span>
              )}
            </div>

            {/* Right Participant Context Controls */}
            <div className="flex items-center gap-2">
              <div className="flex items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-subtle)]">
                <SubjectInputControl />
                <LanguageSelectControl />
              </div>

              <button
                type="button"
                onClick={() => useAppStore.getState().setCommandOpen(true)}
                aria-label="Open command palette"
                className="btn-press rounded-md border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)] md:hidden"
              >
                <MagnifyingGlass size={16} />
              </button>

              <ThemeToggleButton />
            </div>
          </header>
        )}

        <main
          id="main-content"
          className={isStageRoute ? 'min-h-[100dvh] w-full' : 'workbench-grid-bg min-w-0 flex-1'}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
