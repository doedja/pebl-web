import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { AppShell } from './components/AppShell';
import { loadRunnerPage } from './lib/routePreload';
import { BatteryPage } from './pages/BatteryPage';
import {
  routeToHash,
  syncRouteFromHash,
  useAppRoute,
  useAppStore,
  type AppRoute,
} from './store/useAppStore';
import { useCatalogStore } from './store/useCatalogStore';
import { useWorkspaceStore } from './store/useWorkspaceStore';

type LazyRouteKey = 'run' | 'studio' | 'studies' | 'scales' | 'data' | 'settings';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ROUTE_LOADERS: Record<LazyRouteKey, () => Promise<{ default: ComponentType<any> }>> = {
  run: loadRunnerPage,
  studio: () => import('./pages/StudioPage').then((m) => ({ default: m.StudioPage })),
  studies: () => import('./pages/StudiesPage').then((m) => ({ default: m.StudiesPage })),
  scales: () => import('./pages/ScalesPage').then((m) => ({ default: m.ScalesPage })),
  data: () => import('./pages/DataPage').then((m) => ({ default: m.DataPage })),
  settings: () => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lazyRoutes: Record<LazyRouteKey, ComponentType<any>> = {
  run: lazy(ROUTE_LOADERS.run),
  studio: lazy(ROUTE_LOADERS.studio),
  studies: lazy(ROUTE_LOADERS.studies),
  scales: lazy(ROUTE_LOADERS.scales),
  data: lazy(ROUTE_LOADERS.data),
  settings: lazy(ROUTE_LOADERS.settings),
};

function resetLazyRouteForPage(page: AppRoute['page']): void {
  const key: LazyRouteKey | null = page === 'chain' ? 'run' : page === 'battery' ? null : page;
  if (key) {
    lazyRoutes[key] = lazy(ROUTE_LOADERS[key]);
  }
}

let commandPaletteLoaded = false;
const loadCommandPalette = () =>
  import('./components/CommandPalette').then((m) => {
    commandPaletteLoaded = true;
    return { default: m.CommandPalette };
  });
let LazyCommandPalette = lazy(loadCommandPalette);

interface SilentBoundaryState {
  failed: boolean;
}

class CommandPaletteErrorBoundary extends Component<
  { children: ReactNode; onError: () => void },
  SilentBoundaryState
> {
  state: SilentBoundaryState = { failed: false };
  static getDerivedStateFromError(): SilentBoundaryState {
    return { failed: true };
  }
  componentDidCatch(): void {
    LazyCommandPalette = lazy(loadCommandPalette);
    this.props.onError();
  }
  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

function CommandPaletteHost() {
  const commandOpen = useAppStore((s) => s.commandOpen);
  const deferredOpen = useDeferredValue(commandOpen);
  const show = commandOpen && (commandPaletteLoaded || deferredOpen);

  const handleCloseOnError = useCallback(() => {
    useAppStore.getState().setCommandOpen(false);
  }, []);

  if (!show) return null;
  return (
    <CommandPaletteErrorBoundary onError={handleCloseOnError}>
      <Suspense fallback={null}>
        <LazyCommandPalette />
      </Suspense>
    </CommandPaletteErrorBoundary>
  );
}

interface RouteErrorBoundaryProps {
  resetKey: string;
  onRetry: () => void;
  onGoHome: () => void;
  children: ReactNode;
}

interface RouteErrorBoundaryState {
  error: Error | null;
}

export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error is rendered in recovery UI below rather than crashing the workbench
  }

  private handleRetry = () => {
    this.props.onRetry();
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;

    const msg = this.state.error.message || 'Unexpected error loading this view.';
    const isChunkError =
      /dynamically imported module|importing a module script|failed to fetch|load failed/i.test(msg) ||
      (typeof navigator !== 'undefined' && navigator.onLine === false);

    return (
      <div className="mx-auto max-w-lg px-6 py-16 text-center">
        <div className="surface-panel rounded-xl p-6">
          <h2 className="text-lg font-semibold tracking-tight text-[var(--ink)]">
            {isChunkError ? 'Unable to load this view' : 'Something went wrong'}
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--ink-muted)]">
            {isChunkError
              ? 'The module for this page could not be fetched. Check your network connection and try again.'
              : msg}
          </p>
          <p className="mt-2 break-words font-mono text-[11px] text-[var(--ink-faint)]">{msg}</p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={this.handleRetry}
              className="btn-press rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-press rounded-md border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--border-strong)]"
            >
              Reload Page
            </button>
            <button
              type="button"
              onClick={this.props.onGoHome}
              className="btn-press rounded-md border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
            >
              Back to Battery
            </button>
          </div>
        </div>
      </div>
    );
  }
}

function RouteFallback() {
  return (
    <div className="mx-auto max-w-5xl px-6 py-12">
      <div className="h-6 w-44 animate-pulse rounded bg-[var(--surface-subtle)]" />
      <div className="mt-4 h-32 animate-pulse rounded-lg border border-[var(--border)] bg-[var(--surface)]" />
    </div>
  );
}

export function App() {
  const { route, isPending } = useAppRoute();
  const [retryTick, setRetryTick] = useState(0);

  // Sync dark-mode root class without re-rendering App on theme/subject/palette updates
  useEffect(() => {
    const syncTheme = () => {
      document.documentElement.classList.toggle('dark', useAppStore.getState().theme === 'dark');
    };
    syncTheme();
    return useAppStore.subscribe(syncTheme);
  }, []);

  useEffect(() => {
    void useCatalogStore.getState().loadAll();
    void useWorkspaceStore.getState().hydrate();
  }, []);

  useEffect(() => {
    const onHash = () => syncRouteFromHash();
    window.addEventListener('hashchange', onHash);
    if (!window.location.hash) {
      useAppStore.getState().navigate({ page: 'battery' });
    }
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const handleRetryRoute = useCallback(() => {
    resetLazyRouteForPage(route.page);
    setRetryTick((t) => t + 1);
  }, [route.page]);

  const handleGoHome = useCallback(() => {
    useAppStore.getState().navigate({ page: 'battery' });
  }, []);

  const renderPage = () => {
    switch (route.page) {
      case 'battery':
        return <BatteryPage />;
      case 'run': {
        const RunnerPage = lazyRoutes.run;
        return (
          <RunnerPage
            taskId={route.taskId}
            overrideSubject={route.subject}
            overrideLang={route.lang}
            overrideParams={route.params}
          />
        );
      }
      case 'chain': {
        const RunnerPage = lazyRoutes.run;
        return (
          <RunnerPage
            studyId={route.studyId}
            chainName={route.chainName}
            overrideSubject={route.subject}
            overrideLang={route.lang}
          />
        );
      }
      case 'studio': {
        const StudioPage = lazyRoutes.studio;
        return <StudioPage initialTaskId={route.taskId} />;
      }
      case 'studies': {
        const StudiesPage = lazyRoutes.studies;
        return <StudiesPage />;
      }
      case 'scales': {
        const ScalesPage = lazyRoutes.scales;
        return <ScalesPage initialScaleCode={route.scaleCode} initialMode={route.mode} />;
      }
      case 'data': {
        const DataPage = lazyRoutes.data;
        return <DataPage />;
      }
      case 'settings': {
        const SettingsPage = lazyRoutes.settings;
        return <SettingsPage />;
      }
    }
  };

  const resetKey = `${routeToHash(route)}:${retryTick}`;

  return (
    <AppShell route={route} isRoutePending={isPending}>
      <RouteErrorBoundary resetKey={resetKey} onRetry={handleRetryRoute} onGoHome={handleGoHome}>
        <Suspense fallback={<RouteFallback />}>{renderPage()}</Suspense>
      </RouteErrorBoundary>
      <CommandPaletteHost />
    </AppShell>
  );
}
