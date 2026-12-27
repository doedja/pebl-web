import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  STARTER_SCALES,
  evalSafeExpression,
  formatSubmissionAsCsv,
  normalizeOpenScaleJson,
  resolveScaleString,
  scoreScale,
} from '../index.js';

describe('@pebl-web/scales', () => {
  it('scores SUS correctly with alternating reverse coding (all-5 -> 50, optimal -> 100)', () => {
    const sus = STARTER_SCALES.find((s) => s.definition.scale_info.code === 'sus')!;
    const allFives: Record<string, number> = {};
    for (let i = 1; i <= 10; i++) allFives[`sus${i}`] = 5;
    assert.equal(scoreScale(sus.definition, allFives).dimensions['SUS'].transformedScore, 50);

    const optimal: Record<string, number> = {};
    for (let i = 1; i <= 10; i++) optimal[`sus${i}`] = i % 2 === 1 ? 5 : 1;
    assert.equal(scoreScale(sus.definition, optimal).dimensions['SUS'].transformedScore, 100);
  });

  it('scores PSS-10 with custom 0..4 range and reverse-coded items 4,5,7,8', () => {
    const pss = STARTER_SCALES.find((s) => s.definition.scale_info.code === 'pss10')!;
    const resp: Record<string, number> = {};
    for (let i = 1; i <= 10; i++) resp[`p${i}`] = [4, 5, 7, 8].includes(i) ? 0 : 4;
    assert.equal(scoreScale(pss.definition, resp).dimensions['PSS'].transformedScore, 40);
  });

  it('scores Grit-S subscales and computed GRIT_TOTAL variable', () => {
    const grit = STARTER_SCALES.find((s) => s.definition.scale_info.code === 'grit')!;
    const resp = { g1: 1, g2: 5, g3: 1, g4: 5, g5: 1, g6: 5, g7: 1, g8: 5 };
    const result = scoreScale(grit.definition, resp);
    assert.equal(result.dimensions['COI'].mean, 5);
    assert.equal(result.dimensions['POE'].mean, 5);
    assert.equal(result.computed['GRIT_TOTAL'], 5);
  });

  it('resolves multilingual translations and exports CSV', () => {
    const consent = STARTER_SCALES.find((s) => s.definition.scale_info.code === 'demo-nimh')!;
    assert.equal(resolveScaleString(consent, 'accept_label', 'es'), 'Acepto y continuar');
    const csv = formatSubmissionAsCsv({
      id: 's1',
      scaleCode: 'demo-nimh',
      scaleName: 'Consent',
      subjectNum: '101',
      language: 'en',
      completedAt: '2026-12-27T00:00:00Z',
      durationMs: 1200,
      responses: { consent_1: true },
      scores: { dimensions: {}, itemScores: {}, computed: {}, totalSum: 0, totalMean: 0 },
    });
    assert.ok(csv.includes('101,demo-nimh,en'));
  });

  it('evaluates formulas safely without Function() and exports computed_* CSV columns', () => {
    assert.equal(evalSafeExpression('mean(A, B) * 2 + 1', { A: 3, B: 5 }), 9);
    const grit = STARTER_SCALES.find((s) => s.definition.scale_info.code === 'grit')!;
    const resp = { g1: 1, g2: 5, g3: 1, g4: 5, g5: 1, g6: 5, g7: 1, g8: 5 };
    const scores = scoreScale(grit.definition, resp);
    assert.equal(scores.scoringErrors, undefined);
    const csv = formatSubmissionAsCsv({
      id: 'g1',
      scaleCode: 'grit',
      scaleName: 'Grit-S',
      subjectNum: '101',
      language: 'en',
      completedAt: '2026-12-27T00:00:00Z',
      durationMs: 500,
      responses: resp,
      scores,
    });
    assert.ok(csv.split('\n')[0].includes('computed_GRIT_TOTAL'));
  });

  it('adapts real upstream PEBL 2.4 SAMPLE.osd format with negative item weights', () => {
    const upstreamOsd = {
      osd_version: '1.0',
      definition: {
        scale_info: { name: 'Sample', code: 'SAMPLE', version: '1.0', description: 'demo' },
        likert_options: { points: 5, labels: ['l1', 'l2', 'l3', 'l4', 'l5'] },
        dimensions: [{ id: 'satisfaction', name: 'Satisfaction' }],
        scoring: {
          satisfaction: { method: 'sum_coded', items: { q1: 1, q2: -1 } },
        },
        items: [
          { id: 'q1', type: 'likert', text_key: 'q1' },
          { id: 'q2', type: 'likert', text_key: 'q2' },
        ],
      },
    };
    const pkg = normalizeOpenScaleJson(upstreamOsd);
    assert.equal(pkg.definition.questions.length, 2);
    assert.equal(pkg.definition.questions[1].reverse, true);
    const res = scoreScale(pkg.definition, { q1: 5, q2: 1 });
    assert.equal(res.dimensions['satisfaction'].rawSum, 10);
  });
});
