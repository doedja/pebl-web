import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle, DownloadSimple, WarningCircle } from './Icons';
import {
  formatSubmissionAsCsv,
  resolveLikertRange,
  resolveScaleString,
  scoreScale,
  shouldShowQuestion,
  type OpenScalePackage,
  type ScaleResponseValue,
  type ScaleSubmission,
} from '@pebl-web/scales';
import { downloadTextFile } from '../lib/stats';

interface ScaleRunnerViewProps {
  scale: OpenScalePackage;
  subjectNum: string;
  language: string;
  onComplete: (submission: ScaleSubmission) => void;
  onDecline?: (submission: ScaleSubmission) => void;
  onExit?: () => void;
  chainMode?: boolean;
}

export function ScaleRunnerView({
  scale,
  subjectNum,
  language,
  onComplete,
  onDecline,
  onExit,
  chainMode = false,
}: ScaleRunnerViewProps) {
  const [startedAt] = useState(() => performance.now());
  const [stepIdx, setStepIdx] = useState(0);
  const [responses, setResponses] = useState<Record<string, ScaleResponseValue>>({});
  const [finished, setFinished] = useState<ScaleSubmission | null>(null);

  const visibleQuestions = useMemo(
    () => scale.definition.questions.filter((q) => shouldShowQuestion(q, responses)),
    [scale.definition.questions, responses],
  );

  const currentQ = visibleQuestions[stepIdx];
  const isConsent = currentQ?.type === 'consent';
  const progressPct = visibleQuestions.length
    ? Math.round(((stepIdx + 1) / visibleQuestions.length) * 100)
    : 100;

  const lang = scale.translations[language] ? language : Object.keys(scale.translations)[0] ?? 'en';

  const submitFinal = (declined = false, responseOverride?: Record<string, ScaleResponseValue>) => {
    const sourceResponses = responseOverride ?? responses;
    // Strip hidden conditional responses before scoring & export (M7)
    const visibleIds = new Set(
      scale.definition.questions.filter((q) => shouldShowQuestion(q, sourceResponses)).map((q) => q.id),
    );
    const cleanResponses: Record<string, ScaleResponseValue> = {};
    for (const [k, v] of Object.entries(sourceResponses)) {
      if (visibleIds.has(k)) cleanResponses[k] = v;
    }

    const scores = scoreScale(scale.definition, cleanResponses);
    const submission: ScaleSubmission = {
      id: `${scale.definition.scale_info.code}-${Date.now().toString(36)}`,
      scaleCode: scale.definition.scale_info.code,
      scaleName: scale.definition.scale_info.name,
      subjectNum,
      language: lang,
      completedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - startedAt),
      declined,
      responses: cleanResponses,
      scores,
    };
    if (declined) {
      onDecline?.(submission);
      setFinished(submission);
      return;
    }
    setFinished(submission);
    onComplete(submission);
  };

  const setAnswer = (qId: string, val: ScaleResponseValue) => {
    setResponses((prev) => ({ ...prev, [qId]: val }));
  };

  const canAdvance = (() => {
    if (!currentQ) return false;
    if (currentQ.type === 'inst') return true;
    if (!currentQ.required) return true;
    const v = responses[currentQ.id];
    if (v === undefined || v === null) return false;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'string') return v.trim().length > 0;
    return true;
  })();

  const handleNext = () => {
    if (stepIdx < visibleQuestions.length - 1) {
      setStepIdx((i) => i + 1);
    } else {
      submitFinal(false);
    }
  };

  // Keyboard 1-9 quick select for Likert questions
  useEffect(() => {
    if (finished || !currentQ || currentQ.type !== 'likert') return;
    const range = resolveLikertRange(scale.definition, currentQ);
    const onKey = (e: KeyboardEvent) => {
      const digit = Number(e.key);
      if (Number.isInteger(digit) && digit >= 1 && digit <= range.points) {
        const mapped = range.min + (digit - 1);
        setAnswer(currentQ.id, mapped);
      } else if (e.key === 'Enter' && responses[currentQ.id] !== undefined) {
        e.preventDefault();
        handleNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finished, currentQ, scale.definition, responses, stepIdx, visibleQuestions.length]);

  if (finished && !chainMode) {
    const dims = Object.values(finished.scores.dimensions);
    return (
      <div className="mx-auto max-w-2xl px-6 py-10">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
          <div className="flex items-center gap-2.5">
            {finished.declined ? (
              <WarningCircle size={22} className="text-[var(--warn)]" weight="fill" />
            ) : (
              <CheckCircle size={22} className="text-[var(--ok)]" weight="fill" />
            )}
            <h2 className="text-lg font-semibold">
              {finished.declined ? 'Consent Declined' : `${scale.definition.scale_info.name} Complete`}
            </h2>
          </div>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            Subject <span className="font-mono">{subjectNum}</span> · Completed in{' '}
            <span className="font-mono tabular-nums">{(finished.durationMs / 1000).toFixed(1)}s</span>
          </p>

          {!finished.declined && dims.length > 0 && (
            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {dims.map((d) => (
                <div
                  key={d.id}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-4"
                >
                  <div className="text-xs font-medium text-[var(--ink-muted)]">{d.name}</div>
                  <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--ink)]">
                    {d.transformedScore}
                  </div>
                  <div className="mt-1 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                    mean={d.mean} · sum={d.rawSum} · {d.answeredCount}/{d.itemCount} items
                  </div>
                </div>
              ))}
            </div>
          )}

          {!finished.declined && Object.keys(finished.scores.computed).length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {Object.entries(finished.scores.computed).map(([k, v]) => (
                <div
                  key={k}
                  className="rounded-md border border-[var(--border)] bg-[var(--accent-soft)] px-3 py-1.5 font-mono text-xs text-[var(--accent)]"
                >
                  {k}: <span className="font-semibold tabular-nums">{v}</span>
                </div>
              ))}
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4">
            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  `${scale.definition.scale_info.code}-${subjectNum}.csv`,
                  formatSubmissionAsCsv(finished),
                  'text/csv',
                )
              }
              className="btn-press flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              <DownloadSimple size={14} />
              Download CSV
            </button>
            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  `${scale.definition.scale_info.code}-${subjectNum}.json`,
                  JSON.stringify(finished, null, 2),
                  'application/json',
                )
              }
              className="btn-press rounded-md border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-xs font-medium hover:border-[var(--border-strong)]"
            >
              Download JSON
            </button>
            {onExit && (
              <button
                type="button"
                onClick={onExit}
                className="btn-press ml-auto rounded-md border border-[var(--border)] px-3.5 py-2 text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                Back to Scales
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!currentQ) return null;

  const headText = scale.definition.likert_options?.question_head
    ? resolveScaleString(scale, scale.definition.likert_options.question_head, lang)
    : '';
  const questionText = resolveScaleString(scale, currentQ.text_key, lang);
  const currentVal = responses[currentQ.id];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col px-4 py-8 sm:px-6">
      {/* Progress */}
      <div className="mb-6">
        <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
          <span className="font-medium text-[var(--ink)]">{scale.definition.scale_info.name}</span>
          <span className="font-mono tabular-nums">
            {stepIdx + 1} / {visibleQuestions.length}
          </span>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
          <div
            className="h-full w-full origin-left rounded-full bg-[var(--accent)] transition-transform duration-200 ease-[var(--ease-out)]"
            style={{ transform: `scaleX(${Math.max(0, Math.min(1, progressPct / 100))})` }}
          />
        </div>
      </div>

      {/* Question Card */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8">
        {currentQ.type === 'likert' && headText && (
          <p className="mb-2 text-xs font-medium text-[var(--ink-muted)]">{headText}</p>
        )}

        <div className="whitespace-pre-line text-base font-medium leading-relaxed text-[var(--ink)] sm:text-lg">
          {questionText}
        </div>

        {/* Consent Gate (passes fresh response object synchronously; advances if more questions follow) */}
        {isConsent && (
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              onClick={() => {
                const nextResponses = { ...responses, [currentQ.id]: true };
                setResponses(nextResponses);
                if (stepIdx < visibleQuestions.length - 1) {
                  setStepIdx((i) => i + 1);
                } else {
                  submitFinal(false, nextResponses);
                }
              }}
              className="btn-press flex-1 rounded-md bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              {resolveScaleString(scale, currentQ.accept_key, lang) || 'I Consent & Continue'}
            </button>
            <button
              type="button"
              onClick={() => {
                const nextResponses = { ...responses, [currentQ.id]: false };
                setResponses(nextResponses);
                submitFinal(true, nextResponses);
              }}
              className="btn-press rounded-md border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-medium text-[var(--ink-muted)] hover:border-[var(--err)] hover:text-[var(--err)]"
            >
              {resolveScaleString(scale, currentQ.decline_key, lang) || 'Decline & Exit'}
            </button>
          </div>
        )}

        {/* Likert */}
        {currentQ.type === 'likert' && (() => {
          const range = resolveLikertRange(scale.definition, currentQ);
          const labels = currentQ.labels ?? scale.definition.likert_options?.labels ?? [];
          return (
            <div className="mt-6 space-y-2">
              <div
                role="radiogroup"
                aria-label={questionText}
                className="grid grid-cols-1 gap-2 sm:grid-cols-5"
              >
                {Array.from({ length: range.points }, (_, i) => {
                  const val = range.min + i;
                  const lbl = labels[i] ? resolveScaleString(scale, labels[i], lang) : String(val);
                  const selected = currentVal === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setAnswer(currentQ.id, val)}
                      className={`btn-press flex flex-col items-center justify-between gap-1.5 rounded-lg border px-2 py-3 text-center ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="font-mono text-sm font-semibold tabular-nums">{val}</span>
                      <span className="text-[11px] leading-tight text-[var(--ink-muted)]">{lbl}</span>
                    </button>
                  );
                })}
              </div>
              <p className="pt-1 text-center text-[11px] text-[var(--ink-muted)]">
                Tip: press <kbd>1</kbd>–<kbd>{range.points}</kbd> to select and <kbd>Enter</kbd> for next.
              </p>
            </div>
          );
        })()}

        {/* Visual Analog Scale (VAS) */}
        {currentQ.type === 'vas' && (() => {
          const min = currentQ.min ?? 0;
          const max = currentQ.max ?? 100;
          const step = currentQ.step ?? 1;
          const numVal = typeof currentVal === 'number' ? currentVal : Math.round((min + max) / 2);
          const leftLbl = currentQ.labels?.[0] ? resolveScaleString(scale, currentQ.labels[0], lang) : String(min);
          const rightLbl = currentQ.labels?.[1] ? resolveScaleString(scale, currentQ.labels[1], lang) : String(max);
          return (
            <div className="mt-8">
              <div className="mb-3 flex items-center justify-between font-mono text-sm font-semibold tabular-nums text-[var(--accent)]">
                <span className="text-xs font-normal text-[var(--ink-muted)]">{leftLbl}</span>
                <span>{typeof currentVal === 'number' ? numVal : '—'}</span>
                <span className="text-xs font-normal text-[var(--ink-muted)]">{rightLbl}</span>
              </div>
              <input
                type="range"
                aria-label={questionText}
                min={min}
                max={max}
                step={step}
                value={numVal}
                onChange={(e) => setAnswer(currentQ.id, Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-[var(--accent)]"
              />
              <div className="mt-2 flex justify-between font-mono text-[10px] tabular-nums text-[var(--ink-muted)]">
                <span>{min}</span>
                <span>{Math.round((min + max) / 2)}</span>
                <span>{max}</span>
              </div>
            </div>
          );
        })()}

        {/* Multiple choice */}
        {currentQ.type === 'multi' && (
          <div className="mt-6 space-y-2">
            {(currentQ.options ?? []).map((opt) => {
              const selected = currentVal === opt.value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => setAnswer(currentQ.id, opt.value)}
                  className={`btn-press flex w-full items-center justify-between rounded-lg border px-4 py-2.5 text-left text-sm ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <span>{resolveScaleString(scale, opt.label_key, lang)}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Multi-select */}
        {currentQ.type === 'multiselect' && (
          <div className="mt-6 space-y-2">
            {(currentQ.options ?? []).map((opt) => {
              const arr = Array.isArray(currentVal) ? currentVal : [];
              const sVal = String(opt.value);
              const checked = arr.includes(sVal);
              return (
                <button
                  key={sVal}
                  type="button"
                  onClick={() => {
                    const next = checked ? arr.filter((x) => x !== sVal) : [...arr, sVal];
                    setAnswer(currentQ.id, next);
                  }}
                  className={`btn-press flex w-full items-center gap-2.5 rounded-lg border px-4 py-2.5 text-left text-sm ${
                    checked
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <span className="font-mono text-xs">{checked ? '[x]' : '[ ]'}</span>
                  <span>{resolveScaleString(scale, opt.label_key, lang)}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Short / Long Answer */}
        {currentQ.type === 'short' && (
          <input
            type="text"
            value={typeof currentVal === 'string' ? currentVal : ''}
            onChange={(e) => setAnswer(currentQ.id, e.target.value)}
            placeholder="Type your response..."
            className="mt-6 w-full rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-sm text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />
        )}
        {currentQ.type === 'long' && (
          <textarea
            rows={4}
            value={typeof currentVal === 'string' ? currentVal : ''}
            onChange={(e) => setAnswer(currentQ.id, e.target.value)}
            placeholder="Type your response..."
            className="mt-6 w-full rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-sm text-[var(--ink)] outline-none focus:border-[var(--accent)]"
          />
        )}

        {/* Navigation footer */}
        {!isConsent && (
          <div className="mt-8 flex items-center justify-between border-t border-[var(--border)] pt-4">
            <button
              type="button"
              disabled={stepIdx === 0}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              className="btn-press flex items-center gap-1.5 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] disabled:opacity-40"
            >
              <ArrowLeft size={13} />
              Previous
            </button>

            <button
              type="button"
              disabled={!canAdvance}
              onClick={handleNext}
              className="btn-press flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              <span>{stepIdx === visibleQuestions.length - 1 ? 'Submit' : 'Next'}</span>
              <ArrowRight size={13} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
