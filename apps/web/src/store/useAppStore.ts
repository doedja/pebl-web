import { startTransition, useEffect, useRef, useState, useTransition } from 'react';
import { create, shallowEqual } from './createStore.js';
import type { HubUploadConfig } from '@pebl-web/studies';

export type AppRoute =
  | { page: 'battery' }
  | { page: 'run'; taskId: string; subject?: string; lang?: string; params?: Record<string, string | number | boolean> }
  | { page: 'chain'; studyId: string; chainName: string; subject?: string; lang?: string }
  | { page: 'studio'; taskId?: string }
  | { page: 'studies' }
  | { page: 'scales'; scaleCode?: string; mode?: 'library' | 'run' | 'builder' }
  | { page: 'data' }
  | { page: 'settings' };

export type ThemeMode = 'light' | 'dark';
export type EngineMode = 'ts' | 'wasm';

interface AppState {
  theme: ThemeMode;
  route: AppRoute;
  subjectNum: string;
  language: string;
  engineMode: EngineMode;
  videoWidth: number;
  videoHeight: number;
  commandOpen: boolean;
  hubConfig: HubUploadConfig;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  navigate: (route: AppRoute) => void;
  setSubjectNum: (s: string) => void;
  setLanguage: (l: string) => void;
  setEngineMode: (m: EngineMode) => void;
  setResolution: (w: number, h: number) => void;
  setCommandOpen: (open: boolean) => void;
  setHubConfig: (cfg: HubUploadConfig) => void;
}

const STORAGE_KEY = 'pebl-web-prefs-v1';
const TOKEN_SESSION_KEY = 'pebl-web-hub-token';

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function encodeParamsQuery(params: Record<string, string | number | boolean>): string {
  try {
    const json = JSON.stringify(params);
    return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch {
    return '';
  }
}

function decodeParamsQuery(raw: string | null): Record<string, string | number | boolean> | undefined {
  if (!raw) return undefined;
  try {
    const pad = raw.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = decodeURIComponent(escape(atob(pad)));
    const parsed = JSON.parse(decoded);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string | number | boolean>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function routesEqual(a: AppRoute, b: AppRoute): boolean {
  if (a === b) return true;
  if (a.page !== b.page) return false;
  switch (a.page) {
    case 'battery':
    case 'studies':
    case 'data':
    case 'settings':
      return true;
    case 'studio':
      return a.taskId === (b as Extract<AppRoute, { page: 'studio' }>).taskId;
    case 'scales': {
      const bs = b as Extract<AppRoute, { page: 'scales' }>;
      return a.scaleCode === bs.scaleCode && (a.mode ?? 'library') === (bs.mode ?? 'library');
    }
    case 'chain': {
      const bc = b as Extract<AppRoute, { page: 'chain' }>;
      return (
        a.studyId === bc.studyId &&
        a.chainName === bc.chainName &&
        a.subject === bc.subject &&
        a.lang === bc.lang
      );
    }
    case 'run': {
      const br = b as Extract<AppRoute, { page: 'run' }>;
      return (
        a.taskId === br.taskId &&
        a.subject === br.subject &&
        a.lang === br.lang &&
        shallowEqual(a.params ?? null, br.params ?? null)
      );
    }
  }
}

function loadPrefs(): Partial<{
  theme: ThemeMode;
  subjectNum: string;
  language: string;
  engineMode: EngineMode;
  videoWidth: number;
  videoHeight: number;
  hubConfig: HubUploadConfig;
}> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    // Keep upload tokens strictly in sessionStorage, never persistent localStorage!
    const sessionToken = sessionStorage.getItem(TOKEN_SESSION_KEY) ?? '';
    if (parsed.hubConfig) {
      parsed.hubConfig.upload_token = sessionToken;
    }
    return parsed;
  } catch {
    return {};
  }
}

function savePrefs(state: AppState): void {
  if (typeof window === 'undefined') return;
  try {
    const { upload_token, ...safeHub } = state.hubConfig;
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        theme: state.theme,
        subjectNum: state.subjectNum,
        language: state.language,
        engineMode: state.engineMode,
        videoWidth: state.videoWidth,
        videoHeight: state.videoHeight,
        hubConfig: { ...safeHub, upload_token: '' },
      }),
    );
    if (upload_token) sessionStorage.setItem(TOKEN_SESSION_KEY, upload_token);
    else sessionStorage.removeItem(TOKEN_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
}

export function routeToHash(route: AppRoute): string {
  switch (route.page) {
    case 'battery':
      return '#/battery';
    case 'run': {
      const qs = new URLSearchParams();
      if (route.subject) qs.set('sub', route.subject);
      if (route.lang) qs.set('lang', route.lang);
      if (route.params && Object.keys(route.params).length > 0) {
        const encoded = encodeParamsQuery(route.params);
        if (encoded) qs.set('params', encoded);
      }
      const q = qs.toString();
      return `#/run/${encodeURIComponent(route.taskId)}${q ? `?${q}` : ''}`;
    }
    case 'chain': {
      const qs = new URLSearchParams();
      if (route.subject) qs.set('sub', route.subject);
      if (route.lang) qs.set('lang', route.lang);
      const q = qs.toString();
      return `#/chain/${encodeURIComponent(route.studyId)}/${encodeURIComponent(route.chainName)}${q ? `?${q}` : ''}`;
    }
    case 'studio':
      return route.taskId ? `#/studio/${encodeURIComponent(route.taskId)}` : '#/studio';
    case 'studies':
      return '#/studies';
    case 'scales':
      if (route.mode === 'run' && route.scaleCode) {
        return `#/scale/${encodeURIComponent(route.scaleCode)}`;
      }
      if (route.mode === 'builder' && route.scaleCode) {
        return `#/scales/builder/${encodeURIComponent(route.scaleCode)}`;
      }
      return '#/scales';
    case 'data':
      return '#/data';
    case 'settings':
      return '#/settings';
  }
}

export function parseHashToRoute(hash: string): AppRoute {
  const clean = hash.replace(/^#\/?/, '');
  if (!clean) return { page: 'battery' };
  const [pathPart, queryPart] = clean.split('?');
  const segs = pathPart.split('/').filter(Boolean).map(safeDecode);
  const qs = new URLSearchParams(queryPart ?? '');
  const sub = qs.get('sub') ?? undefined;
  const lang = qs.get('lang') ?? undefined;
  const params = decodeParamsQuery(qs.get('params'));

  switch (segs[0]) {
    case 'battery':
      return { page: 'battery' };
    case 'run':
      if (segs[1]) return { page: 'run', taskId: segs[1], subject: sub, lang, params };
      return { page: 'battery' };
    case 'chain':
      if (segs[1] && segs[2]) {
        return { page: 'chain', studyId: segs[1], chainName: segs[2], subject: sub, lang };
      }
      return { page: 'studies' };
    case 'studio':
      return { page: 'studio', taskId: segs[1] };
    case 'studies':
      return { page: 'studies' };
    case 'scale':
      return segs[1]
        ? { page: 'scales', scaleCode: segs[1], mode: 'run' }
        : { page: 'scales', mode: 'library' };
    case 'scales':
      if (segs[1] === 'builder') {
        return { page: 'scales', scaleCode: segs[2], mode: 'builder' };
      }
      return { page: 'scales', mode: 'library' };
    case 'data':
      return { page: 'data' };
    case 'settings':
      return { page: 'settings' };
    default:
      return { page: 'battery' };
  }
}

function initialTheme(): ThemeMode {
  const prefs = loadPrefs();
  if (prefs.theme === 'light' || prefs.theme === 'dark') return prefs.theme;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

const initialPrefs = loadPrefs();

export const useAppStore = create<AppState>((set, get) => ({
  theme: initialTheme(),
  route: typeof window !== 'undefined' ? parseHashToRoute(window.location.hash) : { page: 'battery' },
  subjectNum: initialPrefs.subjectNum ?? '101',
  language: initialPrefs.language ?? 'en',
  engineMode: initialPrefs.engineMode ?? 'ts',
  videoWidth: initialPrefs.videoWidth ?? 1920,
  videoHeight: initialPrefs.videoHeight ?? 1080,
  commandOpen: false,
  hubConfig: initialPrefs.hubConfig ?? {
    enabled: false,
    hub_url: 'https://peblhub.online/api/upload',
    upload_token: '',
    auto_upload: false,
    require_subject_code: true,
    data_patterns: ['data/*.csv'],
  },

  setTheme: (theme) => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', theme === 'dark');
    }
    set({ theme });
    savePrefs(get());
  },
  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'light' ? 'dark' : 'light';
    get().setTheme(next);
  },
  navigate: (route) => {
    const hash = routeToHash(route);
    if (typeof window !== 'undefined' && window.location.hash !== hash) {
      window.location.hash = hash;
    }
    if (routesEqual(get().route, route)) return;
    startTransition(() => {
      set({ route });
    });
  },
  setSubjectNum: (subjectNum) => {
    set({ subjectNum });
    savePrefs(get());
  },
  setLanguage: (language) => {
    set({ language: language.toLowerCase() || 'en' });
    savePrefs(get());
  },
  setEngineMode: (engineMode) => {
    set({ engineMode });
    savePrefs(get());
  },
  setResolution: (videoWidth, videoHeight) => {
    set({ videoWidth, videoHeight });
    savePrefs(get());
  },
  setCommandOpen: (commandOpen) => set({ commandOpen }),
  setHubConfig: (hubConfig) => {
    set({ hubConfig });
    savePrefs(get());
  },
}));

/** Syncs window.location.hash into the route store inside a React transition. */
export function syncRouteFromHash(hash?: string): void {
  const raw = hash ?? (typeof window !== 'undefined' ? window.location.hash : '');
  const next = parseHashToRoute(raw);
  if (routesEqual(useAppStore.getState().route, next)) return;
  startTransition(() => {
    useAppStore.setState({ route: next });
  });
}

/**
 * Transition-aware route subscription.
 * Using React useState + useTransition (instead of useSyncExternalStore, which
 * hardcodes SyncLane in React 19) avoids triggering React 19's 300ms Suspense
 * fallback reveal throttle when navigating to lazy-loaded routes or tasks.
 */
export function useAppRoute(): { route: AppRoute; isPending: boolean } {
  const [route, setRoute] = useState<AppRoute>(() => useAppStore.getState().route);
  const [isPending, startRouteTransition] = useTransition();
  const currentRef = useRef<AppRoute>(route);
  currentRef.current = route;

  useEffect(() => {
    const sync = () => {
      const next = useAppStore.getState().route;
      if (!routesEqual(currentRef.current, next)) {
        currentRef.current = next;
        startRouteTransition(() => {
          setRoute(next);
        });
      }
    };
    sync();
    return useAppStore.subscribe(sync);
  }, []);

  return { route, isPending };
}
