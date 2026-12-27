import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Books,
  ChartBar,
  Code,
  Flask,
  Gear,
  ListChecks,
  MagnifyingGlass,
  Play,
} from './Icons';
import { useStoreShallow } from '../store/createStore';
import { useAppStore } from '../store/useAppStore';
import { useCatalogStore } from '../store/useCatalogStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

interface PaletteItem {
  id: string;
  label: string;
  subtitle: string;
  group: string;
  searchText: string;
  icon: typeof Flask;
  action: () => void;
}

function CommandPaletteInner() {
  const catalog = useCatalogStore((s) => s.catalog);
  const { studies, scales } = useStoreShallow(useWorkspaceStore, (s) => ({
    studies: s.studies,
    scales: s.scales,
  }));
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Per design engineering rule: ZERO open/close animation on Cmd+K command palette!
  useEffect(() => {
    void useWorkspaceStore.getState().ensureStarters();
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, []);

  const items = useMemo<PaletteItem[]>(() => {
    const nav = useAppStore.getState().navigate;
    const makeItem = (
      id: string,
      label: string,
      subtitle: string,
      group: string,
      icon: typeof Flask,
      action: () => void,
    ): PaletteItem => ({
      id,
      label,
      subtitle,
      group,
      searchText: `${label} ${subtitle} ${group}`.toLowerCase(),
      icon,
      action,
    });

    const base: PaletteItem[] = [
      makeItem('nav-battery', 'Battery Explorer', `Browse ${catalog?.totalTasks ?? 130} cognitive tasks`, 'Pages', Flask, () => nav({ page: 'battery' })),
      makeItem('nav-studies', 'Studies & Chains', 'Multi-stage protocols & .zip snapshots', 'Pages', Books, () => nav({ page: 'studies' })),
      makeItem('nav-scales', 'Scales & Builder', 'OpenScales OSD surveys & visual editor', 'Pages', ListChecks, () => nav({ page: 'scales', mode: 'library' })),
      makeItem('nav-studio', 'Code Studio', 'Write, validate & run PEBL scripts', 'Pages', Code, () => nav({ page: 'studio' })),
      makeItem('nav-data', 'Data Workbench', 'CSV stats, RT histogram & Hub upload', 'Pages', ChartBar, () => nav({ page: 'data' })),
      makeItem('nav-settings', 'Settings & Upstream Sync', 'Parity scorecard & timing benchmark', 'Pages', Gear, () => nav({ page: 'settings' })),
    ];

    for (const st of studies) {
      for (const ch of st.chains) {
        base.push(
          makeItem(
            `chain-${st.id}-${ch.chain_name}`,
            `${st.study_name}: ${ch.chain_name}`,
            `Run Chain (${ch.items.length} steps)`,
            'Studies & Chains',
            Play,
            () => {
              const { subjectNum, language, navigate } = useAppStore.getState();
              navigate({ page: 'chain', studyId: st.id, chainName: ch.chain_name, subject: subjectNum, lang: language });
            },
          ),
        );
      }
    }

    for (const s of scales) {
      base.push(
        makeItem(
          `scale-${s.definition.scale_info.code}`,
          s.definition.scale_info.name,
          `Scale (${s.definition.scale_info.code})`,
          'Scales',
          ListChecks,
          () => nav({ page: 'scales', scaleCode: s.definition.scale_info.code, mode: 'run' }),
        ),
      );
    }

    for (const t of catalog?.tasks ?? []) {
      base.push(
        makeItem(
          `task-${t.id}`,
          t.name,
          `${t.domain}${t.readiness === 'verified' ? ' · Verified' : t.isCore ? ' · Core' : ''} (${t.id})`,
          'Battery Tasks',
          Play,
          () => {
            const { subjectNum, language, navigate } = useAppStore.getState();
            navigate({ page: 'run', taskId: t.id, subject: subjectNum, lang: language });
          },
        ),
      );
    }

    return base;
  }, [catalog, scales, studies]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 24);
    const out: PaletteItem[] = [];
    for (let i = 0; i < items.length && out.length < 32; i++) {
      if (items[i].searchText.includes(q)) out.push(items[i]);
    }
    return out;
  }, [items, query]);

  const grouped = useMemo(() => {
    const sections: Array<{ group: string; entries: Array<{ item: PaletteItem; flatIdx: number }> }> = [];
    filtered.forEach((item, flatIdx) => {
      const last = sections[sections.length - 1];
      if (last && last.group === item.group) {
        last.entries.push({ item, flatIdx });
      } else {
        sections.push({ group: item.group, entries: [{ item, flatIdx }] });
      }
    });
    return sections;
  }, [filtered]);

  const close = () => useAppStore.getState().setCommandOpen(false);

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    close();
    item.action();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/38 px-4 pt-[13vh] backdrop-blur-[2px]"
      onMouseDown={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick jump command palette"
        className="w-full max-w-xl overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-[0_18px_50px_oklch(0_0_0_/_0.28)]"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIdx((i) => Math.max(0, i - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            runItem(filtered[selectedIdx]);
          }
        }}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-2.5">
          <MagnifyingGlass size={16} className="shrink-0 text-[var(--ink-muted)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            placeholder="Jump to battery task, scale, chain, or workspace..."
            className="w-full bg-transparent text-sm text-[var(--ink)] outline-none placeholder:text-[var(--ink-faint)]"
          />
          <kbd>ESC</kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--ink-muted)]">
              No matching tasks or commands for “{query}”.
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="mb-1.5 last:mb-0">
                <div className="sticky top-0 z-10 bg-[var(--surface-elevated)]/95 px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--ink-faint)]">
                  {section.group}
                </div>
                {section.entries.map(({ item, flatIdx }) => {
                  const Icon = item.icon;
                  const selected = flatIdx === selectedIdx;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setSelectedIdx(flatIdx)}
                      onClick={() => runItem(item)}
                      className={`flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-sm ${
                        selected
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--ink)]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Icon size={15} className="shrink-0 opacity-80" />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium">{item.label}</div>
                          <div className="truncate text-[11px] text-[var(--ink-muted)]">
                            {item.subtitle}
                          </div>
                        </div>
                      </div>
                      {selected && (
                        <span className="shrink-0 font-mono text-[10px] text-[var(--accent)]">↵</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface-subtle)]/60 px-3.5 py-1.5 text-[11px] text-[var(--ink-muted)]">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <kbd>↑</kbd><kbd>↓</kbd> Navigate
            </span>
            <span className="flex items-center gap-1">
              <kbd>↵</kbd> Open
            </span>
            <span className="flex items-center gap-1">
              <kbd>ESC</kbd> Close
            </span>
          </div>
          <span className="font-mono text-[10px] tabular-nums">{filtered.length} shown</span>
        </div>
      </div>
    </div>
  );
}

export function CommandPalette() {
  const commandOpen = useAppStore((s) => s.commandOpen);
  if (!commandOpen) return null;
  return <CommandPaletteInner />;
}
