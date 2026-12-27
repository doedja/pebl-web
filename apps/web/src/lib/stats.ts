export interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

function trimSlice(raw: string, start: number, end: number): string {
  let s = start;
  let e = end;
  while (s < e) {
    const c = raw.charCodeAt(s);
    if (c === 32 || c === 9 || c === 11 || c === 12) s++;
    else break;
  }
  while (e > s) {
    const c = raw.charCodeAt(e - 1);
    if (c === 32 || c === 9 || c === 11 || c === 12) e--;
    else break;
  }
  if (s >= e) return '';
  const slice = raw.slice(s, e);
  // Fall back to String.prototype.trim() only if boundary chars are non-ASCII (e.g. BOM \uFEFF or NBSP \u00A0)
  return raw.charCodeAt(s) > 127 || raw.charCodeAt(e - 1) > 127 ? slice.trim() : slice;
}

function parseUnquotedCsv(raw: string): ParsedCsv {
  const len = raw.length;
  const records: string[][] = [];
  let row: string[] = [];
  let rowHasContent = false;
  let i = 0;

  while (i < len) {
    const fieldStart = i;
    let c = 0;
    while (i < len) {
      c = raw.charCodeAt(i);
      if (c === 44 || c === 10 || c === 13) break;
      i++;
    }

    let cell: string;
    if (i > fieldStart) {
      const first = raw.charCodeAt(fieldStart);
      const last = raw.charCodeAt(i - 1);
      if (first > 32 && first < 128 && last > 32 && last < 128) {
        cell = raw.slice(fieldStart, i);
      } else {
        cell = trimSlice(raw, fieldStart, i);
      }
      if (cell.length > 0) rowHasContent = true;
    } else {
      cell = '';
    }
    row.push(cell);

    if (i < len) {
      if (c === 44) {
        i++;
        if (i === len) row.push('');
      } else {
        if (c === 13 && i + 1 < len && raw.charCodeAt(i + 1) === 10) i += 2;
        else i++;
        if (rowHasContent) records.push(row);
        row = [];
        rowHasContent = false;
      }
    }
  }

  if (rowHasContent) records.push(row);
  if (records.length === 0) return { headers: [], rows: [] };
  return { headers: records[0], rows: records.slice(1) };
}

/** RFC-4180 CSV parser supporting quoted fields containing commas, escaped quotes, and embedded newlines. */
export function parseCsvText(raw: string): ParsedCsv {
  const len = raw.length;
  if (len === 0) return { headers: [], rows: [] };
  if (raw.indexOf('"') === -1) {
    return parseUnquotedCsv(raw);
  }

  const records: string[][] = [];
  let row: string[] = [];
  let rowHasContent = false;
  let i = 0;

  while (i < len) {
    const fieldStart = i;
    let c = 0;
    while (i < len) {
      c = raw.charCodeAt(i);
      if (c === 44 || c === 10 || c === 13 || c === 34) break;
      i++;
    }

    if (i < len && c === 34) {
      // Quoted segment encountered (at start of field, after whitespace, or mid-field)
      let field = i > fieldStart ? raw.slice(fieldStart, i) : '';
      let inQuotes = true;
      i++; // skip opening '"'
      let segStart = i;

      while (i < len) {
        const ch = raw.charCodeAt(i);
        if (inQuotes) {
          if (ch === 34) {
            if (i + 1 < len && raw.charCodeAt(i + 1) === 34) {
              field += raw.slice(segStart, i) + '"';
              i += 2;
              segStart = i;
            } else {
              field += raw.slice(segStart, i);
              i++;
              segStart = i;
              inQuotes = false;
            }
          } else {
            i++;
          }
        } else {
          if (ch === 44 || ch === 10 || ch === 13) {
            break;
          } else if (ch === 34) {
            field += raw.slice(segStart, i);
            i++;
            segStart = i;
            inQuotes = true;
          } else {
            i++;
          }
        }
      }
      if (i > segStart) field += raw.slice(segStart, i);
      const cell = field.trim();
      if (cell.length > 0) rowHasContent = true;
      row.push(cell);
    } else {
      let cell: string;
      if (i > fieldStart) {
        const first = raw.charCodeAt(fieldStart);
        const last = raw.charCodeAt(i - 1);
        if (first > 32 && first < 128 && last > 32 && last < 128) {
          cell = raw.slice(fieldStart, i);
        } else {
          cell = trimSlice(raw, fieldStart, i);
        }
        if (cell.length > 0) rowHasContent = true;
      } else {
        cell = '';
      }
      row.push(cell);
    }

    // Consume field delimiter or record terminator
    if (i < len) {
      const sep = raw.charCodeAt(i);
      if (sep === 44) {
        i++;
        if (i === len) {
          row.push('');
        }
      } else {
        if (sep === 13 && i + 1 < len && raw.charCodeAt(i + 1) === 10) {
          i += 2;
        } else {
          i++;
        }
        if (rowHasContent) records.push(row);
        row = [];
        rowHasContent = false;
      }
    }
  }

  if (rowHasContent) records.push(row);
  if (records.length === 0) return { headers: [], rows: [] };
  return { headers: records[0], rows: records.slice(1) };
}

export interface ColumnStats {
  name: string;
  count: number;
  mean: number;
  median: number;
  sd: number;
  min: number;
  max: number;
  values: number[];
}

export function computeColumnStats(parsed: ParsedCsv): ColumnStats[] {
  const headers = parsed.headers;
  const rows = parsed.rows;
  const numCols = headers.length;
  const numRows = rows.length;
  if (numCols === 0 || numRows < 2) return [];

  const out: ColumnStats[] = [];
  const scratch = new Float64Array(numRows);

  for (let col = 0; col < numCols; col++) {
    let count = 0;
    let sum = 0;
    for (let r = 0; r < numRows; r++) {
      const raw = rows[r][col];
      if (raw === undefined || raw === '') continue;
      const n = +raw;
      if (Number.isFinite(n)) {
        scratch[count++] = n;
        sum += n;
      }
    }
    if (count < 2) continue;

    const values = new Array<number>(count);
    const mean = sum / count;
    let sqDiff = 0;
    for (let i = 0; i < count; i++) {
      const v = scratch[i];
      values[i] = v;
      const d = v - mean;
      sqDiff += d * d;
    }
    const variance = sqDiff / (count - 1);

    const sorted = scratch.subarray(0, count);
    sorted.sort();
    const mid = count >> 1;
    const median = (count & 1) === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];

    out.push({
      name: headers[col],
      count,
      mean: Math.round(mean * 100) / 100,
      median: Math.round(median * 100) / 100,
      sd: Math.round(Math.sqrt(variance) * 100) / 100,
      min: sorted[0],
      max: sorted[count - 1],
      values,
    });
  }
  return out;
}

function escapeCsvCell(s: string): string {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 44 || c === 10 || c === 13) {
      return `"${s.replace(/"/g, '""')}"`;
    }
  }
  return s;
}

export function combineCsvContents(files: Array<{ name: string; content: string }>): string {
  const headerList: string[] = ['__source_file'];
  const headerSeen = new Set<string>(headerList);
  const parsed = files.map((f) => {
    const hasQuotes = f.content.indexOf('"') !== -1;
    const csv = parseCsvText(f.content);
    for (let i = 0; i < csv.headers.length; i++) {
      const h = csv.headers[i];
      if (!headerSeen.has(h)) {
        headerSeen.add(h);
        headerList.push(h);
      }
    }
    return { name: f.name, csv, hasQuotes };
  });

  let totalLines = 1;
  for (let i = 0; i < parsed.length; i++) {
    totalLines += parsed[i].csv.rows.length;
  }

  const H = headerList.length;
  const dataCols = H - 1;
  const lines = new Array<string>(totalLines);
  lines[0] = headerList.map(escapeCsvCell).join(',');
  let lineIdx = 1;

  const colMap = new Int32Array(H);
  const rowBuf = new Array<string>(H);

  for (let fi = 0; fi < parsed.length; fi++) {
    const item = parsed[fi];
    const headers = item.csv.headers;
    const localIdx = new Map<string, number>();
    for (let i = 0; i < headers.length; i++) {
      localIdx.set(headers[i], i);
    }
    colMap.fill(-1);
    let exactOrder = headers.length === dataCols;
    for (let j = 1; j < H; j++) {
      const idx = localIdx.get(headerList[j]);
      if (idx !== undefined) {
        colMap[j] = idx;
        if (idx !== j - 1) exactOrder = false;
      } else {
        exactOrder = false;
      }
    }

    const escapedName = escapeCsvCell(item.name);
    const rows = item.csv.rows;

    if (!item.hasQuotes) {
      if (exactOrder) {
        const prefix = escapedName + ',';
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          if (row.length === dataCols) {
            lines[lineIdx++] = prefix + row.join(',');
          } else {
            rowBuf[0] = escapedName;
            for (let j = 1; j < H; j++) {
              rowBuf[j] = row[j - 1] ?? '';
            }
            lines[lineIdx++] = rowBuf.join(',');
          }
        }
      } else {
        rowBuf[0] = escapedName;
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          for (let j = 1; j < H; j++) {
            const src = colMap[j];
            rowBuf[j] = src >= 0 ? (row[src] ?? '') : '';
          }
          lines[lineIdx++] = rowBuf.join(',');
        }
      }
    } else {
      rowBuf[0] = escapedName;
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        for (let j = 1; j < H; j++) {
          const src = colMap[j];
          rowBuf[j] = src >= 0 ? escapeCsvCell(row[src] ?? '') : '';
        }
        lines[lineIdx++] = rowBuf.join(',');
      }
    }
  }

  return lines.join('\n') + '\n';
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function downloadBinaryFile(filename: string, bytes: Uint8Array, mime = 'application/zip'): void {
  const part: BlobPart =
    bytes.buffer instanceof ArrayBuffer
      ? (bytes as Uint8Array<ArrayBuffer>)
      : bytes.slice();
  const blob = new Blob([part], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
