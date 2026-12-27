import { useEffect, useRef, useState } from 'react';
import {
  DownloadSimple,
  PencilSimple,
  Play,
  Plus,
  Trash,
  UploadSimple,
  X,
} from '../components/Icons';
import {
  formatSubmissionAsCsv,
  normalizeOpenScaleJson,
  type OpenScalePackage,
  type ScaleQuestion,
  type ScaleQuestionType,
  type ScaleSubmission,
} from '@pebl-web/scales';
import { ScaleRunnerView } from '../components/ScaleRunnerView';
import { downloadTextFile } from '../lib/stats';
import { useAppStore } from '../store/useAppStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface ScalesPageProps {
  initialScaleCode?: string;
  initialMode?: 'library' | 'run' | 'builder';
}

function ScaleRunModeHost({
  scale,
  onComplete,
  onExit,
}: {
  scale: OpenScalePackage;
  onComplete: (sub: ScaleSubmission) => Promise<void>;
  onExit: () => void;
}) {
  const subjectNum = useAppStore((s) => s.subjectNum);
  const language = useAppStore((s) => s.language);
  return (
    <div className="min-h-[calc(100dvh-3.5rem)] bg-[var(--bg)]">
      <ScaleRunnerView
        key={scale.definition.scale_info.code}
        scale={scale}
        subjectNum={subjectNum}
        language={language}
        onComplete={onComplete}
        onExit={onExit}
      />
    </div>
  );
}

export function ScalesPage({ initialScaleCode, initialMode = 'library' }: ScalesPageProps) {
  const scales = useWorkspaceStore((s) => s.scales);
  const saveScale = useWorkspaceStore((s) => s.saveScale);
  const updateScaleDebounced = useWorkspaceStore((s) => s.updateScaleDebounced);
  const flushPendingScaleWrites = useWorkspaceStore((s) => s.flushPendingScaleWrites);
  const removeScale = useWorkspaceStore((s) => s.removeScale);
  const saveDataFiles = useWorkspaceStore((s) => s.saveDataFiles);

  const [mode, setMode] = useState<'library' | 'run' | 'builder'>(initialMode);
  const [activeCode, setActiveCode] = useState<string>(
    initialScaleCode ?? scales[0]?.definition.scale_info.code ?? '',
  );
  const [importNotice, setImportNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void useWorkspaceStore.getState().ensureStarters();
  }, []);

  const activeScale =
    scales.find((s) => s.definition.scale_info.code === activeCode) ?? scales[0] ?? null;

  useEffect(
    () => () => {
      void flushPendingScaleWrites().catch(() => {});
    },
    [flushPendingScaleWrites],
  );

  const createBlankScale = async () => {
    const code = `custom-${Date.now().toString(36).slice(-4)}`;
    const pkg: OpenScalePackage = {
      definition: {
        scale_info: {
          name: 'New Custom Scale',
          code,
          description: 'Custom OpenScales OSD questionnaire.',
          version: '1.0',
          category: 'Custom',
        },
        likert_options: {
          points: 5,
          min: 1,
          max: 5,
          question_head: 'q_head',
          labels: ['l1', 'l2', 'l3', 'l4', 'l5'],
        },
        dimensions: [{ id: 'TOTAL', name: 'Total Mean', scoring: 'mean' }],
        questions: [
          { id: 'q1', type: 'likert', text_key: 'q1_text', required: true, dimensions: ['TOTAL'] },
        ],
      },
      translations: {
        en: {
          q_head: 'Rate how strongly you agree with each item.',
          l1: 'Strongly disagree',
          l2: 'Disagree',
          l3: 'Neutral',
          l4: 'Agree',
          l5: 'Strongly agree',
          q1_text: 'Sample question item.',
        },
      },
    };
    await saveScale(pkg);
    setActiveCode(code);
    setMode('builder');
  };

  const handleImportJson = async (file: File) => {
    try {
      const text = await file.text();
      const normalized = normalizeOpenScaleJson(JSON.parse(text));
      await saveScale(normalized);
      setActiveCode(normalized.definition.scale_info.code);
      setImportNotice({
        kind: 'ok',
        text: `Imported scale "${normalized.definition.scale_info.name}" (${normalized.definition.questions.length} items).`,
      });
    } catch (err) {
      setImportNotice({ kind: 'err', text: `Import failed: ${(err as Error).message}` });
    }
  };

  const handleScaleComplete = async (sub: ScaleSubmission) => {
    const csv = formatSubmissionAsCsv(sub);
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
  };

  if (mode === 'run' && activeScale) {
    return (
      <ScaleRunModeHost
        scale={activeScale}
        onComplete={handleScaleComplete}
        onExit={() => {
          setMode('library');
          useAppStore.getState().navigate({ page: 'scales', mode: 'library' });
        }}
      />
    );
  }

  if (mode === 'builder' && activeScale) {
    const info = activeScale.definition.scale_info;
    const enStrings = activeScale.translations['en'] ?? {};

    const updateQuestion = (idx: number, patch: Partial<ScaleQuestion>) => {
      const nextQs = activeScale.definition.questions.map((q, i) =>
        i === idx ? { ...q, ...patch } : q,
      );
      saveScale({
        ...activeScale,
        definition: { ...activeScale.definition, questions: nextQs },
      });
    };

    const updateString = (key: string, val: string) => {
      updateScaleDebounced({
        ...activeScale,
        translations: {
          ...activeScale.translations,
          en: { ...enStrings, [key]: val },
        },
      });
    };

    const addQuestion = () => {
      const n = activeScale.definition.questions.length + 1;
      const qId = `q${n}_${Date.now().toString(36).slice(-2)}`;
      const tKey = `${qId}_text`;
      const dimId = activeScale.definition.dimensions?.[0]?.id;
      saveScale({
        ...activeScale,
        definition: {
          ...activeScale.definition,
          questions: [
            ...activeScale.definition.questions,
            {
              id: qId,
              type: 'likert',
              text_key: tKey,
              required: true,
              dimensions: dimId ? [dimId] : [],
            },
          ],
        },
        translations: {
          ...activeScale.translations,
          en: { ...enStrings, [tKey]: 'New question prompt.' },
        },
      });
    };

    return (
      <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Scale Builder (OSD)</h1>
            <p className="text-xs text-[var(--ink-muted)]">
              Editing <span className="font-mono">{info.code}</span> · Changes save automatically to IndexedDB
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                await flushPendingScaleWrites(info.code);
                downloadTextFile(
                  `${info.code}.osd.json`,
                  JSON.stringify(activeScale, null, 2),
                  'application/json',
                );
              }}
              className="btn-press flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium"
            >
              <DownloadSimple size={13} />
              Export JSON
            </button>
            <button
              type="button"
              onClick={async () => {
                await flushPendingScaleWrites(info.code);
                setMode('run');
              }}
              className="btn-press flex items-center gap-1 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-ink)]"
            >
              <Play size={12} weight="fill" />
              Preview
            </button>
            <button
              type="button"
              onClick={async () => {
                await flushPendingScaleWrites(info.code);
                setMode('library');
              }}
              className="btn-press rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-muted)]"
            >
              Back
            </button>
          </div>
        </div>

        {/* Metadata */}
        <div className="mt-5 grid grid-cols-1 gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--ink-muted)]">Scale Name</label>
            <input
              type="text"
              value={info.name}
              onChange={(e) =>
                updateScaleDebounced({
                  ...activeScale,
                  definition: {
                    ...activeScale.definition,
                    scale_info: { ...info, name: e.target.value },
                  },
                })
              }
              onBlur={() => {
                void flushPendingScaleWrites(info.code).catch(() => {});
              }}
              className="w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--ink-muted)]">Category</label>
            <input
              type="text"
              value={info.category ?? ''}
              onChange={(e) =>
                updateScaleDebounced({
                  ...activeScale,
                  definition: {
                    ...activeScale.definition,
                    scale_info: { ...info, category: e.target.value },
                  },
                })
              }
              onBlur={() => {
                void flushPendingScaleWrites(info.code).catch(() => {});
              }}
              className="w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <label className="text-xs font-medium text-[var(--ink-muted)]">Description</label>
            <textarea
              rows={2}
              value={info.description}
              onChange={(e) =>
                updateScaleDebounced({
                  ...activeScale,
                  definition: {
                    ...activeScale.definition,
                    scale_info: { ...info, description: e.target.value },
                  },
                })
              }
              onBlur={() => {
                void flushPendingScaleWrites(info.code).catch(() => {});
              }}
              className="w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
        </div>

        {/* Questions */}
        <div className="mt-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">
              Questions ({activeScale.definition.questions.length})
            </h2>
            <button
              type="button"
              onClick={addQuestion}
              className="btn-press flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
            >
              <Plus size={13} />
              Add Question
            </button>
          </div>

          {activeScale.definition.questions.map((q, idx) => (
            <div
              key={q.id}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-[var(--ink-muted)]">{idx + 1}.</span>
                <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                  {q.id}
                </span>
                <select
                  value={q.type}
                  onChange={(e) => updateQuestion(idx, { type: e.target.value as ScaleQuestionType })}
                  className="rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1 text-xs"
                >
                  <option value="likert">Likert</option>
                  <option value="vas">VAS Slider</option>
                  <option value="short">Short Text</option>
                  <option value="long">Long Text</option>
                  <option value="inst">Instruction</option>
                  <option value="consent">Consent Gate</option>
                </select>
                <label className="ml-2 flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
                  <input
                    type="checkbox"
                    checked={Boolean(q.reverse)}
                    onChange={(e) => updateQuestion(idx, { reverse: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  Reverse scored
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const nextQs = activeScale.definition.questions.filter((_, i) => i !== idx);
                    saveScale({
                      ...activeScale,
                      definition: { ...activeScale.definition, questions: nextQs },
                    });
                  }}
                  aria-label="Remove question"
                  className="ml-auto rounded p-1 text-[var(--ink-muted)] hover:text-[var(--err)]"
                >
                  <Trash size={14} />
                </button>
              </div>
              <input
                type="text"
                value={enStrings[q.text_key] ?? ''}
                onChange={(e) => updateString(q.text_key, e.target.value)}
                onBlur={() => {
                  void flushPendingScaleWrites(info.code).catch(() => {});
                }}
                aria-label="Question text"
                className="mt-3 w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-3 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">OpenScales & Scale Builder</h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            Run PEBL 2.4 Open Scale Definition (OSD) questionnaires with automatic subscale scoring and reverse coding.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".json,.osd"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImportJson(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
          >
            <UploadSimple size={14} />
            Import OSD JSON
          </button>
          <button
            type="button"
            onClick={createBlankScale}
            className="btn-press flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
          >
            <Plus size={14} weight="bold" />
            New Scale
          </button>
        </div>
      </div>

      {importNotice && (
        <div
          className={`mt-4 flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2 text-xs ${
            importNotice.kind === 'ok'
              ? 'border-[var(--ok)]/30 bg-[var(--ok-soft)] text-[var(--ok)]'
              : 'border-[var(--err)]/30 bg-[var(--err-soft)] text-[var(--err)]'
          }`}
        >
          <span>{importNotice.text}</span>
          <button
            type="button"
            onClick={() => setImportNotice(null)}
            aria-label="Dismiss notice"
            className="rounded p-0.5 hover:opacity-75"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {scales.map((pkg) => {
          const info = pkg.definition.scale_info;
          const langs = Object.keys(pkg.translations);
          return (
            <div
              key={info.code}
              className="card-hover flex flex-col justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-[15px] font-semibold tracking-tight">{info.name}</h2>
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--ink-muted)]">
                      {info.code} · {info.category ?? 'General'}
                    </div>
                  </div>
                  <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                    {pkg.definition.questions.length} items
                  </span>
                </div>
                <p className="mt-2.5 line-clamp-2 text-[13px] leading-relaxed text-[var(--ink-muted)]">
                  {info.description}
                </p>
              </div>

              <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                <div className="font-mono text-[11px] uppercase text-[var(--ink-muted)]">
                  {langs.join(', ')}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => removeScale(info.code)}
                    aria-label="Delete scale"
                    className="rounded p-1.5 text-[var(--ink-muted)] hover:text-[var(--err)]"
                  >
                    <Trash size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveCode(info.code);
                      setMode('builder');
                    }}
                    className="btn-press flex items-center gap-1 rounded-md border border-[var(--border)] px-2.5 py-1 text-xs font-medium hover:border-[var(--border-strong)]"
                  >
                    <PencilSimple size={12} />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveCode(info.code);
                      setMode('run');
                    }}
                    className="btn-press flex items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    <Play size={11} weight="fill" />
                    Run
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
