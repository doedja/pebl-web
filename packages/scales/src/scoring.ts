import type {
  OpenScalePackage,
  ScaleDefinition,
  ScaleDimension,
  ScaleDimensionScore,
  ScaleQuestion,
  ScaleQuestionType,
  ScaleResponseValue,
  ScaleScoreResult,
  ScaleSubmission,
} from './types.js';

export function resolveLikertRange(def: ScaleDefinition, q: ScaleQuestion): { min: number; max: number; points: number } {
  const opts = def.likert_options;
  const points = q.points ?? opts?.points ?? 5;
  const rawMin = q.min ?? opts?.min ?? -1;
  const rawMax = q.max ?? opts?.max ?? -1;
  if (rawMin >= 0 && rawMax > rawMin) {
    return { min: rawMin, max: rawMax, points };
  }
  if (rawMin !== -1 && rawMax !== -1 && rawMax > rawMin) {
    return { min: rawMin, max: rawMax, points };
  }
  return points === 2 ? { min: 0, max: 1, points } : { min: 1, max: points, points };
}

export function shouldShowQuestion(
  q: ScaleQuestion,
  responses: Record<string, ScaleResponseValue>,
): boolean {
  if (!q.show_if) return true;
  const val = responses[q.show_if.question_id];
  if (q.show_if.equals !== undefined && val !== q.show_if.equals) return false;
  if (q.show_if.not_equals !== undefined && val === q.show_if.not_equals) return false;
  if (q.show_if.gt !== undefined && (typeof val !== 'number' || val <= q.show_if.gt)) return false;
  if (q.show_if.lt !== undefined && (typeof val !== 'number' || val >= q.show_if.lt)) return false;
  return true;
}

export function resolveScaleString(pkg: OpenScalePackage, key: string | undefined, lang: string): string {
  if (!key) return '';
  const l = lang.toLowerCase();
  return pkg.translations[l]?.[key] ?? pkg.translations['en']?.[key] ?? key;
}

// Pure TS CSP-safe recursive-descent arithmetic expression parser (zero eval / Function!).
// Supports +, -, *, /, unary -, parentheses, numeric literals, identifiers, and mean/sum/min/max(...).
export function evalSafeExpression(expr: string, env: Record<string, number>): number {
  const tokens: Array<{ t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string }> = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const start = i;
      while (i < expr.length && /[0-9.]/.test(expr[i])) i++;
      const n = Number(expr.slice(start, i));
      if (!Number.isFinite(n)) throw new Error(`Invalid number literal in formula: ${expr.slice(start, i)}`);
      tokens.push({ t: 'num', v: n });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i])) i++;
      tokens.push({ t: 'id', v: expr.slice(start, i) });
      continue;
    }
    if ('+-*/(),'.includes(ch)) {
      tokens.push({ t: 'op', v: ch });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in formula "${expr}"`);
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (peek()?.t === 'op' && (peek()!.v === '+' || peek()!.v === '-')) {
      const op = next()!.v;
      const right = parseMulDiv();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parseUnary();
    while (peek()?.t === 'op' && (peek()!.v === '*' || peek()!.v === '/')) {
      const op = next()!.v;
      const right = parseUnary();
      if (op === '/') {
        if (right === 0) throw new Error(`Division by zero in formula "${expr}"`);
        left /= right;
      } else {
        left *= right;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    if (peek()?.t === 'op' && peek()!.v === '-') {
      next();
      return -parseUnary();
    }
    if (peek()?.t === 'op' && peek()!.v === '+') {
      next();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) throw new Error(`Unexpected end of formula "${expr}"`);
    if (tok.t === 'num') {
      next();
      return tok.v;
    }
    if (tok.t === 'op' && tok.v === '(') {
      next();
      const val = parseAddSub();
      if (peek()?.t !== 'op' || peek()!.v !== ')') {
        throw new Error(`Unclosed "(" in formula "${expr}"`);
      }
      next();
      return val;
    }
    if (tok.t === 'id') {
      next();
      if (peek()?.t === 'op' && peek()!.v === '(') {
        next();
        const args: number[] = [];
        if (!(peek()?.t === 'op' && peek()!.v === ')')) {
          while (true) {
            args.push(parseAddSub());
            if (peek()?.t === 'op' && peek()!.v === ',') { next(); continue; }
            break;
          }
        }
        if (peek()?.t !== 'op' || peek()!.v !== ')') {
          throw new Error(`Expected ")" after ${tok.v}(...)`);
        }
        next();
        const fn = tok.v.toLowerCase();
        if (args.length === 0) return 0;
        if (fn === 'mean') return args.reduce((a, b) => a + b, 0) / args.length;
        if (fn === 'sum') return args.reduce((a, b) => a + b, 0);
        if (fn === 'min') return Math.min(...args);
        if (fn === 'max') return Math.max(...args);
        throw new Error(`Unknown function "${tok.v}" in formula`);
      }
      if (!(tok.v in env)) {
        throw new Error(`Unknown variable "${tok.v}" in formula "${expr}"`);
      }
      return env[tok.v];
    }
    throw new Error(`Unexpected token "${String(tok.v)}" in formula "${expr}"`);
  };

  const value = parseAddSub();
  if (pos !== tokens.length) {
    throw new Error(`Unexpected trailing token in formula "${expr}"`);
  }
  if (!Number.isFinite(value)) {
    throw new Error(`Formula "${expr}" produced non-finite result`);
  }
  return Math.round(value * 1000) / 1000;
}

export function scoreScale(
  def: ScaleDefinition,
  responses: Record<string, ScaleResponseValue>,
): ScaleScoreResult {
  const itemScores: Record<string, number> = {};
  const dimBuckets: Record<string, { total: number; answered: number; values: number[] }> = {};
  const scoringErrors: string[] = [];

  for (const dim of def.dimensions ?? []) {
    dimBuckets[dim.id] = { total: 0, answered: 0, values: [] };
  }

  let allSum = 0;
  let allCount = 0;

  for (const q of def.questions) {
    if (q.type === 'inst' || q.type === 'consent' || q.type === 'short' || q.type === 'long') continue;
    if (!shouldShowQuestion(q, responses)) continue;

    const raw = responses[q.id];
    let numeric: number | null = null;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      numeric = raw;
    } else if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) {
      numeric = Number(raw);
    }

    if (q.dimensions) {
      for (const dimId of q.dimensions) {
        if (!dimBuckets[dimId]) dimBuckets[dimId] = { total: 0, answered: 0, values: [] };
        dimBuckets[dimId].total++;
      }
    }

    if (numeric === null) continue;

    let scored = numeric;
    if (q.reverse) {
      if (q.type === 'vas') {
        const min = q.min ?? 0;
        const max = q.max ?? 100;
        scored = min + max - numeric;
      } else {
        const { min, max } = resolveLikertRange(def, q);
        scored = min + max - numeric;
      }
    }

    itemScores[q.id] = scored;
    allSum += scored;
    allCount++;

    if (q.dimensions) {
      for (const dimId of q.dimensions) {
        dimBuckets[dimId].answered++;
        dimBuckets[dimId].values.push(scored);
      }
    }
  }

  const dimensions: Record<string, ScaleDimensionScore> = {};
  const env: Record<string, number> = {
    total_sum: allSum,
    total_mean: allCount > 0 ? allSum / allCount : 0,
  };

  for (const dim of def.dimensions ?? []) {
    const b = dimBuckets[dim.id] ?? { total: 0, answered: 0, values: [] };
    const sum = b.values.reduce((acc, v) => acc + v, 0);
    const mean = b.values.length > 0 ? sum / b.values.length : 0;
    const primary =
      dim.scoring === 'sum'
        ? sum
        : dim.scoring === 'min'
          ? Math.min(...(b.values.length ? b.values : [0]))
          : dim.scoring === 'max'
            ? Math.max(...(b.values.length ? b.values : [0]))
            : dim.scoring === 'count'
              ? b.values.length
              : mean;
    let transformed = primary;
    if (dim.transform === 'sus_0_100') {
      const susAdjusted = b.values.reduce((acc, v) => acc + (v - 1), 0);
      transformed = Math.round(susAdjusted * 2.5 * 100) / 100;
    } else if (dim.transform === 'percent') {
      transformed = Math.round(primary * 100) / 100;
    } else {
      transformed = Math.round(primary * 1000) / 1000;
    }
    dimensions[dim.id] = {
      id: dim.id,
      name: dim.name,
      abbreviation: dim.abbreviation,
      rawSum: Math.round(sum * 1000) / 1000,
      mean: Math.round(mean * 1000) / 1000,
      transformedScore: transformed,
      itemCount: b.total,
      answeredCount: b.answered,
    };
    env[dim.id] = transformed;
  }

  const computed: Record<string, number> = {};
  for (const cv of def.computed ?? []) {
    try {
      const val = evalSafeExpression(cv.expression, env);
      computed[cv.id] = val;
      env[cv.id] = val;
    } catch (err) {
      scoringErrors.push(`Computed "${cv.id}": ${(err as Error).message}`);
    }
  }

  return {
    dimensions,
    itemScores,
    computed,
    totalSum: Math.round(allSum * 1000) / 1000,
    totalMean: allCount > 0 ? Math.round((allSum / allCount) * 1000) / 1000 : 0,
    ...(scoringErrors.length > 0 ? { scoringErrors } : {}),
  };
}

export function formatSubmissionAsCsv(sub: ScaleSubmission): string {
  const keys = Object.keys(sub.responses);
  const dimKeys = Object.keys(sub.scores.dimensions);
  const computedKeys = Object.keys(sub.scores.computed);
  const headers = [
    'subject',
    'scale',
    'language',
    'completed_at',
    'duration_ms',
    'declined',
    ...keys,
    ...dimKeys.map((d) => `score_${d}`),
    ...computedKeys.map((c) => `computed_${c}`),
    'total_sum',
    'total_mean',
  ];
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const row = [
    sub.subjectNum,
    sub.scaleCode,
    sub.language,
    sub.completedAt,
    sub.durationMs,
    sub.declined ? 1 : 0,
    ...keys.map((k) =>
      Array.isArray(sub.responses[k]) ? (sub.responses[k] as string[]).join(';') : sub.responses[k],
    ),
    ...dimKeys.map((d) => sub.scores.dimensions[d].transformedScore),
    ...computedKeys.map((c) => sub.scores.computed[c]),
    sub.scores.totalSum,
    sub.scores.totalMean,
  ];
  return headers.map(esc).join(',') + '\n' + row.map(esc).join(',') + '\n';
}

const VALID_TYPES = new Set<ScaleQuestionType>([
  'likert',
  'multi',
  'multiselect',
  'vas',
  'short',
  'long',
  'inst',
  'consent',
]);

/**
 * Validates and normalizes either our native `OpenScalePackage` OR upstream PEBL 2.4 `.osd`
 * JSON definitions (`osd_version`, `definition.items`, `definition.scoring` with `sum_coded`/`mean_coded`
 * and negative item reverse-coding weights).
 */
export function normalizeOpenScaleJson(raw: unknown): OpenScalePackage {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Scale JSON must be an object.');
  }
  const obj = raw as Record<string, unknown>;
  const def = obj.definition as Record<string, unknown> | undefined;
  if (!def || typeof def !== 'object') {
    throw new Error('Invalid OpenScales definition: missing "definition" object.');
  }
  const info = def.scale_info as Record<string, unknown> | undefined;
  if (!info || typeof info.code !== 'string' || !info.code.trim()) {
    throw new Error('Invalid OpenScales definition: missing "definition.scale_info.code".');
  }

  // Case 1: Already in native `questions[]` format
  if (Array.isArray(def.questions)) {
    const translations =
      obj.translations && typeof obj.translations === 'object'
        ? (obj.translations as Record<string, Record<string, string>>)
        : { en: {} };
    return {
      definition: def as unknown as ScaleDefinition,
      translations,
    };
  }

  // Case 2: Upstream PEBL 2.4 OSD format (`definition.items[]` + `definition.scoring`)
  if (Array.isArray(def.items)) {
    const scoringMap =
      def.scoring && typeof def.scoring === 'object'
        ? (def.scoring as Record<string, { method?: string; items?: Record<string, number> | string[]; description?: string }>)
        : {};

    const dimById = new Map<string, ScaleDimension>();
    const rawDims = Array.isArray(def.dimensions) ? (def.dimensions as Array<Record<string, unknown>>) : [];
    for (const d of rawDims) {
      const id = String(d.id ?? '');
      if (!id) continue;
      dimById.set(id, {
        id,
        name: String(d.name ?? id),
        description: d.description ? String(d.description) : undefined,
        scoring: 'mean',
      });
    }

    const itemDims = new Map<string, string[]>();
    const itemReverse = new Set<string>();

    for (const [dimId, rule] of Object.entries(scoringMap)) {
      const existing = dimById.get(dimId) ?? { id: dimId, name: dimId, description: rule.description };
      const method = String(rule.method ?? '').toLowerCase();
      if (method.includes('sum')) existing.scoring = 'sum';
      else if (method.includes('mean') || method.includes('avg')) existing.scoring = 'mean';
      else if (method === 'min') existing.scoring = 'min';
      else if (method === 'max') existing.scoring = 'max';
      else if (method === 'count') existing.scoring = 'count';
      else if (method) {
        throw new Error(`Unsupported upstream OSD scoring method "${rule.method}" in dimension "${dimId}".`);
      }
      dimById.set(dimId, existing);

      if (Array.isArray(rule.items)) {
        for (const itemId of rule.items) {
          const list = itemDims.get(itemId) ?? [];
          if (!list.includes(dimId)) list.push(dimId);
          itemDims.set(itemId, list);
        }
      } else if (rule.items && typeof rule.items === 'object') {
        for (const [itemId, weight] of Object.entries(rule.items)) {
          const list = itemDims.get(itemId) ?? [];
          if (!list.includes(dimId)) list.push(dimId);
          itemDims.set(itemId, list);
          if (typeof weight === 'number' && weight < 0) {
            itemReverse.add(itemId);
          }
        }
      }
    }

    const questions: ScaleQuestion[] = (def.items as Array<Record<string, unknown>>).map((it, idx) => {
      const id = String(it.id ?? `item_${idx + 1}`);
      const rawType = String(it.type ?? 'likert').toLowerCase();
      const type: ScaleQuestionType = VALID_TYPES.has(rawType as ScaleQuestionType)
        ? (rawType as ScaleQuestionType)
        : rawType === 'multiple_choice'
          ? 'multi'
          : rawType === 'multi_select'
            ? 'multiselect'
            : rawType === 'text' || rawType === 'short_answer'
              ? 'short'
              : rawType === 'long_answer'
                ? 'long'
                : 'likert';
      return {
        id,
        type,
        text_key: String(it.text_key ?? id),
        required: it.required !== false,
        dimensions: itemDims.get(id),
        reverse: Boolean(it.reverse) || itemReverse.has(id),
        min: typeof it.min === 'number' ? it.min : undefined,
        max: typeof it.max === 'number' ? it.max : undefined,
        points: typeof it.points === 'number' ? it.points : undefined,
      };
    });

    const translations =
      obj.translations && typeof obj.translations === 'object'
        ? (obj.translations as Record<string, Record<string, string>>)
        : { en: {} };

    return {
      definition: {
        scale_info: {
          name: String(info.name ?? info.code),
          code: String(info.code),
          description: String(info.description ?? ''),
          citation: info.citation ? String(info.citation) : undefined,
          version: String(info.version ?? '1.0'),
          url: info.url ? String(info.url) : undefined,
          category: 'OSD Imported',
        },
        likert_options: def.likert_options as ScaleDefinition['likert_options'],
        dimensions: Array.from(dimById.values()),
        questions,
      },
      translations,
    };
  }

  throw new Error('Invalid OpenScales definition: expected either "questions" or upstream "items" array.');
}
