import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  DownloadSimple,
  Play,
  Plus,
  Trash,
  UploadSimple,
  X,
} from '../components/Icons';
import {
  exportStudySnapshotZip,
  importStudySnapshotZip,
  type ChainItem,
  type ChainItemType,
  type StudyInfo,
} from '@pebl-web/studies';
import { downloadBinaryFile } from '../lib/stats';
import { useStoreShallow } from '../store/createStore';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

export function StudiesPage() {
  const catalog = useCatalogStore((s) => s.catalog);
  const { studies, scales } = useStoreShallow(useWorkspaceStore, (s) => ({
    studies: s.studies,
    scales: s.scales,
  }));
  const saveStudy = useWorkspaceStore((s) => s.saveStudy);
  const updateStudyDebounced = useWorkspaceStore((s) => s.updateStudyDebounced);
  const flushPendingStudyWrites = useWorkspaceStore((s) => s.flushPendingStudyWrites);
  const saveScalesBatch = useWorkspaceStore((s) => s.saveScalesBatch);
  const removeStudy = useWorkspaceStore((s) => s.removeStudy);

  const [selectedId, setSelectedId] = useState<string>(studies[0]?.id ?? '');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFailedKey, setCopyFailedKey] = useState<string | null>(null);
  const [newItemType, setNewItemType] = useState<ChainItemType>('test');
  const [newTestId, setNewTestId] = useState('srt');
  const [newScaleCode, setNewScaleCode] = useState('demo-nimh');
  const [importNotice, setImportNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void useWorkspaceStore.getState().ensureStarters();
  }, []);

  const selected = studies.find((s) => s.id === selectedId) ?? studies[0] ?? null;

  useEffect(
    () => () => {
      void flushPendingStudyWrites().catch(() => {});
    },
    [flushPendingStudyWrites],
  );

  const createStudy = async () => {
    const id = `study-${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    const fresh: StudyInfo = {
      id,
      study_name: 'Untitled Research Study',
      description: 'New browser-based experiment protocol.',
      version: 1,
      created_date: now,
      modified_date: now,
      author: 'Researcher',
      study_token: '',
      tests: [],
      chains: [
        {
          chain_name: 'main-chain',
          description: 'Default participant session',
          items: [
            { id: 'i1', item_type: 'consent', title: 'Informed Consent', scale_code: 'demo-nimh', language: useAppStore.getState().language },
            { id: 'i2', item_type: 'completion', title: 'Thank You', content: 'Your session is complete.' },
          ],
        },
      ],
    };
    await saveStudy(fresh);
    setSelectedId(id);
  };

  const handleImportZip = async (file: File) => {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const imported = await importStudySnapshotZip(buf);
      // Register any bundled snapshot scales into workspace so chain execution finds them!
      if (imported.scales?.length) {
        await saveScalesBatch(imported.scales);
      }
      await saveStudy(imported);
      setSelectedId(imported.id);
      setImportNotice({ kind: 'ok', text: `Imported snapshot "${imported.study_name}" (${imported.chains.length} chain(s)).` });
    } catch (err) {
      setImportNotice({ kind: 'err', text: `Failed to import snapshot: ${(err as Error).message}` });
    }
  };

  const addChainItem = async () => {
    if (!selected || !selected.chains[0]) return;
    const item: ChainItem = {
      id: `item-${Date.now().toString(36)}`,
      item_type: newItemType,
      title:
        newItemType === 'test'
          ? catalog?.tasks.find((t) => t.id === newTestId)?.name ?? newTestId
          : newItemType === 'scale' || newItemType === 'consent'
            ? scales.find((s) => s.definition.scale_info.code === newScaleCode)?.definition.scale_info.name ??
              newScaleCode
            : newItemType === 'instruction'
              ? 'Instructions'
              : 'Completion',
      test_name: newItemType === 'test' ? newTestId : undefined,
      scale_code: newItemType === 'scale' || newItemType === 'consent' ? newScaleCode : undefined,
      content:
        newItemType === 'instruction'
          ? 'Please read the instructions carefully before continuing.'
          : newItemType === 'completion'
            ? 'Thank you for completing this study.'
            : undefined,
      language: useAppStore.getState().language,
    };
    const nextChains = selected.chains.map((ch, idx) => {
      if (idx !== 0) return ch;
      // Insert non-completion steps BEFORE trailing completion items so they are always reachable!
      const items = [...ch.items];
      if (newItemType !== 'completion') {
        const compIdx = items.findIndex((x) => x.item_type === 'completion');
        if (compIdx >= 0) {
          items.splice(compIdx, 0, item);
          return { ...ch, items };
        }
      }
      items.push(item);
      return { ...ch, items };
    });
    await saveStudy({ ...selected, chains: nextChains });
  };

  const moveItem = async (idx: number, dir: -1 | 1) => {
    if (!selected || !selected.chains[0]) return;
    const items = [...selected.chains[0].items];
    const target = idx + dir;
    if (target < 0 || target >= items.length) return;
    [items[idx], items[target]] = [items[target], items[idx]];
    const nextChains = selected.chains.map((ch, ci) => (ci === 0 ? { ...ch, items } : ch));
    await saveStudy({ ...selected, chains: nextChains });
  };

  const removeItem = async (idx: number) => {
    if (!selected || !selected.chains[0]) return;
    const items = selected.chains[0].items.filter((_, i) => i !== idx);
    const nextChains = selected.chains.map((ch, ci) => (ci === 0 ? { ...ch, items } : ch));
    await saveStudy({ ...selected, chains: nextChains });
  };

  const copyChainLink = async (st: StudyInfo, chainName: string) => {
    const key = `${st.id}:${chainName}`;
    const { subjectNum, language } = useAppStore.getState();
    const url = `${window.location.origin}${window.location.pathname}#/chain/${encodeURIComponent(st.id)}/${encodeURIComponent(chainName)}?sub=${encodeURIComponent(subjectNum)}&lang=${encodeURIComponent(language)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      setCopyFailedKey(null);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setCopyFailedKey(key);
      setTimeout(() => setCopyFailedKey(null), 2000);
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-3 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Studies & Chains</h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            Build multi-stage protocols with consent gates, battery tasks, and OpenScales surveys.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImportZip(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
          >
            <UploadSimple size={14} />
            Import .zip
          </button>
          <button
            type="button"
            onClick={createStudy}
            className="btn-press flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
          >
            <Plus size={14} weight="bold" />
            New Study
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

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Study List */}
        <div className="space-y-2 lg:col-span-4">
          {studies.map((st) => {
            const active = selected?.id === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => {
                  if (selected && selected.id !== st.id) {
                    void flushPendingStudyWrites(selected.id).catch(() => {});
                  }
                  setSelectedId(st.id);
                }}
                className={`card-hover flex w-full flex-col rounded-lg border p-3.5 text-left ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                    : 'border-[var(--border)] bg-[var(--surface)]'
                }`}
              >
                <div className="text-sm font-semibold">{st.study_name}</div>
                <div className="mt-1 line-clamp-2 text-xs text-[var(--ink-muted)]">{st.description}</div>
                <div className="mt-2 font-mono text-[11px] text-[var(--ink-muted)]">
                  {st.chains[0]?.items.length ?? 0} chain steps · v{st.version}
                </div>
              </button>
            );
          })}
        </div>

        {/* Selected Study Editor */}
        {selected && (
          <div className="space-y-5 lg:col-span-8">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <input
                    type="text"
                    value={selected.study_name}
                    onChange={(e) => updateStudyDebounced({ ...selected, study_name: e.target.value })}
                    onBlur={() => {
                      void flushPendingStudyWrites(selected.id).catch(() => {});
                    }}
                    aria-label="Study name"
                    className="w-full rounded border border-transparent bg-transparent text-lg font-semibold outline-none focus:border-[var(--border)] focus:bg-[var(--surface-subtle)] focus:px-2"
                  />
                  <textarea
                    rows={2}
                    value={selected.description}
                    onChange={(e) => updateStudyDebounced({ ...selected, description: e.target.value })}
                    onBlur={() => {
                      void flushPendingStudyWrites(selected.id).catch(() => {});
                    }}
                    aria-label="Study description"
                    className="w-full rounded border border-transparent bg-transparent text-xs text-[var(--ink-muted)] outline-none focus:border-[var(--border)] focus:bg-[var(--surface-subtle)] focus:p-2"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await flushPendingStudyWrites(selected.id);
                      const bytes = await exportStudySnapshotZip({ ...selected, scales });
                      downloadBinaryFile(`${selected.id}-snapshot.zip`, bytes);
                    }}
                    className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
                  >
                    <DownloadSimple size={13} />
                    Export Snapshot
                  </button>
                  <button
                    type="button"
                    onClick={() => removeStudy(selected.id)}
                    aria-label="Delete study"
                    className="btn-press rounded-md border border-[var(--border)] p-1.5 text-[var(--ink-muted)] hover:border-[var(--err)] hover:text-[var(--err)]"
                  >
                    <Trash size={14} />
                  </button>
                </div>
              </div>

              {selected.chains[0] && (
                <div className="mt-5 border-t border-[var(--border)] pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                      Chain Sequence ({selected.chains[0].chain_name})
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => copyChainLink(selected, selected.chains[0].chain_name)}
                        className="btn-press flex items-center gap-1 rounded border border-[var(--border)] px-2.5 py-1 text-xs font-medium hover:border-[var(--border-strong)]"
                      >
                        {copiedKey === `${selected.id}:${selected.chains[0].chain_name}` ? (
                          <Check size={12} className="text-[var(--ok)]" />
                        ) : (
                          <Copy size={12} />
                        )}
                        {copyFailedKey === `${selected.id}:${selected.chains[0].chain_name}`
                          ? 'Copy failed'
                          : copiedKey === `${selected.id}:${selected.chains[0].chain_name}`
                            ? 'Copied local link'
                            : 'Copy Local Link'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await flushPendingStudyWrites(selected.id);
                          const { subjectNum, language, navigate } = useAppStore.getState();
                          navigate({
                            page: 'chain',
                            studyId: selected.id,
                            chainName: selected.chains[0].chain_name,
                            subject: subjectNum,
                            lang: language,
                          });
                        }}
                        className="btn-press flex items-center gap-1 rounded bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                      >
                        <Play size={12} weight="fill" />
                        Launch Chain
                      </button>
                    </div>
                  </div>

                  {/* Pipeline Timeline Steps */}
                  <div className="relative mt-4 space-y-2">
                    {selected.chains[0].items.map((item, idx) => {
                      const isLast = idx === selected.chains[0].items.length - 1;
                      const badgeTone =
                        item.item_type === 'consent'
                          ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                          : item.item_type === 'test'
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : item.item_type === 'scale'
                              ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                              : 'bg-[var(--surface-subtle)] text-[var(--ink-muted)]';
                      return (
                        <div key={item.id} className="relative flex items-stretch gap-3">
                          <div className="flex w-6 shrink-0 flex-col items-center">
                            <span className="mt-2.5 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface)] font-mono text-[10.5px] font-medium tabular-nums text-[var(--ink-muted)]">
                              {idx + 1}
                            </span>
                            {!isLast && <span className="mt-1 w-px flex-1 bg-[var(--border)]" />}
                          </div>
                          <div className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                className={`shrink-0 rounded-[5px] px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${badgeTone}`}
                              >
                                {item.item_type}
                              </span>
                              <span className="truncate text-sm font-medium">{item.title}</span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => moveItem(idx, -1)}
                                disabled={idx === 0}
                                aria-label="Move up"
                                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] disabled:opacity-30"
                              >
                                <ArrowUp size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => moveItem(idx, 1)}
                                disabled={isLast}
                                aria-label="Move down"
                                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] disabled:opacity-30"
                              >
                                <ArrowDown size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeItem(idx)}
                                aria-label="Remove step"
                                className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--err)]"
                              >
                                <Trash size={13} />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Add Step Bar */}
                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)]/50 p-3">
                    <select
                      value={newItemType}
                      onChange={(e) => {
                        const next = e.target.value as ChainItemType;
                        setNewItemType(next);
                        if (next === 'consent') setNewScaleCode('demo-nimh');
                        else if (next === 'scale' && newScaleCode === 'demo-nimh') setNewScaleCode('tlx');
                      }}
                      aria-label="New chain item type"
                      className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                    >
                      <option value="test">Battery Task</option>
                      <option value="scale">Scale / Survey</option>
                      <option value="consent">Consent Gate</option>
                      <option value="instruction">Instruction Page</option>
                      <option value="completion">Completion Page</option>
                    </select>

                    {newItemType === 'test' && (
                      <select
                        value={newTestId}
                        onChange={(e) => setNewTestId(e.target.value)}
                        aria-label="Select battery task"
                        className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                      >
                        {(catalog?.tasks ?? []).map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.id})
                          </option>
                        ))}
                      </select>
                    )}

                    {(newItemType === 'scale' || newItemType === 'consent') && (
                      <select
                        value={newScaleCode}
                        onChange={(e) => setNewScaleCode(e.target.value)}
                        aria-label="Select scale"
                        className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                      >
                        {scales.map((s) => (
                          <option key={s.definition.scale_info.code} value={s.definition.scale_info.code}>
                            {s.definition.scale_info.name}
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={addChainItem}
                      className="btn-press ml-auto flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
                    >
                      <Plus size={13} />
                      Add Step
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
