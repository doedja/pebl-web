let encoder: TextEncoder | null = null;
let decoder: TextDecoder | null = null;
let crcSlice8: Uint32Array[] | null = null;

function getEncoder(): TextEncoder {
  if (!encoder) encoder = new TextEncoder();
  return encoder;
}

function getDecoder(): TextDecoder {
  if (!decoder) decoder = new TextDecoder();
  return decoder;
}

function getCrcSlice8(): Uint32Array[] {
  if (!crcSlice8) {
    // Lazily initialize slice-by-8 IEEE 802.3 CRC-32 lookup tables (8 x 256 x 4 = 8 KB)
    const tables: Uint32Array[] = Array.from({ length: 8 }, () => new Uint32Array(256));
    const t0 = tables[0];
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      t0[i] = c >>> 0;
    }
    for (let i = 0; i < 256; i++) {
      let c = t0[i];
      for (let t = 1; t < 8; t++) {
        c = t0[c & 0xff] ^ (c >>> 8);
        tables[t][i] = c >>> 0;
      }
    }
    crcSlice8 = tables;
  }
  return crcSlice8;
}

export function strToU8(str: string): Uint8Array {
  return getEncoder().encode(str);
}

export function strFromU8(bytes: Uint8Array): string {
  return getDecoder().decode(bytes);
}

function crc32(data: Uint8Array): number {
  const tables = getCrcSlice8();
  let crc = 0xffffffff;
  let i = 0;
  const len = data.length;
  const t0 = tables[0];
  const t1 = tables[1];
  const t2 = tables[2];
  const t3 = tables[3];
  const t4 = tables[4];
  const t5 = tables[5];
  const t6 = tables[6];
  const t7 = tables[7];
  const limit = len - 7;
  while (i < limit) {
    const low = (crc ^ (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24))) >>> 0;
    const high = (data[i + 4] | (data[i + 5] << 8) | (data[i + 6] << 16) | (data[i + 7] << 24)) >>> 0;
    crc = (
      t7[low & 0xff] ^
      t6[(low >>> 8) & 0xff] ^
      t5[(low >>> 16) & 0xff] ^
      t4[(low >>> 24) & 0xff] ^
      t3[high & 0xff] ^
      t2[(high >>> 8) & 0xff] ^
      t1[(high >>> 16) & 0xff] ^
      t0[(high >>> 24) & 0xff]
    ) >>> 0;
    i += 8;
  }
  while (i < len) {
    crc = t0[(crc ^ data[i++]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function runRawStream(
  data: Uint8Array,
  stream: TransformStream<BufferSource, Uint8Array>,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const input: BufferSource =
    data.buffer instanceof ArrayBuffer
      ? (data as Uint8Array<ArrayBuffer>)
      : new Uint8Array(data);

  const writePromise = writer
    .write(input)
    .then(() => writer.close())
    .catch((err) => err as Error);

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const writeErr = await writePromise;
  if (writeErr instanceof Error) throw writeErr;

  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];

  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return out;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    return await runRawStream(data, new CompressionStream('deflate-raw'));
  } catch {
    return null;
  }
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream("deflate-raw") is unavailable in this environment.');
  }
  return runRawStream(data, new DecompressionStream('deflate-raw'));
}

function yieldToMain(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function canUseBrowserWorkerPool(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof CompressionStream !== 'undefined'
  );
}

interface PreparedEntry {
  name: string;
  origLen: number;
  crc: number;
  payload: Uint8Array;
  method: number;
}

const WORKER_SCRIPT = `
'use strict';
const enc = new TextEncoder();
const CRC_SLICE8 = Array.from({ length: 8 }, () => new Uint32Array(256));
{
  const t0 = CRC_SLICE8[0];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t0[i] = c >>> 0;
  }
  for (let i = 0; i < 256; i++) {
    let c = t0[i];
    for (let t = 1; t < 8; t++) {
      c = t0[c & 0xff] ^ (c >>> 8);
      CRC_SLICE8[t][i] = c >>> 0;
    }
  }
}
function crc32(data) {
  let crc = 0xffffffff;
  let i = 0;
  const len = data.length;
  const t0 = CRC_SLICE8[0], t1 = CRC_SLICE8[1], t2 = CRC_SLICE8[2], t3 = CRC_SLICE8[3];
  const t4 = CRC_SLICE8[4], t5 = CRC_SLICE8[5], t6 = CRC_SLICE8[6], t7 = CRC_SLICE8[7];
  const limit = len - 7;
  while (i < limit) {
    const low = (crc ^ (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24))) >>> 0;
    const high = (data[i + 4] | (data[i + 5] << 8) | (data[i + 6] << 16) | (data[i + 7] << 24)) >>> 0;
    crc = (
      t7[low & 0xff] ^
      t6[(low >>> 8) & 0xff] ^
      t5[(low >>> 16) & 0xff] ^
      t4[(low >>> 24) & 0xff] ^
      t3[high & 0xff] ^
      t2[(high >>> 8) & 0xff] ^
      t1[(high >>> 16) & 0xff] ^
      t0[(high >>> 24) & 0xff]
    ) >>> 0;
    i += 8;
  }
  while (i < len) crc = t0[(crc ^ data[i++]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
async function deflateRaw(data) {
  try {
    const stream = new CompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const wp = writer.write(data).then(() => writer.close()).catch((err) => err);
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const wErr = await wp;
    if (wErr instanceof Error) return null;
    if (chunks.length === 0) return new Uint8Array(0);
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].byteLength; }
    return out;
  } catch {
    return null;
  }
}
self.onmessage = async (ev) => {
  const { batchId, binMeta, inSlab, strIdxs, strTexts } = ev.data;
  try {
    const binCount = binMeta ? binMeta.length / 3 : 0;
    const strCount = strIdxs ? strIdxs.length : 0;
    const total = binCount + strCount;
    const results = new Array(total);

    let next = 0;
    const runItem = async () => {
      while (true) {
        const k = next++;
        if (k >= total) break;
        if (k < binCount) {
          const base = k * 3;
          const idx = binMeta[base];
          const off = binMeta[base + 1];
          const len = binMeta[base + 2];
          const raw = new Uint8Array(inSlab, off, len);
          const crc = crc32(raw);
          const comp = len > 32 ? await deflateRaw(raw) : null;
          const useDeflate = comp !== null && comp.byteLength < len;
          results[k] = {
            idx,
            crc,
            origLen: len,
            method: useDeflate ? 8 : 0,
            payload: useDeflate ? comp : null,
          };
        } else {
          const si = k - binCount;
          const idx = strIdxs[si];
          const raw = enc.encode(strTexts[si]);
          const len = raw.byteLength;
          const crc = crc32(raw);
          const comp = len > 32 ? await deflateRaw(raw) : null;
          const useDeflate = comp !== null && comp.byteLength < len;
          results[k] = {
            idx,
            crc,
            origLen: len,
            method: useDeflate ? 8 : 0,
            payload: useDeflate ? comp : raw,
          };
        }
      }
    };

    const workers = Math.min(2, Math.max(1, total));
    await Promise.all(Array.from({ length: workers }, runItem));

    let outTotal = 0;
    for (let i = 0; i < total; i++) {
      const p = results[i].payload;
      if (p) outTotal += p.byteLength;
    }
    const outSlab = new Uint8Array(outTotal);
    const meta = new Uint32Array(total * 5);
    let outOff = 0;
    for (let i = 0; i < total; i++) {
      const r = results[i];
      const p = r.payload;
      const pLen = p ? p.byteLength : 0;
      if (pLen > 0) {
        outSlab.set(p, outOff);
        outOff += pLen;
      }
      const m = i * 5;
      meta[m] = r.idx;
      meta[m + 1] = r.crc;
      meta[m + 2] = r.origLen;
      meta[m + 3] = r.method;
      meta[m + 4] = pLen;
    }
    self.postMessage({ batchId, meta, outSlab: outSlab.buffer }, [meta.buffer, outSlab.buffer]);
  } catch (err) {
    self.postMessage({ batchId, error: String(err) });
  }
};
`;

const WORKER_BATCH_MAX_ENTRIES = 24;
const WORKER_BATCH_MAX_BYTES = 512 * 1024;
const WORKER_MIN_ENTRIES = 64;
const WORKER_MIN_BYTES = 512 * 1024;
const NODE_POOL_CONCURRENCY = 8;

async function prepareEntriesWithWorkerPool(
  entries: Array<[string, Uint8Array | string]>,
): Promise<PreparedEntry[]> {
  const numWorkers = Math.min(
    4,
    Math.max(1, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4),
    entries.length,
  );
  const blobUrl = URL.createObjectURL(new Blob([WORKER_SCRIPT], { type: 'application/javascript' }));
  const workers: Worker[] = [];
  const prepared = new Array<PreparedEntry>(entries.length);

  try {
    for (let i = 0; i < numWorkers; i++) {
      workers.push(new Worker(blobUrl));
    }

    let nextEntryIdx = 0;
    let nextBatchId = 1;
    let lastYield = nowMs();

    const maybeYield = async () => {
      const t = nowMs();
      if (t - lastYield >= 8) {
        await yieldToMain();
        lastYield = nowMs();
      }
    };

    const maxBatchEntries = Math.min(
      WORKER_BATCH_MAX_ENTRIES,
      Math.max(1, Math.ceil(entries.length / (numWorkers * 4))),
    );

    const runWorkerLoop = async (worker: Worker) => {
      while (true) {
        await maybeYield();
        if (nextEntryIdx >= entries.length) break;

        const batchStart = nextEntryIdx;
        let batchBytes = 0;
        let binCount = 0;
        let binBytes = 0;
        let strCount = 0;

        while (nextEntryIdx < entries.length) {
          const val = entries[nextEntryIdx][1];
          const size = typeof val === 'string' ? val.length : val.byteLength;
          if (
            nextEntryIdx > batchStart &&
            (nextEntryIdx - batchStart >= maxBatchEntries ||
              batchBytes + size > WORKER_BATCH_MAX_BYTES)
          ) {
            break;
          }
          batchBytes += size;
          if (typeof val === 'string') {
            strCount++;
          } else {
            binCount++;
            binBytes += val.byteLength;
          }
          nextEntryIdx++;
        }

        const batchEnd = nextEntryIdx;
        const batchId = nextBatchId++;

        let binMeta: Uint32Array | null = null;
        let inSlabBuf: ArrayBuffer | null = null;
        let strIdxs: Uint32Array | null = null;
        let strTexts: string[] | null = null;
        const transfer: Transferable[] = [];

        if (binCount > 0) {
          binMeta = new Uint32Array(binCount * 3);
          const inSlab = new Uint8Array(binBytes);
          let bPos = 0;
          let bOff = 0;
          for (let i = batchStart; i < batchEnd; i++) {
            const val = entries[i][1];
            if (typeof val !== 'string') {
              inSlab.set(val, bOff);
              binMeta[bPos++] = i;
              binMeta[bPos++] = bOff;
              binMeta[bPos++] = val.byteLength;
              bOff += val.byteLength;
            }
          }
          inSlabBuf = inSlab.buffer;
          transfer.push(binMeta.buffer, inSlabBuf);
        }

        if (strCount > 0) {
          strIdxs = new Uint32Array(strCount);
          strTexts = new Array<string>(strCount);
          let sPos = 0;
          for (let i = batchStart; i < batchEnd; i++) {
            const val = entries[i][1];
            if (typeof val === 'string') {
              strIdxs[sPos] = i;
              strTexts[sPos] = val;
              sPos++;
            }
          }
          transfer.push(strIdxs.buffer);
        }

        const reply = await new Promise<{ meta: Uint32Array; outSlab: ArrayBuffer }>((resolve, reject) => {
          const onMessage = (ev: MessageEvent) => {
            const data = ev.data;
            if (!data || data.batchId !== batchId) return;
            cleanup();
            if (data.error) reject(new Error(data.error));
            else resolve({ meta: data.meta as Uint32Array, outSlab: data.outSlab as ArrayBuffer });
          };
          const onError = (err: ErrorEvent | MessageEvent) => {
            cleanup();
            reject(new Error('message' in err && err.message ? err.message : 'ZIP worker error'));
          };
          const cleanup = () => {
            worker.removeEventListener('message', onMessage);
            worker.removeEventListener('error', onError);
            worker.removeEventListener('messageerror', onError);
          };
          worker.addEventListener('message', onMessage);
          worker.addEventListener('error', onError);
          worker.addEventListener('messageerror', onError);
          worker.postMessage({ batchId, binMeta, inSlab: inSlabBuf, strIdxs, strTexts }, transfer);
        });

        const { meta, outSlab } = reply;
        const count = meta.length / 5;
        let outOff = 0;
        for (let i = 0; i < count; i++) {
          const m = i * 5;
          const idx = meta[m];
          const crc = meta[m + 1];
          const origLen = meta[m + 2];
          const method = meta[m + 3];
          const pLen = meta[m + 4];
          const srcVal = entries[idx][1];
          let payload: Uint8Array;
          if (pLen > 0) {
            payload = new Uint8Array(outSlab, outOff, pLen);
            outOff += pLen;
          } else if (typeof srcVal !== 'string') {
            payload = srcVal;
          } else {
            payload = new Uint8Array(0);
          }
          prepared[idx] = {
            name: entries[idx][0],
            origLen,
            crc,
            payload,
            method,
          };
        }
      }
    };

    await Promise.all(workers.map(runWorkerLoop));
    return prepared;
  } finally {
    for (let i = 0; i < workers.length; i++) {
      try {
        workers[i].terminate();
      } catch {
        // Ignore cleanup errors
      }
    }
    try {
      URL.revokeObjectURL(blobUrl);
    } catch {
      // Ignore cleanup errors
    }
  }
}

async function prepareEntriesMainThread(
  entries: Array<[string, Uint8Array | string]>,
): Promise<PreparedEntry[]> {
  const prepared = new Array<PreparedEntry>(entries.length);
  const isBrowser = typeof window !== 'undefined';
  const concurrency = Math.min(NODE_POOL_CONCURRENCY, Math.max(1, entries.length));
  let nextIdx = 0;
  let lastYield = nowMs();

  const worker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= entries.length) break;
      if (isBrowser && entries.length >= WORKER_MIN_ENTRIES && nowMs() - lastYield >= 12) {
        await yieldToMain();
        lastYield = nowMs();
      }
      const [name, rawOrStr] = entries[idx];
      const raw = typeof rawOrStr === 'string' ? strToU8(rawOrStr) : rawOrStr;
      const crc = crc32(raw);
      const compressed = raw.byteLength > 32 ? await deflateRaw(raw) : null;
      const useDeflate = compressed !== null && compressed.byteLength < raw.byteLength;
      prepared[idx] = {
        name,
        origLen: raw.byteLength,
        crc,
        payload: useDeflate ? compressed : raw,
        method: useDeflate ? 8 : 0,
      };
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  return prepared;
}

async function assembleZip(prepared: PreparedEntry[]): Promise<Uint8Array> {
  const count = prepared.length;
  const nameBytesList = new Array<Uint8Array>(count);
  let localTotal = 0;
  let cdTotal = 0;

  for (let i = 0; i < count; i++) {
    const p = prepared[i];
    const nameBytes = strToU8(p.name);
    nameBytesList[i] = nameBytes;
    localTotal += 30 + nameBytes.byteLength + p.payload.byteLength;
    cdTotal += 46 + nameBytes.byteLength;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  let localOffset = 0;
  let cdOffset = localTotal;
  const shouldTimeSlice = typeof window !== 'undefined' && count >= 64;
  let sliceStart = shouldTimeSlice ? nowMs() : 0;

  for (let i = 0; i < count; i++) {
    if (shouldTimeSlice && (i & 31) === 31 && nowMs() - sliceStart >= 8) {
      await yieldToMain();
      sliceStart = nowMs();
    }

    const p = prepared[i];
    const nameBytes = nameBytesList[i];
    const nameLen = nameBytes.byteLength;
    const compLen = p.payload.byteLength;
    const startLocal = localOffset;

    // Local File Header (30 bytes + filename)
    view.setUint32(localOffset, 0x04034b50, true);
    view.setUint16(localOffset + 4, 20, true); // version needed
    view.setUint16(localOffset + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(localOffset + 8, p.method, true);
    view.setUint16(localOffset + 10, 0, true); // mod time
    view.setUint16(localOffset + 12, 0x5421, true); // mod date (2022-01-01)
    view.setUint32(localOffset + 14, p.crc, true);
    view.setUint32(localOffset + 18, compLen, true);
    view.setUint32(localOffset + 22, p.origLen, true);
    view.setUint16(localOffset + 26, nameLen, true);
    view.setUint16(localOffset + 28, 0, true);
    out.set(nameBytes, localOffset + 30);
    if (compLen > 0) out.set(p.payload, localOffset + 30 + nameLen);
    localOffset += 30 + nameLen + compLen;

    // Central Directory File Header (46 bytes + filename)
    view.setUint32(cdOffset, 0x02014b50, true);
    view.setUint16(cdOffset + 4, 20, true);
    view.setUint16(cdOffset + 6, 20, true);
    view.setUint16(cdOffset + 8, 0x0800, true);
    view.setUint16(cdOffset + 10, p.method, true);
    view.setUint16(cdOffset + 12, 0, true);
    view.setUint16(cdOffset + 14, 0x5421, true);
    view.setUint32(cdOffset + 16, p.crc, true);
    view.setUint32(cdOffset + 20, compLen, true);
    view.setUint32(cdOffset + 24, p.origLen, true);
    view.setUint16(cdOffset + 28, nameLen, true);
    view.setUint16(cdOffset + 30, 0, true);
    view.setUint16(cdOffset + 32, 0, true);
    view.setUint16(cdOffset + 34, 0, true);
    view.setUint16(cdOffset + 36, 0, true);
    view.setUint32(cdOffset + 38, 0, true);
    view.setUint32(cdOffset + 42, startLocal, true);
    out.set(nameBytes, cdOffset + 46);
    cdOffset += 46 + nameLen;
  }

  // End of Central Directory (22 bytes)
  view.setUint32(cdOffset, 0x06054b50, true);
  view.setUint16(cdOffset + 4, 0, true);
  view.setUint16(cdOffset + 6, 0, true);
  view.setUint16(cdOffset + 8, count, true);
  view.setUint16(cdOffset + 10, count, true);
  view.setUint32(cdOffset + 12, cdTotal, true);
  view.setUint32(cdOffset + 16, localTotal, true);
  view.setUint16(cdOffset + 20, 0, true);

  return out;
}

/** Creates a standards-compliant PKZIP archive using native deflate-raw compression (falls back to store). */
export async function createZip(files: Record<string, Uint8Array | string>): Promise<Uint8Array> {
  const entries = Object.entries(files);
  if (entries.length === 0) {
    return assembleZip([]);
  }

  let totalRawBytes = 0;
  for (let i = 0; i < entries.length; i++) {
    const val = entries[i][1];
    totalRawBytes += typeof val === 'string' ? val.length : val.byteLength;
  }

  let prepared: PreparedEntry[];
  if (
    canUseBrowserWorkerPool() &&
    (entries.length >= WORKER_MIN_ENTRIES || totalRawBytes >= WORKER_MIN_BYTES)
  ) {
    try {
      prepared = await prepareEntriesWithWorkerPool(entries);
    } catch {
      prepared = await prepareEntriesMainThread(entries);
    }
  } else {
    prepared = await prepareEntriesMainThread(entries);
  }

  return assembleZip(prepared);
}

/** Reads a PKZIP archive (store & deflate-raw) with entry-count, size-limit, and CRC-32 checks. */
export async function readZip(
  zipBytes: Uint8Array,
  opts?: { maxEntries?: number; maxTotalBytes?: number },
): Promise<Record<string, Uint8Array>> {
  const maxEntries = opts?.maxEntries ?? 500;
  const maxTotalBytes = opts?.maxTotalBytes ?? 50 * 1024 * 1024;
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Scan backwards for End of Central Directory signature (0x06054b50)
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBytes.byteLength - 65557);
  for (let i = zipBytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found.');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (entryCount > maxEntries) {
    throw new Error(`Archive has too many entries (${entryCount} > ${maxEntries}).`);
  }

  interface EntryMeta {
    name: string;
    method: number;
    expectedCrc: number;
    dataStart: number;
    dataEnd: number;
  }

  const metas: EntryMeta[] = [];
  let cursor = cdOffset;
  let declaredTotal = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > zipBytes.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupted Central Directory.');
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const name = strFromU8(zipBytes.subarray(cursor + 46, cursor + 46 + nameLen));
    cursor += 46 + nameLen + extraLen + commentLen;

    declaredTotal += uncompSize;
    if (declaredTotal > maxTotalBytes) {
      throw new Error('Archive uncompressed size exceeds safety limit.');
    }
    if (name.endsWith('/')) continue;

    if (localHeaderOffset + 30 > zipBytes.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: missing local header for "${name}".`);
    }
    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBytes.byteLength) {
      throw new Error(`Invalid ZIP archive: truncated entry "${name}".`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method (${method}) for "${name}".`);
    }

    metas.push({ name, method, expectedCrc, dataStart, dataEnd });
  }

  const results = new Array<Uint8Array>(metas.length);
  let actualTotal = 0;
  let nextIdx = 0;
  let failed = false;

  const worker = async () => {
    while (!failed) {
      const idx = nextIdx++;
      if (idx >= metas.length) break;
      const m = metas[idx];
      const compSlice = zipBytes.subarray(m.dataStart, m.dataEnd);
      let data: Uint8Array;
      try {
        data = m.method === 0 ? compSlice.slice() : await inflateRaw(compSlice);
      } catch (err) {
        failed = true;
        throw err;
      }
      if (failed) return;

      actualTotal += data.byteLength;
      if (actualTotal > maxTotalBytes) {
        failed = true;
        throw new Error('Archive uncompressed content exceeds safety limit.');
      }
      if (crc32(data) !== m.expectedCrc) {
        failed = true;
        throw new Error(`ZIP CRC-32 mismatch for "${m.name}".`);
      }
      results[idx] = data;
    }
  };

  const concurrency = Math.min(NODE_POOL_CONCURRENCY, Math.max(1, metas.length));
  await Promise.all(Array.from({ length: concurrency }, worker));

  const out: Record<string, Uint8Array> = {};
  for (let i = 0; i < metas.length; i++) {
    out[metas[i].name] = results[i];
  }
  return out;
}
