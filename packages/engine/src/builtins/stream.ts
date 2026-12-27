import { PComPort, PFileStream, makeCustomObject } from '../objects/peblObjects.js';
import { normalizeVfsPath } from '../vfs/virtualFs.js';
import {
  PEBL_UNDEF,
  fromJsValue,
  pBool,
  pFloat,
  pInt,
  pList,
  pListScalar,
  pObj,
  pStr,
  toInt,
  toStringVal,
  type PeblValue,
} from '../runtime/value.js';
import type { BuiltinContext, BuiltinMeta } from './types.js';

function resolvePath(raw: string, ctx: BuiltinContext): string {
  const p = raw.replace(/\\/g, '/').trim();
  if (!p) return p;
  if (p.startsWith('/')) return normalizeVfsPath(p);
  const cwd = ctx.cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cwd || cwd === '.' || cwd === '/') return normalizeVfsPath(p);
  return normalizeVfsPath(`${cwd}/${p}`);
}

function nextUniqueFilename(rawPath: string, ctx: BuiltinContext): string {
  if (!ctx.vfs.exists(rawPath)) return rawPath;
  const dotIdx = rawPath.lastIndexOf('.');
  const slashIdx = rawPath.lastIndexOf('/');
  const hasExt = dotIdx > slashIdx && dotIdx > 0;
  let base = hasExt ? rawPath.slice(0, dotIdx) : rawPath;
  const ext = hasExt ? rawPath.slice(dotIdx) : '';
  const m = base.match(/^(.*?)(\d+)$/);
  let version = 1;
  if (m) {
    base = m[1];
    version = parseInt(m[2], 10) + 1;
  }
  while (ctx.vfs.exists(`${base}${version}${ext}`)) {
    version++;
  }
  return `${base}${version}${ext}`;
}

// Compact pure-TS RFC 1321 MD5 for browser & Node parity (no crypto import required)
function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    words[i >> 2] = (words[i >> 2] ?? 0) | (bytes[i] << ((i % 4) * 8));
  }
  const bitLen = bytes.length * 8;
  words[bitLen >> 5] = (words[bitLen >> 5] ?? 0) | (0x80 << (bitLen % 32));
  const paddedLen = (((bitLen + 64) >>> 9) << 4) + 16;
  while (words.length < paddedLen) words.push(0);
  words[paddedLen - 2] = bitLen >>> 0;
  words[paddedLen - 1] = Math.floor(bitLen / 0x100000000);

  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;

  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const k = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

  for (let i = 0; i < words.length; i += 16) {
    const oa = a, ob = b, oc = c, od = d;
    for (let j = 0; j < 64; j++) {
      let f = 0, g = 0;
      if (j < 16) { f = (b & c) | (~b & d); g = j; }
      else if (j < 32) { f = (d & b) | (~d & c); g = (5 * j + 1) % 16; }
      else if (j < 48) { f = b ^ c ^ d; g = (3 * j + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * j) % 16; }
      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + k[j] + (words[i + g] ?? 0)) >>> 0;
      const rot = ((sum << s[j]) | (sum >>> (32 - s[j]))) >>> 0;
      b = (b + rot) >>> 0;
      a = temp;
    }
    a = (a + oa) >>> 0;
    b = (b + ob) >>> 0;
    c = (c + oc) >>> 0;
    d = (d + od) >>> 0;
  }
  const toHex = (n: number) =>
    [0, 8, 16, 24].map((sh) => ((n >>> sh) & 0xff).toString(16).padStart(2, '0')).join('');
  return toHex(a) + toHex(b) + toHex(c) + toHex(d);
}

/**
 * Lenient JSON parser for PEBL translation & config files:
 * - Strips UTF-8 BOM
 * - Escapes raw unescaped control chars (\n, \r, \t, <0x20) inside JSON strings
 * - Strips trailing commas before } or ] outside strings
 */
export function parseLenientJson(raw: string): unknown {
  const cleaned = raw.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new SyntaxError('Empty JSON input');
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (inString) {
        if (escaped) {
          out += ch;
          escaped = false;
        } else if (ch === '\\') {
          out += ch;
          escaped = true;
        } else if (ch === '"') {
          out += ch;
          inString = false;
        } else {
          const code = ch.charCodeAt(0);
          if (code === 0x0a) out += '\\n';
          else if (code === 0x0d) out += '\\r';
          else if (code === 0x09) out += '\\t';
          else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, '0')}`;
          else out += ch;
        }
      } else {
        if (ch === '"') {
          out += ch;
          inString = true;
        } else if (ch === ',') {
          let j = i + 1;
          while (j < cleaned.length && /\s/.test(cleaned[j])) j++;
          if (cleaned[j] === '}' || cleaned[j] === ']') {
            continue;
          }
          out += ch;
        } else {
          out += ch;
        }
      }
    }
    return JSON.parse(out);
  }
}

function getStream(v: PeblValue): PFileStream | null {
  return v.kind === 'object' && v.obj instanceof PFileStream ? v.obj : null;
}

function parseDelimitedLine(line: string, sep: string): string[] {
  if (!sep || sep === ' ' || sep === '\t') {
    return line.trim().split(/\s+/).filter((x) => x.length > 0);
  }
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === sep && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function st(
  name: string,
  minArgs: number,
  maxArgs: number,
  signature: string,
  doc: string,
  fn: BuiltinMeta['fn'],
  namespace = 'PEBLStream',
  status: BuiltinMeta['status'] = 'implemented',
): BuiltinMeta {
  return { name, namespace, category: 'I/O, Network & LSL', minArgs, maxArgs, status, signature, doc, fn };
}

export const STREAM_BUILTINS: BuiltinMeta[] = [
  st('PRINT', 1, 1, 'Print(val)', 'Prints value with newline to console.', ([v], ctx) => {
    const text = toStringVal(v);
    ctx.print(text, true);
    return v;
  }),
  st('PRINT_', 1, 1, 'Print_(val)', 'Prints value without newline to console.', ([v], ctx) => {
    const text = toStringVal(v);
    ctx.print(text, false);
    return v;
  }),
  st('FORMAT', 1, 1, 'Format(val)', 'Formats value to string.', ([v]) => pStr(toStringVal(v))),
  st('FILEOPENREAD', 1, 1, 'FileOpenRead(path)', 'Opens file for reading from VirtualFS.', ([p], ctx) => {
    const path = resolvePath(toStringVal(p), ctx);
    const content = ctx.vfs.readText(path);
    return pObj(new PFileStream(path, 'r', content));
  }),
  st('FILEOPENWRITE', 1, 1, 'FileOpenWrite(path)', 'Opens file for writing; creates numbered copy if file already exists (matching upstream PEBL).', ([p], ctx) => {
    const requested = resolvePath(toStringVal(p), ctx);
    const path = nextUniqueFilename(requested, ctx);
    if (path !== requested) {
      ctx.print(`WARNING: File [${requested}] already exists. Using [${path}] instead.`, true);
    }
    ctx.vfs.writeText(path, '');
    return pObj(new PFileStream(path, 'w', ''));
  }),
  st('FILEOPENOVERWRITE', 1, 1, 'FileOpenOverwrite(path)', 'Opens file for overwriting in VirtualFS.', ([p], ctx) => {
    const path = resolvePath(toStringVal(p), ctx);
    ctx.vfs.writeText(path, '');
    return pObj(new PFileStream(path, 'o', ''));
  }),
  st('FILEOPENAPPEND', 1, 1, 'FileOpenAppend(path)', 'Opens file for appending in VirtualFS.', ([p], ctx) => {
    const path = resolvePath(toStringVal(p), ctx);
    const existing = ctx.vfs.exists(path) ? ctx.vfs.readText(path) : '';
    if (!ctx.vfs.exists(path)) ctx.vfs.writeText(path, '');
    return pObj(new PFileStream(path, 'a', existing));
  }),
  st('FILECLOSE', 1, 1, 'FileClose(stream)', 'Closes an open file stream.', ([fsVal], ctx) => {
    const stream = getStream(fsVal);
    if (stream) {
      if (stream.mode !== 'r') {
        ctx.vfs.unregisterPendingFlush?.(stream.path, stream.flushCallback);
        if (stream.dirty || stream.mode === 'a') {
          stream.dirty = false;
          ctx.vfs.writeText(stream.path, stream.materialize());
        }
      }
      stream.closed = true;
    }
    return pInt(1);
  }),
  st('FILEPRINT', 2, 2, 'FilePrint(stream, val)', 'Writes line with newline to file stream.', ([fsVal, v], ctx) => {
    const stream = getStream(fsVal);
    if (stream && stream.mode !== 'r') {
      stream.appendLine(v.kind === 'string' ? v.value : toStringVal(v));
      if (!stream.flushRegistered) {
        if (ctx.vfs.registerPendingFlush) {
          if (!stream.flushCallback) {
            stream.flushCallback = () => {
              if (!stream.dirty) return;
              stream.dirty = false;
              ctx.vfs.writeText(stream.path, stream.materialize());
            };
            stream.clearFlushRegistration = () => {
              stream.flushRegistered = false;
            };
          }
          stream.flushRegistered = true;
          ctx.vfs.registerPendingFlush(stream.path, stream.flushCallback, stream.clearFlushRegistration);
        } else {
          stream.dirty = false;
          ctx.vfs.writeText(stream.path, stream.materialize());
        }
      }
    }
    return v;
  }),
  st('FILEPRINT_', 2, 2, 'FilePrint_(stream, val)', 'Writes value without newline to file stream.', ([fsVal, v], ctx) => {
    const stream = getStream(fsVal);
    if (stream && stream.mode !== 'r') {
      stream.appendChunk(v.kind === 'string' ? v.value : toStringVal(v));
      if (!stream.flushRegistered) {
        if (ctx.vfs.registerPendingFlush) {
          if (!stream.flushCallback) {
            stream.flushCallback = () => {
              if (!stream.dirty) return;
              stream.dirty = false;
              ctx.vfs.writeText(stream.path, stream.materialize());
            };
            stream.clearFlushRegistration = () => {
              stream.flushRegistered = false;
            };
          }
          stream.flushRegistered = true;
          ctx.vfs.registerPendingFlush(stream.path, stream.flushCallback, stream.clearFlushRegistration);
        } else {
          stream.dirty = false;
          ctx.vfs.writeText(stream.path, stream.materialize());
        }
      }
    }
    return v;
  }),
  st('FILEREADCHARACTER', 1, 1, 'FileReadCharacter(stream)', 'Reads next character from stream.', ([fsVal]) => {
    const stream = getStream(fsVal);
    if (!stream || stream.isEof) return pStr('');
    return pStr(stream.content[stream.cursor++]);
  }),
  st('FILEREADWORD', 1, 1, 'FileReadWord(stream)', 'Reads next whitespace-delimited word from stream.', ([fsVal]) => {
    const stream = getStream(fsVal);
    if (!stream) return pStr('');
    return pStr(stream.readWord());
  }),
  st('FILEREADLINE', 1, 1, 'FileReadLine(stream)', 'Reads next line from stream.', ([fsVal]) => {
    const stream = getStream(fsVal);
    if (!stream) return pStr('');
    return pStr(stream.readLine());
  }),
  st('FILEREADLIST', 1, 1, 'FileReadList(path)', 'Reads non-empty lines from file into a list of strings.', ([p], ctx) => {
    const content = ctx.vfs.readText(resolvePath(toStringVal(p), ctx));
    if (!content) return pListScalar([]);
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));
    return pListScalar(lines.map(pStr));
  }),
  st('FILEREADTABLE', 1, 2, 'FileReadTable(path, sep:" ")', 'Reads delimited text file into 2D list of strings.', (args, ctx) => {
    const content = ctx.vfs.readText(resolvePath(toStringVal(args[0]), ctx));
    if (!content) return pListScalar([]);
    const sep = args.length >= 2 ? toStringVal(args[1]) : ' ';
    const rows = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))
      .map((line) => pListScalar(parseDelimitedLine(line, sep).map(pStr)));
    return pList(rows);
  }),
  st('FILEREADTEXT', 1, 1, 'FileReadText(path)', 'Reads entire file contents as a single string.', ([p], ctx) =>
    pStr(ctx.vfs.readText(resolvePath(toStringVal(p), ctx))),
  ),
  st('ENDOFLINE', 1, 1, 'EndOfLine(stream)', 'Returns 1 if stream cursor is at end of line.', ([fsVal]) => {
    const stream = getStream(fsVal);
    return pBool(stream ? stream.isEol : true);
  }),
  st('ENDOFFILE', 1, 1, 'EndOfFile(stream)', 'Returns 1 if stream cursor is at end of file.', ([fsVal]) => {
    const stream = getStream(fsVal);
    return pBool(stream ? stream.isEof : true);
  }),
  st('APPENDFILE', 2, 2, 'AppendFile(srcPath, dstPath)', 'Appends contents of srcPath onto dstPath.', ([src, dst], ctx) => {
    const content = ctx.vfs.readText(resolvePath(toStringVal(src), ctx));
    ctx.vfs.appendText(resolvePath(toStringVal(dst), ctx), content);
    return pInt(1);
  }),
  st('COPYFILE', 2, 2, 'CopyFile(srcPath, dstPath)', 'Copies file within VirtualFS.', ([src, dst], ctx) =>
    pBool(ctx.vfs.copyFile(resolvePath(toStringVal(src), ctx), resolvePath(toStringVal(dst), ctx))),
  ),

  // Browser sandbox boundaries: raw TCP sockets & listeners are blocked by browser security model
  st('CONNECTTOIP', 2, 2, 'ConnectToIP(ip, port)', 'Raw TCP sockets unavailable in browser sandbox (use HTTP fetch).', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('CONNECTTOHOST', 2, 2, 'ConnectToHost(host, port)', 'Raw TCP sockets unavailable in browser sandbox (use HTTP fetch).', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('SETNETWORKPORT', 1, 1, 'SetNetworkPort(port)', 'Raw TCP ports unavailable in browser sandbox.', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('CHECKFORNETWORKCONNECTION', 1, 1, 'CheckForNetworkConnection(conn)', 'Raw TCP sockets unavailable in browser sandbox.', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('OPENNETWORKLISTENER', 1, 1, 'OpenNetworkListener(port)', 'Inbound TCP listeners unavailable in browser sandbox.', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('ACCEPTNETWORKCONNECTION', 2, 2, 'AcceptNetworkConnection(l, t)', 'Inbound TCP listeners unavailable in browser sandbox.', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('WAITFORNETWORKCONNECTION', 1, 1, 'WaitForNetworkConnection(l)', 'Inbound TCP listeners unavailable in browser sandbox.', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('CLOSENETWORKCONNECTION', 1, 1, 'CloseNetworkConnection(c)', 'Raw TCP sockets unavailable in browser sandbox.', () => pInt(1), 'PEBLStream', 'unsupported'),
  st('SENDDATA', 2, 2, 'SendData(conn, data)', 'Raw TCP send unavailable in browser sandbox.', () => pInt(0), 'PEBLStream', 'unsupported'),
  st('GETDATA', 2, 2, 'GetData(conn, len)', 'Raw TCP receive unavailable in browser sandbox.', () => pStr(''), 'PEBLStream', 'unsupported'),
  st('GETMYIPADDRESS', 1, 1, 'GetMyIPAddress(conn)', 'Local IP lookup unavailable in browser sandbox.', () => pStr('127.0.0.1'), 'PEBLStream', 'unsupported'),

  // HTTP via Fetch API (upstream PEBLStream.cpp arg order, gated by ctx.allowNetwork)
  st('GETHTTPTEXT', 3, 3, 'GetHTTPText(host, port, path)', 'Fetches remote text via fetch() when network policy permits; returns [status, text].', async ([host, portVal, pathVal], ctx) => {
    if (!ctx.allowNetwork) {
      ctx.print('Blocked GetHTTPText: offline local-only policy is active.', true);
      return pList([pInt(0), pStr('Network disabled (offline mode)')]);
    }
    try {
      const h = toStringVal(host);
      const port = toInt(portVal) || 443;
      const scheme = port === 80 ? 'http' : 'https';
      const defaultPort = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80);
      const p = toStringVal(pathVal);
      const url = h.startsWith('http') ? h + p : `${scheme}://${h}${defaultPort ? '' : `:${port}`}${p.startsWith('/') ? p : `/${p}`}`;
      const resp = await fetch(url);
      return pList([pInt(resp.status), pStr(await resp.text())]);
    } catch (err) {
      return pList([pInt(0), pStr((err as Error).message)]);
    }
  }),
  st('GETHTTPFILE', 4, 4, 'GetHTTPFile(host, port, url, saveName)', 'Downloads remote file into VirtualFS when network policy permits; returns HTTP status.', async ([host, portVal, pathVal, outFile], ctx) => {
    if (!ctx.allowNetwork) {
      ctx.print('Blocked GetHTTPFile: offline local-only policy is active.', true);
      return pInt(0);
    }
    try {
      const h = toStringVal(host);
      const port = toInt(portVal) || 443;
      const scheme = port === 80 ? 'http' : 'https';
      const defaultPort = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80);
      const p = toStringVal(pathVal);
      const url = h.startsWith('http') ? h + p : `${scheme}://${h}${defaultPort ? '' : `:${port}`}${p.startsWith('/') ? p : `/${p}`}`;
      const resp = await fetch(url);
      if (resp.ok) {
        ctx.vfs.writeText(resolvePath(toStringVal(outFile), ctx), await resp.text());
      }
      return pInt(resp.status);
    } catch {
      return pInt(0);
    }
  }),
  st('POSTHTTP', 5, 5, 'PostHTTP(host, port, path, headers, body)', 'Sends HTTP POST request when network policy permits; returns [status, text].', async ([host, portVal, pathVal, _hdr, body], ctx) => {
    if (!ctx.allowNetwork) {
      ctx.print('Blocked PostHTTP: offline local-only policy is active.', true);
      return pList([pInt(0), pStr('Network disabled (offline mode)')]);
    }
    try {
      const h = toStringVal(host);
      const port = toInt(portVal) || 443;
      const scheme = port === 80 ? 'http' : 'https';
      const defaultPort = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80);
      const p = toStringVal(pathVal);
      const url = h.startsWith('http') ? h + p : `${scheme}://${h}${defaultPort ? '' : `:${port}`}${p.startsWith('/') ? p : `/${p}`}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: toStringVal(body),
      });
      return pList([pInt(resp.status), pStr(await resp.text())]);
    } catch (err) {
      return pList([pInt(0), pStr((err as Error).message)]);
    }
  }),
  st('POSTHTTPFILE', 6, 6, 'PostHTTPFile(host, port, path, headers, file, field)', 'Uploads VirtualFS file via HTTP POST FormData when network policy permits.', async ([host, portVal, pathVal, _hdr, filePath, field], ctx) => {
    if (!ctx.allowNetwork) {
      ctx.print('Blocked PostHTTPFile: offline local-only policy is active.', true);
      return pList([pInt(0), pStr('Network disabled (offline mode)')]);
    }
    try {
      const h = toStringVal(host);
      const port = toInt(portVal) || 443;
      const scheme = port === 80 ? 'http' : 'https';
      const defaultPort = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80);
      const p = toStringVal(pathVal);
      const url = h.startsWith('http') ? h + p : `${scheme}://${h}${defaultPort ? '' : `:${port}`}${p.startsWith('/') ? p : `/${p}`}`;
      const resolved = resolvePath(toStringVal(filePath), ctx);
      const content = ctx.vfs.readText(resolved);
      const fd = new FormData();
      fd.append(toStringVal(field) || 'fileToUpload', new Blob([content], { type: 'text/plain' }), resolved);
      const resp = await fetch(url, { method: 'POST', body: fd });
      return pList([pInt(resp.status), pStr(await resp.text())]);
    } catch (err) {
      return pList([pInt(0), pStr((err as Error).message)]);
    }
  }),

  st('MD5SUM', 1, 1, 'MD5Sum(str)', 'Returns lowercase hex MD5 digest of string.', ([v]) => pStr(md5Hex(toStringVal(v)))),
  st('MD5FILE', 1, 1, 'MD5File(path)', 'Returns lowercase hex MD5 digest of file in VirtualFS.', ([p], ctx) =>
    pStr(md5Hex(ctx.vfs.readText(resolvePath(toStringVal(p), ctx)))),
  ),
  st('WRITEPNG', 3, 3, 'WritePNG(filename, win, rangeOrWidget)', 'Exports canvas (or [x,y,w,h] sub-region) as PNG data URL in VirtualFS.', ([filename, winVal, rangeOrWidget], ctx) => {
    const dest = resolvePath(toStringVal(filename), ctx);
    if (ctx.renderer.exportPng) {
      const target =
        rangeOrWidget.kind === 'object'
          ? (rangeOrWidget.obj as never)
          : winVal.kind === 'object'
            ? (winVal.obj as never)
            : (ctx.getMainWindow() as never);
      const range =
        rangeOrWidget.kind === 'list' && rangeOrWidget.items.length === 4
          ? (rangeOrWidget.items.map((x) => toInt(x)) as [number, number, number, number])
          : undefined;
      if (target) {
        const dataUrl = ctx.renderer.exportPng(target, range);
        if (dataUrl) {
          ctx.vfs.writeText(dest, dataUrl);
          return pInt(1);
        }
      }
    }
    return pInt(0);
  }),
  st('PARSEJSON', 1, 1, 'ParseJSON(jsonStr)', 'Parses JSON text into PEBL CustomObject / List / primitives (lenient for PEBL BOM, control chars, trailing commas).', ([v]) => {
    const raw = toStringVal(v).trim();
    if (!raw) return PEBL_UNDEF;
    try {
      const parsed = parseLenientJson(raw);
      return fromJsValue(parsed, (n) => makeCustomObject(n));
    } catch {
      return PEBL_UNDEF;
    }
  }),

  // LSL Web-Bridge (emits structured event markers to UI telemetry & optional WebSocket bridge)
  st('CREATELSLOUTLET', 1, 3, 'CreateLSLOutlet(name, type:"Markers", id:"pebl-web")', 'Creates a web LSL marker stream outlet.', (args, ctx) => {
    ctx.lslOutletName = toStringVal(args[0]) || 'PEBL';
    ctx.onLslMarker?.(`__OUTLET_OPEN__:${ctx.lslOutletName}`, ctx.events.now());
    return pInt(1);
  }),
  st('SENDLSLMARKER', 1, 1, 'SendLSLMarker(marker)', 'Emits a timestamped marker to the web LSL bridge.', ([m], ctx) => {
    const text = toStringVal(m);
    ctx.onLslMarker?.(text, ctx.events.now());
    return pInt(1);
  }),
  st('CLOSELSLOUTLET', 0, 0, 'CloseLSLOutlet()', 'Closes the active web LSL marker outlet.', (_args, ctx) => {
    ctx.lslOutletName = null;
    return pInt(1);
  }),
  st('LSLHASCONSUMERS', 0, 0, 'LSLHasConsumers()', 'Reports whether an LSL consumer listener is attached.', (_args, ctx) =>
    pInt(ctx.onLslMarker ? 1 : 0),
  ),
  st('LSLLOCALCLOCK', 0, 0, 'LSLLocalClock()', 'Returns monotonic clock in seconds.', (_args, ctx) =>
    pFloat(ctx.events.now() / 1000),
  ),

  // Hardware ports (matching Functions.h #ifdef PEBL_USEPORTS): parallel ports unsupported; COM ports use Web Serial API
  st('OPENPPORT', 1, 1, 'OpenPPort(addr)', 'Legacy IEEE-1284 parallel port hardware unavailable in browser sandbox.', () => pInt(0), 'PEBLStream (Ports)', 'unsupported'),
  st('SETPPORTSTATE', 2, 2, 'SetPPortState(port, val)', 'Legacy IEEE-1284 parallel port hardware unavailable in browser sandbox.', () => pInt(0), 'PEBLStream (Ports)', 'unsupported'),
  st('GETPPORTSTATE', 1, 1, 'GetPPortState(port)', 'Legacy IEEE-1284 parallel port hardware unavailable in browser sandbox.', () => pInt(0), 'PEBLStream (Ports)', 'unsupported'),
  st('SETPPORTMODE', 2, 2, 'SetPPortMode(port, mode)', 'Legacy IEEE-1284 parallel port hardware unavailable in browser sandbox.', () => pInt(0), 'PEBLStream (Ports)', 'unsupported'),
  st('OPENCOMPORT', 2, 3, 'OpenComPort(port, baud, mode:"8N1")', 'Opens a serial port via Web Serial API (Chromium desktop with user gesture).', async (args, ctx) => {
    const mode = args.length >= 3 ? toStringVal(args[2]) : '8N1';
    const com = new PComPort(toInt(args[0]), toInt(args[1]), mode);
    ctx.registerDisposable?.(() => {
      void com.close();
    });
    const ok = await com.openWebSerial();
    return ok ? pObj(com) : pInt(0);
  }, 'PEBLStream (Ports)'),
  st('COMPORTSENDBYTE', 2, 2, 'ComPortSendByte(port, byte)', 'Sends a single byte over an open Web Serial PComPort.', async ([portVal, byteVal]) => {
    if (portVal.kind !== 'object' || !(portVal.obj instanceof PComPort)) return pInt(0);
    const ok = await portVal.obj.sendByte(toInt(byteVal));
    return pInt(ok ? 1 : 0);
  }, 'PEBLStream (Ports)'),
  st('COMPORTGETBYTE', 1, 1, 'ComPortGetByte(port)', 'Reads next queued byte (0–255) from a Web Serial PComPort, or -1 if empty.', ([portVal]) => {
    if (portVal.kind !== 'object' || !(portVal.obj instanceof PComPort)) return pInt(-1);
    return pInt(portVal.obj.getByte());
  }, 'PEBLStream (Ports)'),
];
