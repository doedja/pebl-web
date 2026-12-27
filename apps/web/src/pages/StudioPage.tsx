import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle,
  FloppyDisk,
  Play,
  Stop,
  WarningCircle,
} from '../components/Icons';
import type {
  BuiltinMeta,
  DebuggerSnapshot,
  PeblDiagnostic,
  TsPeblRuntime,
} from '@pebl-web/engine';
import { PeblCodeEditor, type PeblCodeEditorHandle } from '../components/PeblCodeEditor';
import { STUDIO_TEMPLATES } from '../lib/studioTemplates';
import type { LoadedTaskBundle } from '../lib/taskLoader';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { BatteryTaskMeta } from '../types/catalog';

interface StudioPageProps {
  initialTaskId?: string;
}

export function StudioPage({ initialTaskId }: StudioPageProps) {
  const catalog = useCatalogStore((s) => s.catalog);
  const scripts = useWorkspaceStore((s) => s.scripts);

  const [scriptName, setScriptName] = useState('mini-srt.pbl');
  const [editorDoc, setEditorDoc] = useState(() => ({
    value: STUDIO_TEMPLATES[0].code,
    version: 0,
  }));
  const [loadedTaskFiles, setLoadedTaskFiles] = useState<LoadedTaskBundle['taskFiles']>([]);
  const [sourceTaskMeta, setSourceTaskMeta] = useState<BatteryTaskMeta | null>(null);
  const [diagnostics, setDiagnostics] = useState<PeblDiagnostic[]>([]);
  const [knownFns, setKnownFns] = useState<string[] | undefined>(undefined);
  const [builtinRef, setBuiltinRef] = useState<BuiltinMeta[] | null>(null);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [snapshot, setSnapshot] = useState<DebuggerSnapshot | null>(null);
  const [sideTab, setSideTab] = useState<'console' | 'vars' | 'ref'>('console');
  const [refQuery, setRefQuery] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  const editorRef = useRef<PeblCodeEditorHandle | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<TsPeblRuntime | null>(null);
  const mountedRef = useRef(true);
  const knownFnsRequestedRef = useRef(false);
  const builtinRefRequestedRef = useRef(false);

  // Stop any active Studio runtime immediately on page unmount to prevent background RAF/timer/listener leaks
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runtimeRef.current?.stop();
      runtimeRef.current = null;
    };
  }, []);

  const loadEditorSource = useCallback((nextValue: string) => {
    setEditorDoc((prev) => ({ value: nextValue, version: prev.version + 1 }));
  }, []);

  const ensureBuiltinRef = useCallback(() => {
    if (builtinRefRequestedRef.current) return;
    builtinRefRequestedRef.current = true;
    void import('@pebl-web/engine')
      .then(({ BUILTIN_REGISTRY }) => {
        setBuiltinRef(BUILTIN_REGISTRY);
      })
      .catch(() => {
        builtinRefRequestedRef.current = false;
      });
  }, []);

  // Lazily build known functions list only when user edits, opens Function Ref, or runs a script
  const ensureKnownFns = useCallback(() => {
    if (knownFnsRequestedRef.current) return;
    knownFnsRequestedRef.current = true;
    void Promise.all([import('@pebl-web/engine'), import('../lib/taskLoader')])
      .then(async ([{ BUILTIN_REGISTRY }, { loadAutoloadLibraries }]) => {
        setBuiltinRef((prev) => prev ?? BUILTIN_REGISTRY);
        const names = BUILTIN_REGISTRY.map((b) => b.name.toUpperCase());
        try {
          const libs = await loadAutoloadLibraries();
          for (const lib of libs) {
            const matches = lib.source.matchAll(/^\s*define\s+([A-Za-z][A-Za-z0-9_]*)\s*\(/gim);
            for (const m of matches) names.push(m[1].toUpperCase());
          }
        } catch {
          // Fall back to built-in names if libraries fail to load
        }
        if (mountedRef.current) {
          setKnownFns(Array.from(new Set(names)));
        }
      })
      .catch(() => {
        knownFnsRequestedRef.current = false;
      });
  }, []);

  // Load Function Ref registry lazily when user opens the Ref tab
  useEffect(() => {
    if (sideTab === 'ref') {
      ensureBuiltinRef();
    }
  }, [sideTab, ensureBuiltinRef]);

  // Load initial battery task entry script only (1 request instead of 43+!)
  // Supporting task files are fetched lazily on Run Script.
  useEffect(() => {
    if (!initialTaskId || !catalog) return;
    const meta = catalog.tasks.find((t) => t.id === initialTaskId);
    if (!meta) return;
    const ac = new AbortController();
    void import('../lib/taskLoader')
      .then(({ loadTaskEntrySource }) => loadTaskEntrySource(meta, ac.signal))
      .then((entry) => {
        if (ac.signal.aborted || !mountedRef.current) return;
        setScriptName(entry.entryScript);
        loadEditorSource(entry.entrySource);
        setSourceTaskMeta(meta);
        setLoadedTaskFiles([]);
      })
      .catch(() => {});
    return () => ac.abort();
  }, [initialTaskId, catalog, loadEditorSource]);

  const filteredRef = useMemo(() => {
    if (!builtinRef) return [];
    const q = refQuery.trim().toLowerCase();
    return builtinRef.filter((b) =>
      !q ? true : `${b.name} ${b.category} ${b.doc}`.toLowerCase().includes(q),
    );
  }, [builtinRef, refQuery]);

  const handleRun = async () => {
    if (running) {
      runtimeRef.current?.stop();
      setRunning(false);
      return;
    }
    ensureKnownFns();
    setRunning(true);
    setLogs([]);
    setSnapshot(null);
    setSideTab('console');
    let rt: TsPeblRuntime | null = null;
    try {
      const currentCode = editorRef.current?.getValue() ?? editorDoc.value;
      const { subjectNum, language, hubConfig } = useAppStore.getState();
      const [
        { TsPeblRuntime: RuntimeCtor },
        { loadBatteryTaskBundle, loadInlineScriptBundle },
      ] = await Promise.all([
        import('@pebl-web/engine'),
        import('../lib/taskLoader'),
      ]);
      const bundle = sourceTaskMeta
        ? await loadBatteryTaskBundle(sourceTaskMeta, language).then((b) => {
            if (mountedRef.current) setLoadedTaskFiles(b.taskFiles);
            return { ...b, entryScript: scriptName, entrySource: currentCode };
          })
        : await loadInlineScriptBundle(scriptName, currentCode, loadedTaskFiles, language);
      if (!mountedRef.current) return;
      rt = new RuntimeCtor();
      runtimeRef.current = rt;
      requestAnimationFrame(() => canvasRef.current?.focus({ preventScroll: true }));

      const res = await rt.run({
        entryScript: bundle.entryScript,
        entrySource: bundle.entrySource,
        libraries: bundle.libraries,
        taskFiles: bundle.taskFiles,
        subjectNum,
        language,
        allowNetwork: hubConfig.enabled,
        videoWidth: 960,
        videoHeight: 600,
        canvas: canvasRef.current,
        onPrint: (txt) => {
          if (mountedRef.current) setLogs((prev) => [...prev.slice(-199), txt]);
        },
        onError: (err) => {
          if (mountedRef.current) setLogs((prev) => [...prev.slice(-199), `[ERROR] ${err.message}`]);
        },
        onVariableSnapshot: (snap) => {
          if (mountedRef.current) setSnapshot(snap);
        },
      });

      if (!mountedRef.current) return;

      if (res.writtenFiles.length > 0 && res.exitCode !== 130 && res.exitMessage !== 'aborted') {
        await useWorkspaceStore.getState().saveDataFiles(
          res.writtenFiles.map((wf) => ({
            id: `studio/${wf.path}/${Date.now().toString(36)}`,
            path: wf.path,
            sourceTask: `studio:${scriptName}`,
            subjectNum,
            content: wf.content,
            format: wf.path.endsWith('.csv') ? 'csv' : 'txt',
            updatedAt: wf.updatedAt,
            sizeBytes: new Blob([wf.content]).size,
          })),
        );
        if (mountedRef.current) {
          setLogs((prev) => [...prev, `[Saved ${res.writtenFiles.length} file(s) to Data Workbench]`]);
        }
      }
      if (res.error && mountedRef.current) setLogs((prev) => [...prev, `[STOP] ${res.error}`]);
    } catch (err) {
      if (mountedRef.current) setLogs((prev) => [...prev, `[FATAL] ${(err as Error).message}`]);
    } finally {
      if (rt && runtimeRef.current === rt) {
        runtimeRef.current = null;
      }
      if (mountedRef.current) setRunning(false);
    }
  };

  const handleSave = async () => {
    const currentCode = editorRef.current?.getValue() ?? editorDoc.value;
    await useWorkspaceStore.getState().saveScript({
      id: `script-${scriptName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: scriptName,
      description: 'Saved from PEBL Code Studio',
      code: currentCode,
      updatedAt: Date.now(),
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1600);
  };

  // Cmd+Enter / Ctrl+Enter runs or stops the active script
  const handleRunRef = useRef(handleRun);
  handleRunRef.current = handleRun;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleRunRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const errCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warnCount = diagnostics.filter((d) => d.severity === 'warning').length;

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={scriptName}
            onChange={(e) => setScriptName(e.target.value)}
            aria-label="Script filename"
            className="w-40 rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 font-mono text-xs text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />

          <select
            defaultValue=""
            onChange={(e) => {
              const val = e.target.value;
              if (!val) return;
              const tpl = STUDIO_TEMPLATES.find((t) => t.id === val);
              if (tpl) {
                setScriptName(`${tpl.id}.pbl`);
                loadEditorSource(tpl.code);
                setSourceTaskMeta(null);
                setLoadedTaskFiles([]);
              }
              const saved = scripts.find((s) => s.id === val);
              if (saved) {
                setScriptName(saved.name);
                loadEditorSource(saved.code);
                setSourceTaskMeta(null);
                setLoadedTaskFiles([]);
              }
              e.target.value = '';
            }}
            aria-label="Load template or saved script"
            className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--ink)]"
          >
            <option value="">Templates & Saved...</option>
            <optgroup label="Starter Templates">
              {STUDIO_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </optgroup>
            {scripts.length > 0 && (
              <optgroup label="Saved Scripts">
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <select
            defaultValue=""
            onChange={async (e) => {
              const id = e.target.value;
              e.target.value = '';
              const meta = catalog?.tasks.find((t) => t.id === id);
              if (!meta) return;
              const { loadTaskEntrySource } = await import('../lib/taskLoader');
              const entry = await loadTaskEntrySource(meta);
              if (!mountedRef.current) return;
              setScriptName(entry.entryScript);
              loadEditorSource(entry.entrySource);
              setSourceTaskMeta(meta);
              setLoadedTaskFiles([]);
            }}
            aria-label="Load upstream battery script"
            className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--ink)]"
          >
            <option value="">Load Battery Script...</option>
            {(catalog?.tasks ?? []).slice(0, 60).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.id})
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          {loadedTaskFiles.length > 0 && (
            <span className="hidden rounded-[5px] border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)] sm:inline-block">
              {loadedTaskFiles.length} task assets
            </span>
          )}
          <div className="flex items-center gap-1.5 font-mono text-[11px]">
            {errCount === 0 ? (
              <span className="flex items-center gap-1 text-[var(--ok)]">
                <CheckCircle size={13} weight="fill" />
                Valid{warnCount > 0 ? ` (${warnCount} warn)` : ''}
              </span>
            ) : (
              <span className="flex items-center gap-1 text-[var(--err)]">
                <WarningCircle size={13} weight="fill" />
                {errCount} err
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleSave}
            className="btn-press flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
          >
            <FloppyDisk size={14} />
            {savedNotice ? 'Saved' : 'Save'}
          </button>

          <button
            type="button"
            onClick={handleRun}
            className={`btn-press flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${
              running
                ? 'bg-[var(--err)] text-white'
                : 'bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
            }`}
          >
            {running ? <Stop size={13} weight="fill" /> : <Play size={13} weight="fill" />}
            <span>{running ? 'Stop' : 'Run Script'}</span>
            <kbd className={`hidden sm:inline-flex ${running ? '!border-white/25 !bg-white/15 !text-white !shadow-none' : '!border-current/25 !bg-black/15 !text-current !shadow-none'}`}>
              ⌘↵
            </kbd>
          </button>
        </div>
      </div>

      {/* Split Pane */}
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
        {/* Editor Pane */}
        <div className="flex min-h-[280px] flex-col border-b border-[var(--border)] lg:col-span-7 lg:border-b-0 lg:border-r">
          <div className="min-h-0 flex-1 overflow-auto">
            <PeblCodeEditor
              initialValue={editorDoc.value}
              docVersion={editorDoc.version}
              editorRef={editorRef}
              knownFunctions={knownFns}
              onDiagnostics={setDiagnostics}
              onFirstEdit={ensureKnownFns}
            />
          </div>
          {diagnostics.length > 0 && (
            <div className="max-h-28 overflow-y-auto border-t border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 font-mono text-[11px]">
              {diagnostics.slice(0, 6).map((d, i) => (
                <div
                  key={i}
                  className={d.severity === 'error' ? 'text-[var(--err)]' : 'text-[var(--warn)]'}
                >
                  [{d.severity.toUpperCase()} L{d.line}] {d.message}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Live Stage + Inspector Pane */}
        <div className="flex min-h-0 flex-col lg:col-span-5">
          <div className="flex items-center justify-center bg-[#0b0d10] p-3">
            <canvas
              ref={canvasRef}
              tabIndex={0}
              className="aspect-[16/10] w-full max-w-full rounded border border-white/10 bg-black outline-none"
            />
          </div>

          <div className="flex border-y border-[var(--border)] bg-[var(--surface)] px-2 text-xs">
            {(
              [
                ['console', 'Console'],
                ['vars', 'Variables'],
                ['ref', 'Function Ref'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSideTab(id)}
                className={`border-b-2 px-3 py-2 font-medium transition-colors ${
                  sideTab === id
                    ? 'border-[var(--accent)] text-[var(--accent)]'
                    : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {id === 'ref' && <BookOpen size={12} className="mr-1 inline" />}
                {label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--surface)] p-3 font-mono text-xs">
            {sideTab === 'console' && (
              logs.length === 0 ? (
                <div className="text-[var(--ink-muted)]">
                  Click Run Script to execute live in the browser canvas above.
                </div>
              ) : (
                <div className="space-y-1 text-[var(--ink)]">
                  {logs.map((line, i) => (
                    <div key={i} className="whitespace-pre-wrap break-words">
                      {line}
                    </div>
                  ))}
                </div>
              )
            )}

            {sideTab === 'vars' && (
              snapshot ? (
                <div className="space-y-3">
                  <div>
                    <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                      Globals ({Object.keys(snapshot.globals).length})
                    </div>
                    <div className="divide-y divide-[var(--border)] rounded border border-[var(--border)]">
                      {Object.entries(snapshot.globals).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2 px-2 py-1 text-[11px]">
                          <span className="font-semibold text-[var(--accent)]">{k}</span>
                          <span className="truncate text-[var(--ink-muted)]">{v}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-[var(--ink-muted)]">Run a script to inspect final global variables.</div>
              )
            )}

            {sideTab === 'ref' && (
              <div className="space-y-2">
                <input
                  type="text"
                  value={refQuery}
                  onChange={(e) => setRefQuery(e.target.value)}
                  placeholder="Filter 288 built-in functions..."
                  className="w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
                />
                {!builtinRef ? (
                  <div className="py-6 text-center text-[var(--ink-muted)]">
                    Loading built-in function reference...
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)] rounded border border-[var(--border)]">
                    {filteredRef.slice(0, 60).map((b) => (
                      <div key={b.name} className="p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--ink)]">{b.signature}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] uppercase ${
                              b.status === 'implemented'
                                ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                                : 'bg-[var(--warn-soft)] text-[var(--warn)]'
                            }`}
                          >
                            {b.status}
                          </span>
                        </div>
                        <p className="mt-0.5 font-sans text-[11px] text-[var(--ink-muted)]">{b.doc}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
