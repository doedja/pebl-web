import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STARTER_SCALES } from '@pebl-web/scales';
import {
  STARTER_STUDIES,
  exportStudySnapshotZip,
  mergeParamsWithVariant,
  parseLegacySchema,
  serializeLegacySchema,
  createZip,
  readZip,
  strFromU8,
  strToU8,
  importStudySnapshotZip,
} from '../index.js';

describe('@pebl-web/studies', () => {
  it('parses and serializes legacy .pbl.schema files', () => {
    const raw = '# comment\nblocks|4|Number of blocks\nuseBeep|true|Audio feedback\nstim|X|Target char\n';
    const parsed = parseLegacySchema(raw);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0].name, 'blocks');
    assert.equal(parsed[0].defaultValue, 4);
    assert.equal(parsed[0].type, 'number');
    assert.equal(parsed[1].name, 'useBeep');
    assert.equal(parsed[1].defaultValue, true);
    assert.equal(parsed[1].type, 'boolean');
    const merged = mergeParamsWithVariant(parsed, { blocks: 1 });
    assert.equal(merged.blocks, 1);
    assert.ok(serializeLegacySchema(parsed).includes('blocks|4|Number of blocks'));
  });

  it('round-trips a PEBL 2.4 .zip Study Snapshot with chains and scales', async () => {
    const study = {
      ...STARTER_STUDIES[0],
      // demo-nimh [0] and tlx [2] are referenced by STARTER_STUDIES[0]; sus [1] is not
      scales: [STARTER_SCALES[0], STARTER_SCALES[1], STARTER_SCALES[2]],
    };
    const zip = await exportStudySnapshotZip(study);
    assert.ok(zip.byteLength > 200);
    const reimported = await importStudySnapshotZip(zip);
    assert.equal(reimported.study_name, study.study_name);
    assert.equal(reimported.chains.length, study.chains.length);
    assert.equal(reimported.tests.length, study.tests.length);
    assert.equal(reimported.scales?.length, 2);
    assert.deepEqual(
      reimported.scales!.map((s) => s.definition.scale_info.code).sort(),
      ['demo-nimh', 'tlx'],
    );
  });

  it('deduplicates colliding chain names (Session A vs session-a) and scopes exported scales', async () => {
    const study = {
      ...STARTER_STUDIES[0],
      chains: [
        { chain_name: 'Session A', description: 'First', items: [{ id: 'a1', item_type: 'consent' as const, title: 'C', scale_code: 'demo-nimh' }] },
        { chain_name: 'session-a', description: 'Second', items: [{ id: 'b1', item_type: 'completion' as const, title: 'Done' }] },
      ],
      scales: [...STARTER_SCALES], // pass all 5; only demo-nimh is referenced!
    };
    const zip = await exportStudySnapshotZip(study);
    const reimported = await importStudySnapshotZip(zip);
    assert.equal(reimported.chains.length, 2);
    assert.deepEqual(
      reimported.chains.map((c) => c.chain_name).sort(),
      ['Session A', 'session-a'],
    );
    assert.equal(reimported.scales?.length, 1);
    assert.equal(reimported.scales![0].definition.scale_info.code, 'demo-nimh');
  });

  it('lazily initializes CRC-32 / UTF-8 codecs in zip.ts, round-trips store & deflate entries, and rejects corrupted payloads', async () => {
    const shortPayload = 'short-ok';
    const longPayload = 'trial,rt,acc\n' + Array.from({ length: 40 }, (_, i) => `${i + 1},${300 + i},1`).join('\n') + '\n';
    const archive = await createZip({
      'tiny.txt': strToU8(shortPayload),
      'data/trials.csv': strToU8(longPayload),
    });
    const extracted = await readZip(archive);
    assert.equal(strFromU8(extracted['tiny.txt']), shortPayload);
    assert.equal(strFromU8(extracted['data/trials.csv']), longPayload);

    // Corrupt a payload byte inside the stored entry and confirm CRC-32 catches it
    const corrupted = archive.slice();
    const marker = strToU8('short-ok');
    let idx = -1;
    for (let i = 0; i <= corrupted.length - marker.length; i++) {
      let match = true;
      for (let j = 0; j < marker.length; j++) {
        if (corrupted[i + j] !== marker[j]) { match = false; break; }
      }
      if (match) { idx = i; break; }
    }
    assert.ok(idx > 0);
    corrupted[idx] ^= 0xff;
    await assert.rejects(() => readZip(corrupted), /CRC-32 mismatch/);
  });
});
