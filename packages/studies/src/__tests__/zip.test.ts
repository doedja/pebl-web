import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createZip, readZip, strFromU8, strToU8 } from '../zip.js';

function refCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePseudoRandomBytes(len: number, seed = 42): Uint8Array {
  const buf = new Uint8Array(len);
  let s = seed >>> 0;
  for (let i = 0; i < len; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    buf[i] = (s >>> 24) & 0xff;
  }
  return buf;
}

describe('@pebl-web/studies zip', () => {
  it('round-trips an empty archive', async () => {
    const zip = await createZip({});
    assert.equal(zip.byteLength, 22);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    assert.equal(view.getUint32(0, true), 0x06054b50);
    const out = await readZip(zip);
    assert.deepEqual(out, {});
  });

  it('round-trips small, empty, stored, and deflated entries correctly', async () => {
    const empty = new Uint8Array(0);
    const tiny = strToU8('hi');
    const exact32 = strToU8('0123456789abcdef0123456789abcdef');
    const compressible = strToU8('sub,trial,rt\n'.repeat(200));
    const incompressible = makePseudoRandomBytes(2048, 99);

    const files = {
      'empty.txt': empty,
      'tiny.txt': tiny,
      'exact32.txt': exact32,
      'data/compressible.csv': compressible,
      'bin/random.bin': incompressible,
    };

    const zip = await createZip(files);
    // Compressible CSV should deflate well so archive is smaller than raw sum
    const rawSum =
      empty.byteLength +
      tiny.byteLength +
      exact32.byteLength +
      compressible.byteLength +
      incompressible.byteLength;
    assert.ok(zip.byteLength < rawSum, `Expected zip (${zip.byteLength}) < raw (${rawSum})`);

    // Verify local header methods: store (0) for <=32B & random, deflate (8) for compressible
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const methods: Record<string, number> = {};
    let off = 0;
    while (off + 30 <= zip.byteLength && view.getUint32(off, true) === 0x04034b50) {
      const method = view.getUint16(off + 8, true);
      const compLen = view.getUint32(off + 18, true);
      const nameLen = view.getUint16(off + 26, true);
      const extraLen = view.getUint16(off + 28, true);
      const name = strFromU8(zip.subarray(off + 30, off + 30 + nameLen));
      methods[name] = method;
      off += 30 + nameLen + extraLen + compLen;
    }
    assert.equal(methods['empty.txt'], 0);
    assert.equal(methods['tiny.txt'], 0);
    assert.equal(methods['exact32.txt'], 0);
    assert.equal(methods['data/compressible.csv'], 8);
    assert.equal(methods['bin/random.bin'], 0);

    const unpacked = await readZip(zip);
    assert.deepEqual(Object.keys(unpacked), Object.keys(files));
    for (const [k, expected] of Object.entries(files)) {
      assert.deepEqual(unpacked[k], expected, `Mismatch for ${k}`);
    }
  });

  it('supports string entries, subarray views, UTF-8 filenames, and preserves caller buffers', async () => {
    const backing = makePseudoRandomBytes(1024, 7);
    const subView = backing.subarray(128, 384);
    const subCopy = subView.slice();
    const utf8Name = 'études/données-日本語-test.csv';
    const utf8Text = 'sujet,réponse,note\n1,café,テスト\n'.repeat(20);

    const zip = await createZip({
      [utf8Name]: utf8Text,
      'empty-str.txt': '',
      'small-str.txt': 'ok',
      'slice.bin': subView,
    });

    // Caller's backing buffer and subarray must never be detached or mutated
    assert.equal(subView.byteLength, 256);
    assert.deepEqual(subView, subCopy);

    // Also verify readZip works when given a subarray with non-zero byteOffset
    const padded = new Uint8Array(zip.byteLength + 37);
    padded.set(zip, 19);
    const zipSlice = padded.subarray(19, 19 + zip.byteLength);

    const unpacked = await readZip(zipSlice);
    assert.equal(strFromU8(unpacked[utf8Name]), utf8Text);
    assert.equal(strFromU8(unpacked['empty-str.txt']), '');
    assert.equal(strFromU8(unpacked['small-str.txt']), 'ok');
    assert.deepEqual(unpacked['slice.bin'], subCopy);
  });

  it('verifies slice-by-8 CRC-32 bit-exactness across boundary lengths 0..72 and 4096', async () => {
    const lengths = [0, 1, 2, 3, 4, 7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65, 72, 4096];
    const files: Record<string, Uint8Array> = {};
    for (const len of lengths) {
      files[`len_${len}.bin`] = makePseudoRandomBytes(len, len + 100);
    }
    const zip = await createZip(files);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let off = 0;
    while (off + 30 <= zip.byteLength && view.getUint32(off, true) === 0x04034b50) {
      const crc = view.getUint32(off + 14, true);
      const compLen = view.getUint32(off + 18, true);
      const nameLen = view.getUint16(off + 26, true);
      const extraLen = view.getUint16(off + 28, true);
      const name = strFromU8(zip.subarray(off + 30, off + 30 + nameLen));
      assert.equal(crc, refCrc32(files[name]), `CRC mismatch for ${name}`);
      off += 30 + nameLen + extraLen + compLen;
    }
    const unpacked = await readZip(zip);
    assert.equal(Object.keys(unpacked).length, lengths.length);
  });

  it('round-trips a large 500-entry archive in deterministic order', async () => {
    const files: Record<string, Uint8Array | string> = {};
    const expected: Record<string, Uint8Array> = {};
    for (let i = 0; i < 500; i++) {
      const name = `task_${i % 10}/sub_${String(i).padStart(4, '0')}.csv`;
      if (i % 17 === 0) {
        const bin = makePseudoRandomBytes(64 + (i % 256), i + 1);
        files[name] = bin;
        expected[name] = bin;
      } else if (i % 23 === 0) {
        files[name] = '';
        expected[name] = new Uint8Array(0);
      } else {
        const txt = `sub,trial,rt\n${i},1,${300 + i}\n${i},2,${320 + i}\n`.repeat(1 + (i % 15));
        files[name] = i % 2 === 0 ? txt : strToU8(txt);
        expected[name] = strToU8(txt);
      }
    }

    const zip = await createZip(files);
    const unpacked = await readZip(zip, { maxEntries: 500, maxTotalBytes: 20 * 1024 * 1024 });
    assert.deepEqual(Object.keys(unpacked), Object.keys(expected));
    for (const [k, exp] of Object.entries(expected)) {
      assert.deepEqual(unpacked[k], exp, `Mismatch at ${k}`);
    }
  });

  it('falls back cleanly when browser Workers throw or fail (CSP-blocked path)', async () => {
    const g = globalThis as Record<string, unknown>;
    const hadWindow = 'window' in g;
    const origWindow = g.window;
    const hadWorker = 'Worker' in g;
    const origWorker = g.Worker;

    try {
      // Simulate CSP-blocked Worker constructor
      g.window = {};
      g.Worker = class BlockedWorker {
        constructor() {
          throw new Error('CSP blocked blob worker');
        }
      };

      const files: Record<string, string> = {};
      for (let i = 0; i < 70; i++) {
        files[`f_${i}.csv`] = `a,b\n${i},${i * 2}\n`.repeat(20);
      }
      const zip = await createZip(files);
      const unpacked = await readZip(zip);
      assert.equal(Object.keys(unpacked).length, 70);
      assert.equal(strFromU8(unpacked['f_0.csv']), files['f_0.csv']);
      assert.equal(strFromU8(unpacked['f_69.csv']), files['f_69.csv']);

      // Simulate runtime Worker error event + verify terminate() is called
      let terminatedCount = 0;
      g.Worker = class FailingWorker {
        private listeners = new Map<string, Set<(ev: unknown) => void>>();
        addEventListener(type: string, fn: (ev: unknown) => void) {
          if (!this.listeners.has(type)) this.listeners.set(type, new Set());
          this.listeners.get(type)!.add(fn);
        }
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          this.listeners.get(type)?.delete(fn);
        }
        postMessage() {
          queueMicrotask(() => {
            for (const fn of this.listeners.get('error') ?? []) {
              fn({ message: 'Simulated worker crash' });
            }
          });
        }
        terminate() {
          terminatedCount++;
        }
      };

      const zip2 = await createZip(files);
      assert.ok(terminatedCount > 0, 'Expected workers to be terminated on error fallback');
      const unpacked2 = await readZip(zip2);
      assert.equal(Object.keys(unpacked2).length, 70);
      assert.equal(strFromU8(unpacked2['f_35.csv']), files['f_35.csv']);
    } finally {
      if (hadWindow) g.window = origWindow;
      else delete g.window;
      if (hadWorker) g.Worker = origWorker;
      else delete g.Worker;
    }
  });

  it('rejects corrupt CRC, missing EOCD, entry/size limits, truncated entries, and unknown methods', async () => {
    const validZip = await createZip({
      'a.txt': strToU8('hello world'),
      'b.csv': strToU8('col1,col2\n1,2\n'.repeat(50)),
    });

    // 1. Corrupt CRC in Central Directory for 'a.txt'
    const badCrc = validZip.slice();
    const view = new DataView(badCrc.buffer);
    let eocdOff = badCrc.byteLength - 22;
    const cdOff = view.getUint32(eocdOff + 16, true);
    view.setUint32(cdOff + 16, view.getUint32(cdOff + 16, true) ^ 0x000000ff, true);
    await assert.rejects(() => readZip(badCrc), /ZIP CRC-32 mismatch/);

    // 2. Missing EOCD
    await assert.rejects(
      () => readZip(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
      /End of Central Directory not found/,
    );

    // 3. Exceeds maxEntries
    await assert.rejects(() => readZip(validZip, { maxEntries: 1 }), /too many entries/);

    // 4. Exceeds maxTotalBytes
    await assert.rejects(() => readZip(validZip, { maxTotalBytes: 20 }), /exceeds safety limit/);

    // 5. Unsupported compression method
    const badMethod = validZip.slice();
    const mv = new DataView(badMethod.buffer);
    mv.setUint16(cdOff + 10, 99, true);
    await assert.rejects(() => readZip(badMethod), /Unsupported ZIP compression method \(99\)/);

    // 6. Truncated payload inside CD entry
    const truncated = validZip.slice();
    const tv = new DataView(truncated.buffer);
    tv.setUint32(cdOff + 20, truncated.byteLength + 100, true);
    await assert.rejects(() => readZip(truncated), /truncated entry/);
  });
});
