import { memo, useMemo, useState } from 'react';

interface RtHistogramProps {
  values: number[];
  label?: string;
}

interface HistogramBin {
  start: number;
  end: number;
  startRounded: number;
  endRounded: number;
  count: number;
  heightPct: number;
  sharePct: number;
}

interface HistogramData {
  count: number;
  min: number;
  max: number;
  mean: number;
  median: number;
  meanPct: number;
  medianPct: number;
  bins: HistogramBin[];
}

function computeHistogram(values: number[]): HistogramData | null {
  const len = values.length;
  if (len < 2) return null;

  const buf = new Float64Array(len);
  let count = 0;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const v = values[i];
    if (Number.isFinite(v) && v >= 0) {
      buf[count++] = v;
      sum += v;
    }
  }
  if (count < 2) return null;

  const sorted = buf.subarray(0, count);
  sorted.sort();

  const min = sorted[0];
  const max = sorted[count - 1];
  const mean = sum / count;
  const mid = count >> 1;
  const median = (count & 1) === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];

  const binsCount = Math.min(14, Math.max(5, Math.ceil(Math.sqrt(count) * 2)));
  const span = Math.max(1, max - min);
  const step = span / binsCount;

  const counts = new Uint32Array(binsCount);
  for (let i = 0; i < count; i++) {
    let idx = Math.floor((sorted[i] - min) / step);
    if (idx >= binsCount) idx = binsCount - 1;
    else if (idx < 0) idx = 0;
    counts[idx]++;
  }

  let maxCount = 1;
  for (let i = 0; i < binsCount; i++) {
    if (counts[i] > maxCount) maxCount = counts[i];
  }

  const bins: HistogramBin[] = new Array(binsCount);
  for (let i = 0; i < binsCount; i++) {
    const start = min + i * step;
    const end = min + (i + 1) * step;
    const c = counts[i];
    bins[i] = {
      start,
      end,
      startRounded: Math.round(start),
      endRounded: Math.round(end),
      count: c,
      heightPct: c > 0 ? Math.max(6, Math.round((c / maxCount) * 100)) : 2,
      sharePct: Math.round((c / count) * 100),
    };
  }

  return {
    count,
    min,
    max,
    mean,
    median,
    meanPct: Math.max(0, Math.min(100, ((mean - min) / span) * 100)),
    medianPct: Math.max(0, Math.min(100, ((median - min) / span) * 100)),
    bins,
  };
}

export const RtHistogram = memo(function RtHistogram({
  values,
  label = 'Reaction Time Distribution (ms)',
}: RtHistogramProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const hist = useMemo(() => computeHistogram(values), [values]);
  if (!hist) return null;

  const { count, min, max, mean, median, meanPct, medianPct, bins } = hist;
  const hovered = hoveredIdx !== null && hoveredIdx < bins.length ? bins[hoveredIdx] : null;

  return (
    <div className="surface-panel rounded-lg p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--ink)]">{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
          {hovered ? (
            <span className="text-[var(--accent)]">
              {hovered.startRounded}–{hovered.endRounded} ms · n={hovered.count} ({hovered.sharePct}
              %)
            </span>
          ) : (
            <>
              n={count} · min={Math.round(min)} · max={Math.round(max)}
            </>
          )}
        </span>
      </div>

      <div className="relative h-28">
        {/* Reference lines: Mean (solid accent) & Median (dashed ink) */}
        <div
          aria-hidden="true"
          title={`Mean: ${Math.round(mean)} ms`}
          className="pointer-events-none absolute inset-y-0 z-10 w-px bg-[var(--accent)]"
          style={{ left: `${meanPct}%` }}
        />
        <div
          aria-hidden="true"
          title={`Median: ${Math.round(median)} ms`}
          className="pointer-events-none absolute inset-y-0 z-10 border-l border-dashed border-[var(--ink-muted)]"
          style={{ left: `${medianPct}%` }}
        />

        <div
          className="flex h-full items-end gap-1"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {bins.map((b, i) => {
            const active = hoveredIdx === i;
            return (
              <button
                key={i}
                type="button"
                aria-label={`${b.startRounded} to ${b.endRounded} ms: ${b.count} trials`}
                onMouseEnter={() => setHoveredIdx(i)}
                onFocus={() => setHoveredIdx(i)}
                onBlur={() => setHoveredIdx(null)}
                className="flex h-full flex-1 items-end outline-none"
              >
                <div
                  className={`w-full rounded-t-[3px] transition-opacity duration-150 ${
                    active ? 'bg-[var(--accent)]' : 'bg-[var(--accent)]/75'
                  }`}
                  style={{
                    height: `${b.heightPct}%`,
                    opacity: hoveredIdx !== null && !active ? 0.32 : b.count > 0 ? 1 : 0.14,
                  }}
                />
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2 font-mono text-[10px] tabular-nums text-[var(--ink-muted)]">
        <span>{Math.round(min)} ms</span>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-0.5 bg-[var(--accent)]" />
            mean {Math.round(mean)}
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-0 border-l border-dashed border-[var(--ink-muted)]" />
            med {Math.round(median)}
          </span>
        </div>
        <span>{Math.round(max)} ms</span>
      </div>
    </div>
  );
});

RtHistogram.displayName = 'RtHistogram';
