import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createZip } from '@pebl-web/studies';
import {
  CloudArrowUp,
  DownloadSimple,
  GitMerge,
  MagnifyingGlass,
  Trash,
  UploadSimple,
} from '../components/Icons';
import { RtHistogram } from '../components/RtHistogram';
import { dbGetDataFileContentsByIds } from '../lib/db';
import {
  combineCsvContents,
  computeColumnStats,
  downloadBinaryFile,
  downloadTextFile,
  parseCsvText,
  type ColumnStats,
  type ParsedCsv,
} from '../lib/stats';
import { useAppStore } from '../store/useAppStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { StoredDataFileMeta } from '../types/catalog';

const FILE_ROW_HEIGHT = 64;
const FILE_ROW_GAP = 6;
const FILE_LIST_MAX_HEIGHT = 680;
const FILE_LIST_OVERSCAN = 6;
const PREVIEW_ROW_LIMIT = 100;
const ZIP_EXPORT_IDB_BATCH_SIZE = 100;

function isAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) >= 128) return false;
  }
  return true;
}

interface SearchCache {
  parsed: ParsedCsv | null;
  rawContent: string;
  hasQuotes: boolean | null;
  contentLower: string | null;
  rowLower: Array<string | undefined>;
}

interface DataFileRowProps {
  file: StoredDataFileMeta;
  active: boolean;
  checked: boolean;
  top: number;
  onToggleCheck: (id: string, checked: boolean) => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
}

const DataFileRow = memo(function DataFileRow({
  file,
  active,
  checked,
  top,
  onToggleCheck,
  onSelect,
  onDelete,
}: DataFileRowProps) {
  return (
    <div
      style={{
        position: 'absolute',
        top,
        left: 0,
        right: 0,
        height: FILE_ROW_HEIGHT,
        paddingBottom: FILE_ROW_GAP,
      }}
    >
      <div
        className={`flex h-full items-center gap-2 rounded-lg border px-3 py-2 transition-colors ${
          active
            ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
            : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)]'
        }`}
      >
        {file.format === 'csv' && (
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => onToggleCheck(file.id, e.target.checked)}
            aria-label={`Select ${file.path}`}
            className="accent-[var(--accent)]"
          />
        )}
        <button
          type="button"
          onClick={() => onSelect(file.id)}
          className="min-w-0 flex-1 text-left"
        >
          <div className="truncate font-mono text-xs font-medium">{file.path}</div>
          <div className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
            {file.sourceTask} · SUB {file.subjectNum} · {(file.sizeBytes / 1024).toFixed(1)} KB
          </div>
        </button>
        <button
          type="button"
          onClick={() => onDelete(file.id)}
          aria-label="Delete file"
          className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--err)]"
        >
          <Trash size={13} />
        </button>
      </div>
    </div>
  );
});

interface DataFileListProps {
  files: StoredDataFileMeta[];
  selectedId: string | null;
  checkedIds: Set<string>;
  onToggleCheck: (id: string, checked: boolean) => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
}

const DataFileList = memo(function DataFileList({
  files,
  selectedId,
  checkedIds,
  onToggleCheck,
  onSelect,
  onDelete,
}: DataFileListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollIndex, setScrollIndex] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(FILE_LIST_MAX_HEIGHT);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 0) setViewportHeight(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const totalHeight = files.length * FILE_ROW_HEIGHT;
  const containerHeight = Math.min(totalHeight, FILE_LIST_MAX_HEIGHT);
  const visibleCount = Math.ceil(viewportHeight / FILE_ROW_HEIGHT) + 1;
  const maxStart = Math.max(0, files.length - visibleCount);
  const clampedScrollIdx = Math.min(scrollIndex, maxStart);
  const startIdx = Math.max(0, clampedScrollIdx - FILE_LIST_OVERSCAN);
  const endIdx = Math.min(files.length, clampedScrollIdx + visibleCount + FILE_LIST_OVERSCAN);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const nextIdx = Math.floor(e.currentTarget.scrollTop / FILE_ROW_HEIGHT);
    setScrollIndex((prev) => (prev === nextIdx ? prev : nextIdx));
  }, []);

  const visibleItems: React.ReactNode[] = [];
  for (let i = startIdx; i < endIdx; i++) {
    const f = files[i];
    visibleItems.push(
      <DataFileRow
        key={f.id}
        file={f}
        active={selectedId === f.id}
        checked={checkedIds.has(f.id)}
        top={i * FILE_ROW_HEIGHT}
        onToggleCheck={onToggleCheck}
        onSelect={onSelect}
        onDelete={onDelete}
      />,
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="data-file-list"
      onScroll={handleScroll}
      style={{ height: containerHeight, maxHeight: FILE_LIST_MAX_HEIGHT }}
      className="overflow-y-auto pr-0.5 lg:col-span-4"
    >
      <div style={{ position: 'relative', height: totalHeight }}>{visibleItems}</div>
    </div>
  );
});

const DescriptiveStatsTable = memo(function DescriptiveStatsTable({
  stats,
}: {
  stats: ColumnStats[];
}) {
  if (stats.length === 0) return null;
  return (
    <div className="mt-4 overflow-x-auto">
      <div className="mb-1.5 text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--ink-muted)]">
        Descriptive Statistics
      </div>
      <table className="w-full text-left font-mono text-xs tabular-nums">
        <thead className="border-b border-[var(--border)] text-[10px] uppercase text-[var(--ink-muted)]">
          <tr>
            <th className="py-1.5 pr-3">Column</th>
            <th className="py-1.5 pr-3">N</th>
            <th className="py-1.5 pr-3">Mean</th>
            <th className="py-1.5 pr-3">Median</th>
            <th className="py-1.5 pr-3">SD</th>
            <th className="py-1.5 pr-3">Min</th>
            <th className="py-1.5">Max</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {stats.map((s) => (
            <tr key={s.name}>
              <td className="py-1.5 pr-3 font-medium text-[var(--accent)]">{s.name}</td>
              <td className="py-1.5 pr-3">{s.count}</td>
              <td className="py-1.5 pr-3">{s.mean}</td>
              <td className="py-1.5 pr-3">{s.median}</td>
              <td className="py-1.5 pr-3">{s.sd}</td>
              <td className="py-1.5 pr-3">{s.min}</td>
              <td className="py-1.5">{s.max}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});

const CsvPreviewTable = memo(function CsvPreviewTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: string[][];
}) {
  return (
    <div className="max-h-80 overflow-auto rounded border border-[var(--border)]">
      <table className="w-full text-left font-mono text-[11px] tabular-nums">
        <thead className="sticky top-0 bg-[var(--surface-subtle)] text-[var(--ink-muted)]">
          <tr>
            {headers.map((h) => (
              <th
                key={h}
                className="whitespace-nowrap border-b border-[var(--border)] px-2.5 py-1.5 font-medium"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {rows.map((row, ri) => (
            <tr key={ri} className="hover:bg-[var(--surface-subtle)]/45">
              {headers.map((_, ci) => (
                <td key={ci} className="whitespace-nowrap px-2.5 py-1">
                  {row[ci] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});

export function DataPage() {
  const dataFileMetas = useWorkspaceStore((s) => s.dataFileMetas);
  const dataFileCount = useWorkspaceStore((s) => s.dataFileCount);
  const dataFileMetasLoaded = useWorkspaceStore((s) => s.dataFileMetasLoaded);
  const dataFileMetasLoading = useWorkspaceStore((s) => s.dataFileMetasLoading);
  const ensureDataFileMetasLoaded = useWorkspaceStore((s) => s.ensureDataFileMetasLoaded);
  const loadDataFileContent = useWorkspaceStore((s) => s.loadDataFileContent);
  const removeDataFile = useWorkspaceStore((s) => s.removeDataFile);
  const clearAllDataFiles = useWorkspaceStore((s) => s.clearAllDataFiles);
  const saveDataFiles = useWorkspaceStore((s) => s.saveDataFiles);
  const hubConfig = useAppStore((s) => s.hubConfig);
  const setHubConfig = useAppStore((s) => s.setHubConfig);

  const [selectedId, setSelectedId] = useState<string>(dataFileMetas[0]?.id ?? '');
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [combiningCsv, setCombiningCsv] = useState(false);
  const [rowQuery, setRowQuery] = useState('');
  const [contentStatus, setContentStatus] = useState<{
    id: string;
    state: 'loading' | 'missing' | 'error';
  } | null>(null);
  const hubFileRef = useRef<HTMLInputElement>(null);
  const searchCacheRef = useRef<SearchCache>({
    parsed: null,
    rawContent: '',
    hasQuotes: null,
    contentLower: null,
    rowLower: [],
  });

  const deferredRowQuery = useDeferredValue(rowQuery);

  // Lazily hydrate lightweight metadata list only when Data Workbench is opened
  useEffect(() => {
    void ensureDataFileMetasLoaded().catch(() => {});
  }, [ensureDataFileMetasLoaded]);

  const selected = useMemo(
    () => dataFileMetas.find((f) => f.id === selectedId) ?? dataFileMetas[0] ?? null,
    [dataFileMetas, selectedId],
  );
  const activeSelectedId = selected?.id ?? '';

  // Subscribe only to the actively selected file's cached body (bounded LRU <= 20 files)
  const selectedContent = useWorkspaceStore((s) =>
    activeSelectedId ? s.dataFileContents[activeSelectedId] : undefined,
  );

  // Load selected file's body on demand from IndexedDB
  useEffect(() => {
    if (!activeSelectedId || selectedContent !== undefined) return;
    let cancelled = false;
    setContentStatus({ id: activeSelectedId, state: 'loading' });
    loadDataFileContent(activeSelectedId)
      .then((content) => {
        if (cancelled) return;
        if (content === null) {
          setContentStatus({ id: activeSelectedId, state: 'missing' });
        } else {
          setContentStatus(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setContentStatus({ id: activeSelectedId, state: 'error' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSelectedId, selectedContent, loadDataFileContent]);

  const parsed = useMemo(
    () =>
      selected?.format === 'csv' && selectedContent !== undefined
        ? parseCsvText(selectedContent)
        : null,
    [selected?.format, selectedContent],
  );
  const stats = useMemo(() => (parsed ? computeColumnStats(parsed) : []), [parsed]);

  const rtColumn = useMemo(() => {
    const exact = stats.find((s) => /^(rt|rt_ms|reaction_?time|resp_?time)$/i.test(s.name));
    if (exact) return exact;
    return (
      stats.find(
        (s) =>
          /rt/i.test(s.name) &&
          !/(start|abs|trial|sum|fix|iti|isi|timestamp|time0)/i.test(s.name),
      ) ?? null
    );
  }, [stats]);

  const rtValues = useMemo(() => rtColumn?.values ?? null, [rtColumn]);
  const rtLabel = useMemo(
    () => (rtColumn ? `Detected RT Column: ${rtColumn.name} (ms)` : ''),
    [rtColumn],
  );

  // Early-stopping, lazily cached row filter capped at PREVIEW_ROW_LIMIT (100 rows)
  const filteredPreview = useMemo(() => {
    if (!parsed) {
      return { rows: [] as string[][], hasMore: false, isFiltered: false, totalRows: 0 };
    }
    const allRows = parsed.rows;
    const totalRows = allRows.length;
    const q = deferredRowQuery.trim().toLowerCase();
    if (!q) {
      return {
        rows: totalRows <= PREVIEW_ROW_LIMIT ? allRows : allRows.slice(0, PREVIEW_ROW_LIMIT),
        hasMore: totalRows > PREVIEW_ROW_LIMIT,
        isFiltered: false,
        totalRows,
      };
    }

    const cache = searchCacheRef.current;
    if (cache.parsed !== parsed) {
      cache.parsed = parsed;
      cache.rawContent = selectedContent ?? '';
      cache.hasQuotes = null;
      cache.contentLower = null;
      cache.rowLower = new Array<string | undefined>(totalRows);
    }

    const rowLower = cache.rowLower;
    const out: string[][] = [];
    const target = PREVIEW_ROW_LIMIT + 1;
    const fastSkipCheckAt = 256;
    let checkedWholeContent = false;

    for (let r = 0; r < totalRows; r++) {
      // If no match found in the first 256 rows of a large CSV, check raw content once to short-circuit 0-match queries
      if (!checkedWholeContent && r === fastSkipCheckAt && out.length === 0 && totalRows > 512) {
        checkedWholeContent = true;
        if (cache.hasQuotes === null) {
          cache.hasQuotes = cache.rawContent.indexOf('"') !== -1;
        }
        if (!cache.hasQuotes && isAscii(q)) {
          if (cache.contentLower === null) {
            cache.contentLower = cache.rawContent.toLowerCase();
          }
          if (cache.contentLower.indexOf(q) === -1) {
            return { rows: [], hasMore: false, isFiltered: true, totalRows };
          }
        }
      }

      let hay = rowLower[r];
      if (hay === undefined) {
        hay = allRows[r].join('\0').toLowerCase();
        rowLower[r] = hay;
      }
      if (hay.indexOf(q) !== -1) {
        out.push(allRows[r]);
        if (out.length >= target) {
          return {
            rows: out.slice(0, PREVIEW_ROW_LIMIT),
            hasMore: true,
            isFiltered: true,
            totalRows,
          };
        }
      }
    }

    return { rows: out, hasMore: false, isFiltered: true, totalRows };
  }, [parsed, selectedContent, deferredRowQuery]);

  const handleToggleCheck = useCallback((id: string, checked: boolean) => {
    setCheckedIds((prev) => {
      const has = prev.has(id);
      if (checked === has) return prev;
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleSelectFile = useCallback((id: string) => {
    setSelectedId(id);
    setRowQuery('');
  }, []);

  const handleDeleteFile = useCallback(
    (id: string) => {
      void removeDataFile(id);
      setCheckedIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    },
    [removeDataFile],
  );

  const exportAllZip = useCallback(async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const metas = dataFileMetasLoaded ? dataFileMetas : await ensureDataFileMetasLoaded();
      if (metas.length === 0) return;

      // Read file bodies from IndexedDB in bounded batches and pass raw strings directly
      // so UTF-8 encoding, CRC-32, and DEFLATE all run inside the Web Worker pool.
      const entries: Record<string, string> = {};
      for (let start = 0; start < metas.length; start += ZIP_EXPORT_IDB_BATCH_SIZE) {
        const batch = metas.slice(start, start + ZIP_EXPORT_IDB_BATCH_SIZE);
        const contentMap = await dbGetDataFileContentsByIds(batch.map((f) => f.id));
        for (let i = 0; i < batch.length; i++) {
          const f = batch[i];
          const content = contentMap.get(f.id);
          if (content === undefined) continue;
          const idx = start + i;
          const clean = f.path.replace(/^\/+/, '');
          const key = `${f.sourceTask.replace(/[^a-z0-9_-]/gi, '_')}/${idx + 1}-${clean.split('/').pop()}`;
          entries[key] = content;
        }
        if (start + ZIP_EXPORT_IDB_BATCH_SIZE < metas.length) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      downloadBinaryFile('pebl-web-data-export.zip', await createZip(entries));
    } finally {
      setIsExporting(false);
    }
  }, [dataFileMetas, dataFileMetasLoaded, ensureDataFileMetasLoaded, isExporting]);

  const handleCombineCsv = async () => {
    if (combiningCsv) return;
    const targets = dataFileMetas.filter((f) => checkedIds.has(f.id) && f.format === 'csv');
    if (targets.length < 2) return;
    setCombiningCsv(true);
    try {
      const contentMap = await dbGetDataFileContentsByIds(targets.map((t) => t.id));
      const combined = combineCsvContents(
        targets
          .filter((t) => contentMap.has(t.id))
          .map((t) => ({ name: `${t.sourceTask}/${t.path}`, content: contentMap.get(t.id) ?? '' })),
      );
      const id = `combined-${Date.now().toString(36)}`;
      await saveDataFiles([
        {
          id,
          path: `data/combined-${new Date().toISOString().slice(0, 10)}.csv`,
          sourceTask: 'combined',
          subjectNum: 'multi',
          content: combined,
          format: 'csv',
          updatedAt: Date.now(),
          sizeBytes: new Blob([combined]).size,
        },
      ]);
      setSelectedId(id);
      setCheckedIds(new Set());
    } finally {
      setCombiningCsv(false);
    }
  };

  const handleDownloadSelected = async () => {
    if (!selected) return;
    const content = selectedContent ?? (await loadDataFileContent(selected.id));
    if (content === null) return;
    downloadTextFile(selected.path.split('/').pop() ?? 'export.csv', content);
  };

  const handleImportHubConfig = async (file: File) => {
    try {
      const raw = JSON.parse(await file.text());
      setHubConfig({
        enabled: true,
        study_id: raw.study_id,
        study_name: raw.study_name,
        hub_url: raw.hub_url ? `${raw.hub_url.replace(/\/$/, '')}/api/upload` : hubConfig.hub_url,
        upload_token: raw.upload_token ?? '',
        auto_upload: Boolean(raw.auto_upload),
        require_subject_code: raw.require_subject_code !== false,
      });
      setUploadStatus('Imported PEBL Hub study configuration.');
    } catch (err) {
      setUploadStatus(`Invalid Hub config JSON: ${(err as Error).message}`);
    }
  };

  const handleUploadSelected = async () => {
    if (!selected || !hubConfig.hub_url) return;
    const content = selectedContent ?? (await loadDataFileContent(selected.id));
    if (content === null) {
      setUploadStatus('Failed to load file content from IndexedDB.');
      return;
    }
    setUploadStatus('Uploading...');
    try {
      const fd = new FormData();
      fd.append(
        'file',
        new Blob([content], { type: 'text/csv' }),
        selected.path.split('/').pop() ?? 'data.csv',
      );
      fd.append('subject', selected.subjectNum);
      fd.append('task', selected.sourceTask);
      const resp = await fetch(hubConfig.hub_url, {
        method: 'POST',
        headers: hubConfig.upload_token ? { Authorization: `Bearer ${hubConfig.upload_token}` } : undefined,
        body: fd,
      });
      setUploadStatus(resp.ok ? `Uploaded (${resp.status}).` : `Server returned ${resp.status}.`);
    } catch (err) {
      setUploadStatus(`Upload failed (check CORS/endpoint): ${(err as Error).message}`);
    }
  };

  const activeContentStatus =
    contentStatus && contentStatus.id === activeSelectedId ? contentStatus.state : null;
  const totalFileCount = dataFileMetasLoaded ? dataFileMetas.length : dataFileCount;

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-3 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.025em]">Data Workbench</h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            <span className="font-mono tabular-nums text-[var(--ink)]">{totalFileCount}</span> local file(s) persisted in IndexedDB. Inspect stats, RT distributions, combine CSVs, or export.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {checkedIds.size >= 2 && (
            <button
              type="button"
              disabled={combiningCsv}
              onClick={handleCombineCsv}
              className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-medium text-[var(--accent)] disabled:opacity-40"
            >
              <GitMerge size={14} />
              {combiningCsv ? 'Combining...' : `Combine ${checkedIds.size} CSVs`}
            </button>
          )}
          <button
            type="button"
            disabled={totalFileCount === 0 || isExporting}
            onClick={exportAllZip}
            className="btn-press flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--accent-ink)] disabled:opacity-40"
          >
            <DownloadSimple size={14} />
            {isExporting ? 'Exporting .zip...' : 'Export All .zip'}
          </button>
          {confirmClear ? (
            <div className="flex items-center gap-1.5 rounded-md border border-[var(--err)]/40 bg-[var(--err-soft)] px-2 py-1">
              <button
                type="button"
                onClick={() => {
                  void clearAllDataFiles();
                  setCheckedIds(new Set());
                  setConfirmClear(false);
                }}
                className="btn-press rounded bg-[var(--err)] px-2 py-0.5 text-[11px] font-medium text-white"
              >
                Confirm delete {totalFileCount}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="btn-press rounded px-2 py-0.5 text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={totalFileCount === 0}
              onClick={() => setConfirmClear(true)}
              className="btn-press rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink-muted)] hover:border-[var(--err)] hover:text-[var(--err)] disabled:opacity-40"
            >
              Clear All
            </button>
          )}
        </div>
      </div>

      {dataFileMetasLoading && dataFileMetas.length === 0 ? (
        <div className="mt-8 rounded-lg border border-dashed border-[var(--border-strong)] p-12 text-center text-sm text-[var(--ink-muted)]">
          Loading local data file index...
        </div>
      ) : dataFileMetas.length === 0 ? (
        <div className="mt-8 rounded-lg border border-dashed border-[var(--border-strong)] p-12 text-center text-sm text-[var(--ink-muted)]">
          No output files saved yet. Run a cognitive task, survey scale, or Studio script to generate local CSV/TXT data.
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Virtualized File List */}
          <DataFileList
            files={dataFileMetas}
            selectedId={selected?.id ?? null}
            checkedIds={checkedIds}
            onToggleCheck={handleToggleCheck}
            onSelect={handleSelectFile}
            onDelete={handleDeleteFile}
          />

          {/* Preview + Stats */}
          {selected && (
            <div className="min-w-0 space-y-5 lg:col-span-8">
              <div className="surface-panel rounded-lg p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
                  <div>
                    <div className="font-mono text-sm font-semibold">{selected.path}</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">
                      {selected.sourceTask} · Subject {selected.subjectNum} ·{' '}
                      {new Date(selected.updatedAt).toLocaleString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {hubConfig.enabled && (
                      <button
                        type="button"
                        onClick={handleUploadSelected}
                        className="btn-press flex items-center gap-1 rounded border border-[var(--border)] px-2.5 py-1 text-xs font-medium"
                      >
                        <CloudArrowUp size={13} />
                        Upload
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleDownloadSelected}
                      className="btn-press flex items-center gap-1 rounded border border-[var(--border)] px-2.5 py-1 text-xs font-medium hover:border-[var(--border-strong)]"
                    >
                      <DownloadSimple size={13} />
                      Download
                    </button>
                  </div>
                </div>

                {selectedContent === undefined ? (
                  <div className="mt-4 rounded border border-[var(--border)] bg-[var(--surface-subtle)] p-6 text-center text-xs text-[var(--ink-muted)]">
                    {activeContentStatus === 'missing'
                      ? 'File content could not be found in IndexedDB.'
                      : activeContentStatus === 'error'
                        ? 'Failed to load file content from IndexedDB.'
                        : 'Loading file content...'}
                  </div>
                ) : (
                  <>
                    {/* Interactive RT Histogram when an RT column is detected */}
                    {rtValues && rtValues.length >= 2 && (
                      <div className="mt-4">
                        <RtHistogram values={rtValues} label={rtLabel} />
                      </div>
                    )}

                    {/* Numeric Column Stats */}
                    <DescriptiveStatsTable stats={stats} />

                    {/* Table / Raw preview */}
                    {parsed && parsed.headers.length > 0 ? (
                      <div className="mt-4 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 focus-within:border-[var(--accent)]">
                            <MagnifyingGlass size={13} className="text-[var(--ink-muted)]" />
                            <input
                              type="text"
                              value={rowQuery}
                              onChange={(e) => setRowQuery(e.target.value)}
                              placeholder="Filter rows..."
                              aria-label="Filter CSV rows"
                              className="w-44 bg-transparent text-xs text-[var(--ink)] outline-none placeholder:text-[var(--ink-faint)]"
                            />
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                            {filteredPreview.isFiltered
                              ? filteredPreview.hasMore
                                ? `Showing ${PREVIEW_ROW_LIMIT} of ${PREVIEW_ROW_LIMIT}+ matching rows (total ${filteredPreview.totalRows})`
                                : `Showing ${filteredPreview.rows.length} of ${filteredPreview.rows.length} rows (total ${filteredPreview.totalRows})`
                              : `Showing ${Math.min(PREVIEW_ROW_LIMIT, filteredPreview.totalRows)} of ${filteredPreview.totalRows} rows`}
                          </span>
                        </div>
                        <CsvPreviewTable headers={parsed.headers} rows={filteredPreview.rows} />
                      </div>
                    ) : (
                      <pre className="mt-4 max-h-80 overflow-auto rounded border border-[var(--border)] bg-[var(--surface-subtle)] p-3 font-mono text-[11px]">
                        {selectedContent}
                      </pre>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* PEBL Hub / Webhook Upload Panel */}
      <section className="surface-panel mt-8 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">PEBL Hub / Custom Upload Endpoint</h2>
            <p className="text-xs text-[var(--ink-muted)]">
              Optional remote POST upload for collected CSV files (disabled by default — all data stays local).
            </p>
          </div>
          <div>
            <input
              ref={hubFileRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleImportHubConfig(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => hubFileRef.current?.click()}
              className="btn-press flex items-center gap-1.5 rounded border border-[var(--border)] px-3 py-1.5 text-xs font-medium hover:border-[var(--border-strong)]"
            >
              <UploadSimple size={13} />
              Import Hub Config JSON
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-[var(--ink-muted)]">Upload URL</label>
            <input
              type="url"
              value={hubConfig.hub_url}
              onChange={(e) => setHubConfig({ ...hubConfig, hub_url: e.target.value })}
              className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 font-mono text-xs outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--ink-muted)]">Bearer Token</label>
            <input
              type="password"
              value={hubConfig.upload_token}
              onChange={(e) => setHubConfig({ ...hubConfig, upload_token: e.target.value })}
              placeholder="Optional token"
              className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 font-mono text-xs outline-none focus:border-[var(--accent)]"
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-4 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={hubConfig.enabled}
              onChange={(e) => setHubConfig({ ...hubConfig, enabled: e.target.checked })}
              className="accent-[var(--accent)]"
            />
            Enable upload actions
          </label>
          {uploadStatus && <span className="font-mono text-[var(--accent)]">{uploadStatus}</span>}
        </div>
      </section>
    </div>
  );
}
