import { createZip, readZip, strFromU8, strToU8 } from './zip.js';
import type { OpenScalePackage } from '@pebl-web/scales';
import type { ChainDefinition, ParameterVariant, StudyInfo, StudyTestEntry } from './types.js';

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'study'
  );
}

function uniqueSlug(base: string, used: Set<string>): string {
  let candidate = slugify(base);
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let n = 2;
  while (used.has(`${candidate}-${n}`)) n++;
  const final = `${candidate}-${n}`;
  used.add(final);
  return final;
}

export async function exportStudySnapshotZip(study: StudyInfo): Promise<Uint8Array> {
  const root = slugify(study.study_name);
  const files: Record<string, Uint8Array> = {};

  const infoPayload = {
    snapshot_schema_version: 2,
    study_name: study.study_name,
    description: study.description,
    version: study.version,
    created_date: study.created_date,
    modified_date: new Date().toISOString(),
    author: study.author,
    study_token: study.study_token,
    tests: study.tests.map((t) => ({
      test_name: t.test_name,
      test_path: t.test_path || `tests/${t.test_name}`,
      included: t.included,
      lsl_enabled: t.lsl_enabled ?? false,
      lsl_stream_name: t.lsl_stream_name ?? '',
      variants: t.variants,
    })),
  };

  files[`${root}/study-info.json`] = strToU8(JSON.stringify(infoPayload, null, 2));

  // Deduplicate chain filenames so "Session A" and "session-a" never collide!
  const usedChains = new Set<string>();
  for (const chain of study.chains) {
    const chainSlug = uniqueSlug(chain.chain_name, usedChains);
    files[`${root}/chains/${chainSlug}.json`] = strToU8(JSON.stringify(chain, null, 2));
  }

  for (const test of study.tests) {
    const usedVariants = new Set<string>();
    for (const variant of test.variants) {
      const vSlug = uniqueSlug(variant.id || variant.name, usedVariants);
      files[`${root}/tests/${test.test_name}/params/${test.test_name}-${vSlug}.par.json`] = strToU8(
        JSON.stringify({ _variant_id: variant.id, _variant_name: variant.name, ...variant.values }, null, 2),
      );
    }
  }

  // Only export scales actually referenced by this study's chains (prevents leaking unrelated scales!)
  const referencedScaleCodes = new Set<string>();
  for (const chain of study.chains) {
    for (const item of chain.items) {
      if ((item.item_type === 'scale' || item.item_type === 'consent') && item.scale_code) {
        referencedScaleCodes.add(item.scale_code);
      }
    }
  }

  const scopedScales = (study.scales ?? []).filter((sc) =>
    referencedScaleCodes.size === 0 ? true : referencedScaleCodes.has(sc.definition.scale_info.code),
  );

  for (const scale of scopedScales) {
    const code = scale.definition.scale_info.code;
    files[`${root}/scales/definitions/${code}.json`] = strToU8(
      JSON.stringify(scale.definition, null, 2),
    );
    for (const [lang, dict] of Object.entries(scale.translations)) {
      files[`${root}/scales/translations/${code}.pbl-${lang}.json`] = strToU8(
        JSON.stringify(dict, null, 2),
      );
    }
  }

  return createZip(files);
}

export async function importStudySnapshotZip(zipBytes: Uint8Array): Promise<StudyInfo> {
  if (zipBytes.byteLength > MAX_ZIP_UNCOMPRESSED_BYTES) {
    throw new Error('Snapshot archive exceeds 50 MB safety limit.');
  }

  const entries = await readZip(zipBytes, {
    maxEntries: MAX_ZIP_ENTRIES,
    maxTotalBytes: MAX_ZIP_UNCOMPRESSED_BYTES,
  });
  const paths = Object.keys(entries).sort();

  const infoPath = paths.find((p) => p.endsWith('study-info.json'));
  if (!infoPath) {
    throw new Error('Invalid PEBL Study snapshot: missing study-info.json.');
  }

  const rawInfo = JSON.parse(strFromU8(entries[infoPath])) as Omit<Partial<StudyInfo>, 'tests'> & {
    tests?: Array<Record<string, unknown>>;
  };
  const rootPrefix = infoPath.slice(0, infoPath.length - 'study-info.json'.length);

  // Strict chain parsing — never silently swallow malformed chain JSON!
  const chains: ChainDefinition[] = [];
  for (const p of paths) {
    if (p.startsWith(`${rootPrefix}chains/`) && p.endsWith('.json')) {
      const parsed = JSON.parse(strFromU8(entries[p])) as Partial<ChainDefinition>;
      if (!parsed.chain_name || !Array.isArray(parsed.items)) {
        throw new Error(`Malformed chain file in snapshot: ${p}`);
      }
      chains.push({
        chain_name: parsed.chain_name,
        description: parsed.description ?? '',
        items: parsed.items,
      });
    }
  }

  // Normalize upstream `tests[].parameter_variants` and reconstruct variants from `.par.json`
  const tests: StudyTestEntry[] = (rawInfo.tests ?? []).map((t) => {
    const testName = String(t.test_name ?? '');
    const rawVars = Array.isArray(t.variants)
      ? (t.variants as ParameterVariant[])
      : Array.isArray(t.parameter_variants)
        ? (t.parameter_variants as Array<Record<string, unknown>>).map((pv) => ({
            id: String(pv.name ?? pv.id ?? 'default'),
            name: String(pv.name ?? pv.id ?? 'Default'),
            values: (pv.values as Record<string, string | number | boolean>) ?? {},
          }))
        : [];
    return {
      test_name: testName,
      test_path: String(t.test_path ?? `tests/${testName}`),
      included: t.included !== false,
      variants: rawVars,
      lsl_enabled: Boolean(t.lsl_enabled),
      lsl_stream_name: t.lsl_stream_name ? String(t.lsl_stream_name) : undefined,
    };
  });

  // Reconstruct any standalone `.par.json` files if test entry didn't already carry them
  for (const p of paths) {
    const m = p.match(/tests\/([^/]+)\/params\/([^/]+)\.par\.json$/);
    if (!m) continue;
    const [, testName, rawBase] = m;
    const content = JSON.parse(strFromU8(entries[p])) as Record<string, unknown>;
    const variantId = String(content._variant_id ?? rawBase);
    const variantName = String(content._variant_name ?? rawBase);
    const values: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(content)) {
      if (k.startsWith('_variant_')) continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') values[k] = v;
    }
    let testEntry = tests.find((t) => t.test_name === testName);
    if (!testEntry) {
      testEntry = { test_name: testName, test_path: `tests/${testName}`, included: true, variants: [] };
      tests.push(testEntry);
    }
    if (!testEntry.variants.some((v) => v.id === variantId)) {
      testEntry.variants.push({ id: variantId, name: variantName, values });
    }
  }

  const scaleDefs = new Map<string, OpenScalePackage['definition']>();
  const scaleTrans = new Map<string, Record<string, Record<string, string>>>();
  for (const p of paths) {
    const defMatch = p.match(/scales\/definitions\/([^/]+)\.json$/);
    if (defMatch) {
      scaleDefs.set(defMatch[1], JSON.parse(strFromU8(entries[p])));
    }
    const transMatch = p.match(/scales\/translations\/([^/]+)\.pbl-([a-z]{2})\.json$/i);
    if (transMatch) {
      const code = transMatch[1];
      const lang = transMatch[2].toLowerCase();
      const dict = JSON.parse(strFromU8(entries[p])) as Record<string, string>;
      const map = scaleTrans.get(code) ?? {};
      map[lang] = dict;
      scaleTrans.set(code, map);
    }
  }

  const scales: OpenScalePackage[] = [];
  for (const [code, def] of scaleDefs.entries()) {
    scales.push({
      definition: def,
      translations: scaleTrans.get(code) ?? {},
    });
  }

  const now = new Date().toISOString();
  return {
    id: `study-${Date.now().toString(36)}`,
    study_name: rawInfo.study_name ?? 'Imported Study',
    description: rawInfo.description ?? '',
    version: rawInfo.version ?? 1,
    created_date: rawInfo.created_date ?? now,
    modified_date: now,
    author: rawInfo.author ?? 'PEBL Web',
    study_token: rawInfo.study_token ?? '',
    tests,
    chains,
    scales: scales.length > 0 ? scales : undefined,
  };
}
