import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CornersOut,
  DownloadSimple,
  Play,
  Stop,
  TerminalWindow,
  WarningCircle,
} from '../components/Icons';
import {
  TsPeblRuntime,
  type FrameTelemetry,
  type IPeblRuntime,
  type PeblRunResult,
} from '@pebl-web/engine';
import { formatSubmissionAsCsv, type ScaleSubmission } from '@pebl-web/scales';
import { WasmPeblRuntime } from '@pebl-web/wasm-bridge';
import { ScaleRunnerView } from '../components/ScaleRunnerView';
import { RtHistogram } from '../components/RtHistogram';
import { computeColumnStats, downloadTextFile, parseCsvText } from '../lib/stats';
import {
  loadBatteryTaskBundle,
  loadPeblManifest,
  setActiveAssetCacheVersion,
} from '../lib/taskLoader';
import { useStoreShallow } from '../store/createStore';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { StoredDataFile } from '../types/catalog';

const EMPTY_SCALES: import('@pebl-web/scales').OpenScalePackage[] = [];

interface RunnerPageProps {
  taskId?: string;
  studyId?: string;
  chainName?: string;
  overrideSubject?: string;
  overrideLang?: string;
  overrideParams?: Record<string, string | number | boolean>;
}

type RunStatus =
  | 'idle'
  | 'loading'
  | 'running'
  | 'saving'
  | 'completed'
  | 'aborted'
  | 'error'
  | 'save_failed';

const DEFAULT_TELEMETRY: FrameTelemetry = {
  fps: 60,
  meanFrameMs: 16.67,
  lastFrameMs: 16.67,
  droppedFrames: 0,
  drawCalls: 0,
  lastDrawTimestamp: 0,
};

/** Isolated leaf elapsed clock updating via DOM ref at 1 Hz (0 React commits/sec). */
function ElapsedTimer({ running, resetKey }: { running: boolean; resetKey: string }) {
  const spanRef = useRef<HTMLSpanElement>(null);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    startedAtRef.current = null;
    if (spanRef.current) spanRef.current.textContent = '0.0s';
  }, [resetKey]);

  useEffect(() => {
    if (!running) {
      if (startedAtRef.current !== null && spanRef.current) {
        const finalSec = (performance.now() - startedAtRef.current) / 1000;
        spanRef.current.textContent = `${finalSec.toFixed(1)}s`;
      }
      return;
    }
    const t0 = performance.now();
    startedAtRef.current = t0;
    const id = setInterval(() => {
      if (spanRef.current) {
        spanRef.current.textContent = `${((performance.now() - t0) / 1000).toFixed(1)}s`;
      }
    }, 1000);
    return () => clearInterval(id);
  }, [running, resetKey]);

  return <span ref={spanRef}>0.0s</span>;
}

export function RunnerPage({
  taskId,
  studyId,
  chainName,
  overrideSubject,
  overrideLang,
  overrideParams,
}: RunnerPageProps) {
  const { subjectNum, language, videoWidth, videoHeight, engineMode } = useStoreShallow(
    useAppStore,
    (s) => ({
      subjectNum: s.subjectNum,
      language: s.language,
      videoWidth: s.videoWidth,
      videoHeight: s.videoHeight,
      engineMode: s.engineMode,
    }),
  );
  const setResolution = useAppStore((s) => s.setResolution);
  const navigate = useAppStore((s) => s.navigate);
  const catalog = useCatalogStore((s) => s.catalog);
  const activeStudy = useWorkspaceStore((s) =>
    studyId ? s.studies.find((st) => st.id === studyId) ?? null : null,
  );
  const scales = useWorkspaceStore((s) => (studyId ? s.scales : EMPTY_SCALES));
  const saveDataFiles = useWorkspaceStore((s) => s.saveDataFiles);

  const activeSubject = overrideSubject ?? subjectNum;
  const activeLang = overrideLang ?? language;

  const activeChain = useMemo(() => {
    if (!activeStudy || !chainName) return null;
    return activeStudy.chains.find((c) => c.chain_name === chainName) ?? null;
  }, [activeStudy, chainName]);

  const [chainIndex, setChainIndex] = useState(0);
  const [chainDeclined, setChainDeclined] = useState(false);
  const [chainConsentError, setChainConsentError] = useState<string | null>(null);
  const [sessionFiles, setSessionFiles] = useState<Array<{ path: string; content: string }>>([]);

  useEffect(() => {
    if (studyId) void useWorkspaceStore.getState().ensureStarters();
  }, [studyId]);

  // Reset chain progress when navigating to a different study/chain
  useEffect(() => {
    setChainIndex(0);
    setChainDeclined(false);
    setChainConsentError(null);
    setSessionFiles([]);
  }, [studyId, chainName]);

  const chainItem = activeChain ? activeChain.items[chainIndex] ?? null : null;
  const effectiveTaskId = activeChain
    ? chainItem?.item_type === 'test'
      ? chainItem.test_name
      : undefined
    : taskId;

  const taskMeta = useMemo(
    () => catalog?.tasks.find((t) => t.id === effectiveTaskId) ?? null,
    [catalog, effectiveTaskId],
  );

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<IPeblRuntime | null>(null);
  const fpsSpanRef = useRef<HTMLSpanElement>(null);
  const dropsSpanRef = useRef<HTMLSpanElement>(null);
  const lslBadgeRef = useRef<HTMLSpanElement>(null);
  const telemetryRef = useRef<FrameTelemetry>(DEFAULT_TELEMETRY);
  const lastDisplayedFpsRef = useRef(DEFAULT_TELEMETRY.fps);
  const lastDisplayedDropsRef = useRef(DEFAULT_TELEMETRY.droppedFrames);
  const logsBufferRef = useRef<string[]>([]);
  const lslBufferRef = useRef<Array<{ marker: string; ts: number }>>([]);
  const logsDirtyRef = useRef(false);
  const lslDirtyRef = useRef(false);

  const [status, setStatus] = useState<RunStatus>('idle');
  const [result, setResult] = useState<PeblRunResult | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [lslMarkers, setLslMarkers] = useState<Array<{ marker: string; ts: number }>>([]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const consoleOpenRef = useRef(false);
  consoleOpenRef.current = consoleOpen;
  const [runSeedKey, setRunSeedKey] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);

  const applyTelemetry = (t: FrameTelemetry) => {
    telemetryRef.current = t;
    if (t.fps !== lastDisplayedFpsRef.current) {
      lastDisplayedFpsRef.current = t.fps;
      if (fpsSpanRef.current) fpsSpanRef.current.textContent = `${t.fps} Hz`;
    }
    if (t.droppedFrames !== lastDisplayedDropsRef.current) {
      lastDisplayedDropsRef.current = t.droppedFrames;
      if (dropsSpanRef.current) dropsSpanRef.current.textContent = `${t.droppedFrames} drops`;
    }
  };

  const flushConsoleBuffers = () => {
    if (logsDirtyRef.current) {
      logsDirtyRef.current = false;
      setLogs(logsBufferRef.current.slice(-200));
    }
    if (lslDirtyRef.current) {
      lslDirtyRef.current = false;
      setLslMarkers(lslBufferRef.current.slice(-100));
    }
  };

  // Flush buffered console logs / LSL markers to React state ONLY while the console drawer is open (~4 Hz)
  useEffect(() => {
    if (!consoleOpen) return;
    logsDirtyRef.current = false;
    lslDirtyRef.current = false;
    setLogs(logsBufferRef.current.slice(-200));
    setLslMarkers(lslBufferRef.current.slice(-100));
    if (status !== 'running') return;
    const id = setInterval(flushConsoleBuffers, 250);
    return () => clearInterval(id);
  }, [consoleOpen, status]);

  // Keep Cache Storage asset version aligned with loaded catalog
  useEffect(() => {
    if (catalog?.upstreamCommit || catalog?.generatedAt) {
      setActiveAssetCacheVersion(catalog.upstreamCommit || catalog.generatedAt);
    }
  }, [catalog?.upstreamCommit, catalog?.generatedAt]);

  // Pre-warm PEBL manifest immediately on RunnerPage mount (critical for cold deep-links)
  useEffect(() => {
    const prewarmController = new AbortController();
    loadPeblManifest(prewarmController.signal).catch(() => {});
    return () => {
      prewarmController.abort();
    };
  }, []);

  // Unique session run identity ensures repeated identical tasks in a chain re-launch cleanly (H7)
  // Includes taskMeta?.id so deep-links launch as soon as the catalog arrives after mount.
  const sessionKey = `${studyId ?? 'solo'}:${chainName ?? 'none'}:${chainItem?.id ?? 'direct'}:${chainIndex}:${effectiveTaskId ?? ''}:${taskMeta?.id ?? ''}:${activeSubject}:${activeLang}:${chainItem?.param_variant ?? ''}:${videoWidth}x${videoHeight}:${runSeedKey}`;

  useEffect(() => {
    if (!effectiveTaskId || !taskMeta) return;
    let cancelled = false;
    const abortController = new AbortController();

    const launch = async () => {
      setStatus('loading');
      setResult(null);
      setSaveError(null);
      logsBufferRef.current = [];
      lslBufferRef.current = [];
      logsDirtyRef.current = false;
      lslDirtyRef.current = false;
      if (lslBadgeRef.current) {
        lslBadgeRef.current.classList.add('hidden');
        lslBadgeRef.current.textContent = '';
      }
      applyTelemetry(DEFAULT_TELEMETRY);
      if (consoleOpenRef.current) {
        setLogs([]);
        setLslMarkers([]);
      }

      let runtime: IPeblRuntime | null = null;
      try {
        const effectiveLang = chainItem?.language ?? activeLang;
        const bundle = await loadBatteryTaskBundle(taskMeta, effectiveLang, abortController.signal);
        if (cancelled || abortController.signal.aborted) return;

        // Precedence: task schema defaults overridden by activeTaskParams, URL params, or chain variant
        const activeTaskParams = useWorkspaceStore.getState().activeTaskParams;
        const hubConfig = useAppStore.getState().hubConfig;
        let paramOverrides: Record<string, string | number | boolean> = {
          ...(activeTaskParams[taskMeta.id] ?? {}),
          ...(overrideParams ?? {}),
        };
        if (chainItem?.param_variant && activeStudy) {
          const entry = activeStudy.tests.find((t) => t.test_name === taskMeta.id);
          const variant = entry?.variants.find((v) => v.id === chainItem.param_variant);
          if (variant) paramOverrides = { ...variant.values };
        }

        runtime = engineMode === 'wasm' ? new WasmPeblRuntime() : new TsPeblRuntime();
        runtimeRef.current = runtime;
        setStatus('running');
        requestAnimationFrame(() => canvasRef.current?.focus({ preventScroll: true }));

        const res = await runtime.run({
          entryScript: bundle.entryScript,
          entrySource: bundle.entrySource,
          libraries: bundle.libraries,
          taskFiles: bundle.taskFiles,
          subjectNum: activeSubject,
          language: effectiveLang,
          paramOverrides,
          videoWidth,
          videoHeight,
          allowNetwork: hubConfig.enabled,
          canvas: canvasRef.current,
          onPrint: (text) => {
            const buf = logsBufferRef.current;
            buf.push(text);
            if (buf.length > 260) logsBufferRef.current = buf.slice(-200);
            logsDirtyRef.current = true;
          },
          onError: (err) => {
            const buf = logsBufferRef.current;
            buf.push(`[ERROR] ${err.message}`);
            if (buf.length > 260) logsBufferRef.current = buf.slice(-200);
            logsDirtyRef.current = true;
          },
          onLslMarker: (marker, ts) => {
            const buf = lslBufferRef.current;
            buf.push({ marker, ts: Math.round(ts) });
            if (buf.length > 100) buf.shift();
            lslDirtyRef.current = true;
            if (lslBadgeRef.current) {
              lslBadgeRef.current.classList.remove('hidden');
              lslBadgeRef.current.textContent = String(buf.length);
            }
          },
          onTelemetry: applyTelemetry,
        });

        if (runtimeRef.current === runtime) {
          runtimeRef.current = null;
        }
        if (cancelled) return;
        applyTelemetry(res.telemetry);
        if (consoleOpenRef.current) flushConsoleBuffers();
        setResult(res);

        // Explicit terminal outcome (H5): aborted/error never silently look completed!
        if (res.exitCode === 130 || res.exitMessage === 'aborted') {
          setStatus('aborted');
          return;
        }
        if (res.error || res.exitCode !== 0) {
          setStatus('error');
          return;
        }

        // Transactional awaited persistence before marking completed!
        setStatus('saving');
        if (res.writtenFiles.length > 0) {
          const stored: StoredDataFile[] = res.writtenFiles.map((wf) => ({
            id: `${taskMeta.id}/${wf.path}/${Date.now().toString(36)}`,
            path: wf.path,
            sourceTask: taskMeta.id,
            subjectNum: activeSubject,
            content: wf.content,
            format: wf.path.endsWith('.csv') ? 'csv' : wf.path.endsWith('.json') ? 'json' : 'txt',
            updatedAt: wf.updatedAt,
            sizeBytes: new Blob([wf.content]).size,
          }));
          try {
            await saveDataFiles(stored);
            setSessionFiles((prev) => [
              ...prev,
              ...res.writtenFiles.map((wf) => ({ path: wf.path, content: wf.content })),
            ]);
          } catch (persistErr) {
            setSaveError((persistErr as Error).message || 'IndexedDB persistence failed');
            setStatus('save_failed');
            return;
          }
        }
        setStatus('completed');
      } catch (err) {
        if (runtime && runtimeRef.current === runtime) {
          runtimeRef.current = null;
        }
        if (cancelled || abortController.signal.aborted) return;
        const msg = (err as Error).message;
        logsBufferRef.current.push(`[FATAL] ${msg}`);
        logsDirtyRef.current = true;
        if (consoleOpenRef.current) flushConsoleBuffers();
        setResult({
          exitCode: 1,
          exitMessage: 'error',
          durationMs: 0,
          writtenFiles: [],
          telemetry: telemetryRef.current,
          output: '',
          error: msg,
        });
        setStatus('error');
      }
    };

    launch();
    return () => {
      cancelled = true;
      abortController.abort();
      runtimeRef.current?.stop();
      runtimeRef.current = null;
    };
  }, [sessionKey]);

  // Exact RT column selection (H4): prioritize `rt`/`rt_ms`/`reaction_time` and exclude `time0`/`abstime`/`trialtime`!
  const rtSeries = useMemo(() => {
    if (!result) return null;
    const csvFile = result.writtenFiles.find(
      (f) => f.path.endsWith('.csv') && !f.path.includes('log'),
    );
    if (!csvFile) return null;
    const parsed = parseCsvText(csvFile.content);
    const stats = computeColumnStats(parsed);
    const exactRt = stats.find((s) => /^(rt|rt_ms|reaction_?time|resp_?time)$/i.test(s.name));
    const fallbackRt = stats.find(
      (s) => /rt/i.test(s.name) && !/(start|abs|trial|sum|fix|iti|isi|timestamp|time0)/i.test(s.name),
    );
    return { col: exactRt ?? fallbackRt ?? null, csvFile, parsed };
  }, [result]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      stageRef.current?.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const handleScaleComplete = async (sub: ScaleSubmission) => {
    const csv = formatSubmissionAsCsv(sub);
    try {
      await saveDataFiles([
        {
          id: `scale/${sub.scaleCode}/${sub.id}.csv`,
          path: `data/${sub.scaleCode}-${sub.subjectNum}.csv`,
          sourceTask: `scale:${sub.scaleCode}`,
          subjectNum: sub.subjectNum,
          content: csv,
          format: 'csv',
          updatedAt: Date.now(),
          sizeBytes: new Blob([csv]).size,
        },
      ]);
      setSessionFiles((prev) => [
        ...prev,
        { path: `data/${sub.scaleCode}-${sub.subjectNum}.csv`, content: csv },
      ]);
    } catch (err) {
      setChainConsentError(`Failed to persist questionnaire response: ${(err as Error).message}`);
      return;
    }
    if (activeChain) {
      setChainIndex((i) => i + 1);
    }
  };

  // Resolve consent / scale strictly against study-local scales first, then workspace scales — NEVER silently fall back to scales[0]!
  const resolveExactScale = (code: string | undefined) => {
    if (!code) return null;
    const fromStudy = activeStudy?.scales?.find((s) => s.definition.scale_info.code === code);
    if (fromStudy) return fromStudy;
    return scales.find((s) => s.definition.scale_info.code === code) ?? null;
  };

  // Blocked missing study/chain guard
  if (studyId && chainName && !activeChain) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] p-6 text-[var(--ink)]">
        <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center">
          <WarningCircle size={32} className="mx-auto text-[var(--warn)]" weight="fill" />
          <h1 className="mt-4 text-lg font-semibold">Study Chain Not Found</h1>
          <p className="mt-2 text-sm text-[var(--ink-muted)]">
            Chain links reference studies stored in this browser profile. Import the study `.zip` snapshot first or launch from Studies & Chains.
          </p>
          <button
            type="button"
            onClick={() => navigate({ page: 'studies' })}
            className="btn-press mt-6 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
          >
            Go to Studies
          </button>
        </div>
      </div>
    );
  }

  if (activeChain && (chainDeclined || chainConsentError)) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] p-6 text-[var(--ink)]">
        <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center">
          <WarningCircle size={32} className="mx-auto text-[var(--warn)]" weight="fill" />
          <h1 className="mt-4 text-lg font-semibold">
            {chainConsentError ? 'Session Blocked' : 'Session Ended'}
          </h1>
          <p className="mt-2 text-sm text-[var(--ink-muted)]">
            {chainConsentError ??
              'Consent was declined. No experimental tasks were started and no session data was uploaded.'}
          </p>
          <button
            type="button"
            onClick={() => navigate({ page: 'battery' })}
            className="btn-press mt-6 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
          >
            Exit Session
          </button>
        </div>
      </div>
    );
  }

  if (activeChain && chainItem && chainItem.item_type !== 'test') {
    if (chainItem.item_type === 'instruction' || chainItem.item_type === 'completion') {
      const isDone = chainItem.item_type === 'completion';
      return (
        <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] p-6 text-[var(--ink)]">
          <div className="w-full max-w-xl rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
              Step {chainIndex + 1} of {activeChain.items.length} · {activeStudy?.study_name}
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">{chainItem.title}</h1>
            <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-[var(--ink-muted)]">
              {chainItem.content}
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              {isDone ? (
                <>
                  {sessionFiles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const combined = sessionFiles
                          .map((f) => `# ${f.path}\n${f.content}`)
                          .join('\n\n');
                        downloadTextFile(`session-${activeSubject}.txt`, combined);
                      }}
                      className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--ink)]"
                    >
                      <DownloadSimple size={15} />
                      Download My Session Copy
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate({ page: 'battery' })}
                    className="btn-press rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
                  >
                    Finish
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setChainIndex((i) => i + 1)}
                  className="btn-press flex items-center gap-2 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
                >
                  Continue
                  <ArrowRight size={15} />
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (chainItem.item_type === 'consent') {
      const targetScale = resolveExactScale(chainItem.scale_code);
      // Support explicit inline consent content OR require exact matching scale_code!
      if (!targetScale && chainItem.content?.trim()) {
        return (
          <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] p-6 text-[var(--ink)]">
            <div className="w-full max-w-xl rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--ink-muted)]">
                Step {chainIndex + 1} of {activeChain.items.length} · Informed Consent
              </div>
              <h1 className="mt-2 text-xl font-semibold">{chainItem.title}</h1>
              <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-[var(--ink)]">
                {chainItem.content}
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  onClick={() =>
                    handleScaleComplete({
                      id: `inline-consent-${Date.now().toString(36)}`,
                      scaleCode: 'inline-consent',
                      scaleName: chainItem.title,
                      subjectNum: activeSubject,
                      language: chainItem.language ?? activeLang,
                      completedAt: new Date().toISOString(),
                      durationMs: 0,
                      declined: false,
                      responses: { consent: true },
                      scores: { dimensions: {}, itemScores: {}, computed: {}, totalSum: 0, totalMean: 0 },
                    })
                  }
                  className="btn-press flex-1 rounded-md bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--accent-ink)]"
                >
                  I Consent & Continue
                </button>
                <button
                  type="button"
                  onClick={() => setChainDeclined(true)}
                  className="btn-press rounded-md border border-[var(--border)] px-4 py-2.5 text-sm font-medium text-[var(--ink-muted)] hover:border-[var(--err)] hover:text-[var(--err)]"
                >
                  Decline & Exit Session
                </button>
              </div>
            </div>
          </div>
        );
      }

      if (!targetScale) {
        return (
          <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] p-6 text-[var(--ink)]">
            <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center">
              <WarningCircle size={32} className="mx-auto text-[var(--err)]" weight="fill" />
              <h1 className="mt-4 text-lg font-semibold">Consent Definition Missing</h1>
              <p className="mt-2 text-sm text-[var(--ink-muted)]">
                Required consent scale <code className="font-mono">{chainItem.scale_code || '(none)'}</code> is not available. Session cannot proceed without valid consent.
              </p>
              <button
                type="button"
                onClick={() => navigate({ page: 'studies' })}
                className="btn-press mt-6 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
              >
                Return to Studies
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-[100dvh] bg-[var(--bg)] py-8 text-[var(--ink)]">
          <ScaleRunnerView
            key={`${chainItem.id}-${chainIndex}-${targetScale.definition.scale_info.code}`}
            scale={targetScale}
            subjectNum={activeSubject}
            language={chainItem.language ?? activeLang}
            chainMode
            onComplete={handleScaleComplete}
            onDecline={() => setChainDeclined(true)}
          />
        </div>
      );
    }

    if (chainItem.item_type === 'scale') {
      const targetScale = resolveExactScale(chainItem.scale_code);
      if (!targetScale) {
        return (
          <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] p-6 text-[var(--ink)]">
            <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center">
              <WarningCircle size={32} className="mx-auto text-[var(--err)]" weight="fill" />
              <h1 className="mt-4 text-lg font-semibold">Scale Not Found</h1>
              <p className="mt-2 text-sm text-[var(--ink-muted)]">
                Scale <code className="font-mono">{chainItem.scale_code || '(none)'}</code> could not be loaded.
              </p>
              <button
                type="button"
                onClick={() => navigate({ page: 'studies' })}
                className="btn-press mt-6 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
              >
                Return to Studies
              </button>
            </div>
          </div>
        );
      }
      return (
        <div className="min-h-[100dvh] bg-[var(--bg)] py-8 text-[var(--ink)]">
          <ScaleRunnerView
            key={`${chainItem.id}-${chainIndex}-${targetScale.definition.scale_info.code}`}
            scale={targetScale}
            subjectNum={activeSubject}
            language={chainItem.language ?? activeLang}
            chainMode
            onComplete={handleScaleComplete}
            onDecline={() => setChainDeclined(true)}
          />
        </div>
      );
    }
  }

  const showOverlay =
    status === 'completed' || status === 'aborted' || status === 'error' || status === 'save_failed';

  return (
    <div ref={stageRef} className="relative flex h-[100dvh] w-full flex-col bg-[#0b0d10] text-[#f2f4f8]">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/10 bg-[#12151b]/95 px-3 text-xs">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              runtimeRef.current?.stop();
              navigate(activeChain ? { page: 'studies' } : { page: 'battery' });
            }}
            className="btn-press flex items-center gap-1 rounded px-2 py-1 text-white/75 hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft size={14} />
            <span>Exit</span>
          </button>
          <span className="h-3.5 w-px bg-white/15" />
          <span
            title={`Status: ${status}`}
            className={`status-dot ${
              status === 'running'
                ? 'bg-emerald-400'
                : status === 'saving' || status === 'loading' || status === 'aborted'
                  ? 'bg-amber-400'
                  : status === 'error' || status === 'save_failed'
                    ? 'bg-red-400'
                    : status === 'completed'
                      ? 'bg-emerald-400'
                      : 'bg-white/35'
            }`}
          />
          <span className="font-medium text-white">{taskMeta?.name ?? effectiveTaskId ?? 'Runner'}</span>
          <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-white/80">
            SUB {activeSubject}
          </span>
          {activeChain && (
            <span className="rounded bg-[#4b8bff]/20 px-1.5 py-0.5 font-mono text-[10px] text-[#8ab4ff]">
              Step {chainIndex + 1}/{activeChain.items.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-white/70">
          <span className="hidden items-center gap-1 text-white/45 lg:inline-flex">
            <kbd className="!border-white/15 !bg-white/10 !text-white/75 !shadow-none">Shift+Esc</kbd>
            <span>to stop</span>
          </span>
          <select
            value={`${videoWidth}x${videoHeight}`}
            onChange={(e) => {
              const [w, h] = e.target.value.split('x').map(Number);
              if (w && h) setResolution(w, h);
            }}
            aria-label="Logical experiment resolution"
            title="Logical PEBL screen resolution (restarts task)"
            className="hidden rounded border border-white/15 bg-white/10 px-1.5 py-0.5 font-mono text-[10.5px] text-white/85 outline-none hover:bg-white/15 sm:inline-block"
          >
            <option value="1920x1080" className="bg-[#15181d] text-white">1920×1080</option>
            <option value="1600x1000" className="bg-[#15181d] text-white">1600×1000</option>
            <option value="1440x900" className="bg-[#15181d] text-white">1440×900</option>
            <option value="1280x800" className="bg-[#15181d] text-white">1280×800</option>
            <option value="1024x768" className="bg-[#15181d] text-white">1024×768</option>
            <option value="800x600" className="bg-[#15181d] text-white">800×600</option>
          </select>
          <span ref={fpsSpanRef} className="hidden sm:inline">{DEFAULT_TELEMETRY.fps} Hz</span>
          <span className="hidden sm:inline">·</span>
          <span ref={dropsSpanRef} className="hidden sm:inline">{DEFAULT_TELEMETRY.droppedFrames} drops</span>
          <span className="hidden sm:inline">·</span>
          <ElapsedTimer running={status === 'running'} resetKey={sessionKey} />

          <button
            type="button"
            onClick={() => setConsoleOpen((v) => !v)}
            className={`btn-press ml-1 inline-flex items-center gap-1 rounded px-1.5 py-1 hover:bg-white/10 ${
              consoleOpen ? 'bg-white/15 text-white' : 'text-white/70'
            }`}
            aria-label="Toggle console drawer"
          >
            <TerminalWindow size={14} />
            <span
              ref={lslBadgeRef}
              className="hidden rounded bg-[#4b8bff]/25 px-1 font-mono text-[9.5px] tabular-nums text-[#8ab4ff]"
            />
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="btn-press rounded p-1.5 text-white/70 hover:bg-white/10 hover:text-white"
            aria-label="Toggle fullscreen"
          >
            <CornersOut size={14} />
          </button>

          {status === 'running' && (
            <button
              type="button"
              onClick={() => runtimeRef.current?.stop()}
              className="btn-press flex items-center gap-1 rounded bg-red-500/20 px-2 py-1 text-red-300 hover:bg-red-500/30"
            >
              <Stop size={12} weight="fill" />
              Stop
            </button>
          )}
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2 sm:p-4">
        <canvas
          ref={canvasRef}
          tabIndex={0}
          className="max-h-full max-w-full rounded border border-white/10 bg-black outline-none"
          style={{ aspectRatio: `${videoWidth} / ${videoHeight}` }}
        />

        {(status === 'loading' || status === 'saving' || (status === 'idle' && Boolean(effectiveTaskId) && !taskMeta)) && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#0b0d10]/80">
            <div className="rounded-lg border border-white/10 bg-[#15181d] px-5 py-3 text-sm text-white/85">
              {status === 'saving'
                ? 'Saving session data...'
                : 'Loading PEBL runtime and task assets...'}
            </div>
          </div>
        )}

        {consoleOpen && (
          <div className="absolute right-3 top-3 bottom-3 z-20 flex w-80 flex-col rounded-lg border border-white/15 bg-[#12151b]/95 font-mono text-[11px] backdrop-blur">
            <div className="flex items-center justify-between border-b border-white/10 px-3 py-2 text-white/80">
              <span>Runtime Console & LSL</span>
              <span className="text-[10px] text-white/50">{logs.length} lines</span>
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto p-3 text-white/75">
              {logs.length === 0 ? (
                <div className="text-white/40">No console output yet.</div>
              ) : (
                logs.map((line, i) => (
                  <div key={i} className="whitespace-pre-wrap break-words">
                    {line}
                  </div>
                ))
              )}
            </div>
            {lslMarkers.length > 0 && (
              <div className="max-h-36 overflow-y-auto border-t border-white/10 p-2">
                <div className="mb-1 text-[10px] uppercase tracking-wider text-[#8ab4ff]">
                  LSL Markers ({lslMarkers.length})
                </div>
                {lslMarkers.slice(-12).map((m, i) => (
                  <div key={i} className="flex justify-between text-[10px] text-white/70">
                    <span className="truncate">{m.marker}</span>
                    <span className="tabular-nums text-white/45">{m.ts}ms</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {showOverlay && result && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0b0d10]/85 p-4 backdrop-blur-sm">
            <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--ink)]">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold tracking-tight">
                    {status === 'completed'
                      ? 'Session Complete'
                      : status === 'aborted'
                        ? 'Session Aborted'
                        : status === 'save_failed'
                          ? 'Data Save Failed'
                          : 'Execution Stopped with Error'}
                  </h2>
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    {taskMeta?.name} · Subject <span className="font-mono">{activeSubject}</span> ·{' '}
                    <span className="font-mono tabular-nums">{(result.durationMs / 1000).toFixed(1)}s</span>
                  </p>
                </div>
                <div className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                  {result.telemetry.fps} Hz · {result.telemetry.droppedFrames} drops
                </div>
              </div>

              {(result.error || saveError) && (
                <div className="mt-4 rounded-lg border border-[var(--err)]/30 bg-[var(--err-soft)] p-3 font-mono text-xs text-[var(--err)]">
                  {saveError ?? result.error}
                </div>
              )}

              {status === 'aborted' && (
                <div className="mt-4 rounded-lg border border-[var(--warn)]/30 bg-[var(--warn-soft)] p-3 text-xs text-[var(--warn)]">
                  This run was aborted before completion. Partial outputs were not saved as a completed session.
                </div>
              )}

              {status === 'completed' && rtSeries?.col && (
                <div className="mt-5 space-y-3">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {[
                      { k: `Mean (${rtSeries.col.name})`, v: `${rtSeries.col.mean} ms` },
                      { k: 'Median', v: `${rtSeries.col.median} ms` },
                      { k: 'SD', v: `${rtSeries.col.sd} ms` },
                      { k: 'Trials', v: String(rtSeries.col.count) },
                    ].map((s) => (
                      <div
                        key={s.k}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3"
                      >
                        <div className="truncate text-[11px] text-[var(--ink-muted)]">{s.k}</div>
                        <div className="mt-0.5 font-mono text-base font-semibold tabular-nums">
                          {s.v}
                        </div>
                      </div>
                    ))}
                  </div>
                  <RtHistogram values={rtSeries.col.values} label={`Distribution: ${rtSeries.col.name} (ms)`} />
                </div>
              )}

              {result.writtenFiles.length > 0 && status === 'completed' && (
                <div className="mt-5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    Saved Data Files ({result.writtenFiles.length})
                  </div>
                  <div className="mt-2 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
                    {result.writtenFiles.map((wf) => (
                      <div key={wf.path} className="flex items-center justify-between px-3 py-2 text-xs">
                        <span className="truncate font-mono">{wf.path}</span>
                        <button
                          type="button"
                          onClick={() => downloadTextFile(wf.path.split('/').pop() ?? 'data.csv', wf.content)}
                          className="btn-press flex items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[11px] font-medium hover:border-[var(--border-strong)]"
                        >
                          <DownloadSimple size={12} />
                          Download
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4">
                {status === 'completed' && activeChain && chainIndex < activeChain.items.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setChainIndex((i) => i + 1)}
                    className="btn-press flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
                  >
                    Next Step in Chain
                    <ArrowRight size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setRunSeedKey((k) => k + 1)}
                    className="btn-press flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)]"
                  >
                    <Play size={14} weight="fill" />
                    Run Again
                  </button>
                )}

                {!activeChain && (
                  <button
                    type="button"
                    onClick={() => navigate({ page: 'data' })}
                    className="btn-press rounded-md border border-[var(--border)] px-3.5 py-2 text-xs font-medium hover:border-[var(--border-strong)]"
                  >
                    Open Data Workbench
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => navigate(activeChain ? { page: 'studies' } : { page: 'battery' })}
                  className="btn-press ml-auto rounded-md border border-[var(--border)] px-3.5 py-2 text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)]"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
