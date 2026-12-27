import { useEffect, useState } from 'react';
import {
  ArrowCounterClockwise,
  Check,
  Code,
  Copy,
  Play,
  Sliders,
  X,
} from './Icons';
import type { BatteryTaskMeta } from '../types/catalog';
import { encodeParamsQuery, useAppStore } from '../store/useAppStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface TaskInspectorDrawerProps {
  task: BatteryTaskMeta | null;
  onClose: () => void;
}

function TaskInspectorDrawerContent({
  current,
  isOpen,
  visible,
  onClose,
}: {
  current: BatteryTaskMeta;
  isOpen: boolean;
  visible: boolean;
  onClose: () => void;
}) {
  const defaultLanguage = useAppStore((s) => s.language);
  const savedOverrides = useWorkspaceStore((s) => s.activeTaskParams[current.id]);

  const [selectedLang, setSelectedLang] = useState(
    () => (current.languages.includes(defaultLanguage) ? defaultLanguage : current.languages[0] ?? 'en'),
  );
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [tab, setTab] = useState<'params' | 'overview'>(
    () => (current.params.length > 0 ? 'params' : 'overview'),
  );

  useEffect(() => {
    setSelectedLang(
      current.languages.includes(defaultLanguage) ? defaultLanguage : current.languages[0] ?? 'en',
    );
    setTab(current.params.length > 0 ? 'params' : 'overview');
  }, [current, defaultLanguage]);

  // Escape closes the inspector drawer
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const modifiedCount = current.params.filter(
    (p) => savedOverrides && p.name in savedOverrides && savedOverrides[p.name] !== p.defaultValue,
  ).length;

  const mergedParams: Record<string, string | number | boolean> = {};
  for (const p of current.params) mergedParams[p.name] = p.defaultValue;
  if (savedOverrides) Object.assign(mergedParams, savedOverrides);

  const updateParam = (name: string, val: string | number | boolean) => {
    useWorkspaceStore.getState().setTaskParams(current.id, { ...mergedParams, [name]: val });
  };

  const copyShareUrl = async () => {
    const { subjectNum } = useAppStore.getState();
    const encoded =
      savedOverrides && Object.keys(savedOverrides).length > 0 ? encodeParamsQuery(savedOverrides) : '';
    const url = `${window.location.origin}${window.location.pathname}#/run/${encodeURIComponent(current.id)}?sub=${encodeURIComponent(subjectNum)}&lang=${encodeURIComponent(selectedLang)}${encoded ? `&params=${encoded}` : ''}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    setTimeout(() => setCopyState('idle'), 2000);
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        className={`fixed inset-0 bg-black/32 backdrop-blur-[1px] transition-opacity duration-150 ease-[var(--ease-out)] motion-reduce:transition-none ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`${current.name} inspector`}
        className={`relative z-10 flex h-full w-full max-w-lg flex-col border-l border-[var(--border-strong)] bg-[var(--surface)] shadow-[-12px_0_40px_oklch(0_0_0_/_0.14)] transition-transform duration-200 ease-[var(--ease-out)] motion-reduce:transition-none ${
          visible ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-6 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-semibold tracking-tight">{current.name}</h2>
              {current.readiness === 'verified' && (
                <span className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--ok-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ok)]">
                  <span className="status-dot bg-[var(--ok)]" />
                  Verified
                </span>
              )}
              {current.isCore && (
                <span className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                  <span className="status-dot bg-[var(--accent)]" />
                  Core
                </span>
              )}
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs text-[var(--ink-muted)]">
              <span>{current.domain}</span>
              <span>·</span>
              <span className="font-mono">{current.entryScript}</span>
              <span>·</span>
              <span className="tabular-nums">{(current.sizeBytes / 1024).toFixed(0)} KB</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="btn-press rounded-md p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)]"
          >
            <X size={18} />
          </button>
        </div>

        {/* Compatibility Notice */}
        {current.readinessNotes && current.readinessNotes.length > 0 && (
          <div className="border-b border-[var(--border)] bg-[var(--warn-soft)] px-6 py-2.5 text-xs text-[var(--warn)]">
            <div className="font-semibold">Upstream compatibility notice</div>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-[11px]">
              {current.readinessNotes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </div>
        )}

        {/* 2-Tab Bar */}
        <div className="flex items-center justify-between border-b border-[var(--border)] px-6">
          <div className="flex items-center gap-4 text-xs">
            <button
              type="button"
              onClick={() => setTab('params')}
              className={`flex items-center gap-1.5 border-b-2 py-2.5 font-medium transition-colors ${
                tab === 'params'
                  ? 'border-[var(--accent)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              <Sliders size={13} />
              <span>Parameters</span>
              <span className="font-mono text-[10px] tabular-nums opacity-75">
                {current.params.length}
              </span>
              {modifiedCount > 0 && (
                <span className="rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent)]">
                  {modifiedCount} modified
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTab('overview')}
              className={`border-b-2 py-2.5 font-medium transition-colors ${
                tab === 'overview'
                  ? 'border-[var(--accent)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink)]'
              }`}
            >
              Overview & Files
            </button>
          </div>
          <kbd className="hidden sm:inline-flex">ESC</kbd>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {tab === 'params' ? (
            <>
              {/* Language Picker */}
              <div>
                <label className="block text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                  Session Language ({current.languages.length})
                </label>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {current.languages.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setSelectedLang(lang)}
                      className={`btn-press rounded-md border px-2 py-1 font-mono text-[11px] uppercase ${
                        selectedLang === lang
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              </div>

              {/* Parameter Editor */}
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                    Schema Overrides
                  </span>
                  {savedOverrides && (
                    <button
                      type="button"
                      onClick={() => useWorkspaceStore.getState().clearTaskParams(current.id)}
                      className="btn-press flex items-center gap-1 text-xs text-[var(--ink-muted)] hover:text-[var(--ink)]"
                    >
                      <ArrowCounterClockwise size={12} />
                      Reset defaults
                    </button>
                  )}
                </div>

                {current.params.length === 0 ? (
                  <p className="mt-2 rounded-lg border border-dashed border-[var(--border)] p-4 text-xs text-[var(--ink-muted)]">
                    No configurable schema parameters declared. Runs with built-in script defaults.
                  </p>
                ) : (
                  <div className="mt-2.5 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                    {current.params.map((p) => {
                      const val = mergedParams[p.name] ?? p.defaultValue;
                      const isModified =
                        savedOverrides &&
                        p.name in savedOverrides &&
                        savedOverrides[p.name] !== p.defaultValue;
                      return (
                        <div
                          key={p.name}
                          className={`flex flex-col gap-1.5 p-3 ${isModified ? 'bg-[var(--accent-soft)]/30' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <label
                              htmlFor={`param-${p.name}`}
                              className="flex items-center gap-1.5 font-mono text-xs font-medium text-[var(--ink)]"
                            >
                              {isModified && <span className="status-dot bg-[var(--accent)]" />}
                              {p.name}
                            </label>
                            {p.type === 'boolean' ? (
                              <input
                                id={`param-${p.name}`}
                                type="checkbox"
                                checked={Boolean(val)}
                                onChange={(e) => updateParam(p.name, e.target.checked ? 1 : 0)}
                                className="h-4 w-4 accent-[var(--accent)]"
                              />
                            ) : p.type === 'select' && p.options ? (
                              <select
                                id={`param-${p.name}`}
                                value={String(
                                  Math.max(
                                    0,
                                    p.options.findIndex((o) => String(o) === String(val)),
                                  ),
                                )}
                                onChange={(e) => {
                                  const idx = Number(e.target.value);
                                  updateParam(p.name, p.options![idx]);
                                }}
                                className="rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink)]"
                              >
                                {p.options.map((opt, idx) => (
                                  <option key={String(opt)} value={String(idx)}>
                                    {String(opt)}
                                  </option>
                                ))}
                              </select>
                            ) : p.type === 'number' ? (
                              <input
                                id={`param-${p.name}`}
                                type="number"
                                step="any"
                                value={Number(val)}
                                onChange={(e) => updateParam(p.name, Number(e.target.value))}
                                className="w-28 rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1 text-right font-mono text-xs tabular-nums text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                              />
                            ) : (
                              <input
                                id={`param-${p.name}`}
                                type="text"
                                value={String(val)}
                                onChange={(e) => updateParam(p.name, e.target.value)}
                                className="w-44 rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1 font-mono text-xs text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                              />
                            )}
                          </div>
                          {p.description && (
                            <p className="text-[11px] leading-snug text-[var(--ink-muted)]">
                              {p.description}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {current.thumbnail && (
                <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[#0f1115]">
                  <img
                    src={current.thumbnail}
                    alt={`${current.name} preview`}
                    decoding="async"
                    className="h-44 w-full object-contain"
                  />
                </div>
              )}

              <div>
                <h3 className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                  Overview
                </h3>
                <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-[var(--ink)]">
                  {current.aboutText ?? current.description}
                </p>
              </div>

              {current.citation && (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)]/70 p-3">
                  <div className="text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                    Citation
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--ink)]">{current.citation}</p>
                </div>
              )}

              <div>
                <h3 className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--ink-muted)]">
                  Task Files ({current.files.length})
                </h3>
                <ul className="mt-2 max-h-56 divide-y divide-[var(--border)] overflow-y-auto rounded-lg border border-[var(--border)] font-mono text-[11px]">
                  {current.files.map((fp) => (
                    <li key={fp} className="truncate px-3 py-1.5 text-[var(--ink-muted)]">
                      {fp}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>

        {/* Footer CTAs */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)]/60 px-6 py-3.5">
          <button
            type="button"
            onClick={() => {
              const { subjectNum, navigate } = useAppStore.getState();
              onClose();
              navigate({
                page: 'run',
                taskId: current.id,
                subject: subjectNum,
                lang: selectedLang,
              });
            }}
            className="btn-press flex flex-1 items-center justify-center gap-2 rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
          >
            <Play size={15} weight="fill" />
            <span className="whitespace-nowrap">Launch Experiment</span>
          </button>

          <button
            type="button"
            onClick={copyShareUrl}
            className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--border-strong)]"
          >
            {copyState === 'copied' ? <Check size={14} className="text-[var(--ok)]" /> : <Copy size={14} />}
            <span className="whitespace-nowrap">
              {copyState === 'copied' ? 'Copied' : copyState === 'failed' ? 'Copy failed' : 'Share URL'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              useAppStore.getState().navigate({ page: 'studio', taskId: current.id });
            }}
            className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--border-strong)]"
          >
            <Code size={14} />
            <span className="whitespace-nowrap">Edit Code</span>
          </button>
        </div>
      </aside>
    </div>
  );
}

export function TaskInspectorDrawer({ task, onClose }: TaskInspectorDrawerProps) {
  const [renderedTask, setRenderedTask] = useState<BatteryTaskMeta | null>(task);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (task) {
      setRenderedTask(task);
      const raf = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const t = setTimeout(() => setRenderedTask(null), reduced ? 0 : 220);
    return () => clearTimeout(t);
  }, [task]);

  const activeTask = task ?? renderedTask;
  if (!activeTask) return null;

  return (
    <TaskInspectorDrawerContent
      current={activeTask}
      isOpen={task !== null}
      visible={visible}
      onClose={onClose}
    />
  );
}
