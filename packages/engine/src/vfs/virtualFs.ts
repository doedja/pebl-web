export interface WrittenFile {
  path: string;
  content: string;
  updatedAt: number;
}

export interface VirtualFS {
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  readText(path: string): string;
  readBinary(path: string): Uint8Array | null;
  writeBinary?(path: string, data: Uint8Array): void;
  writeText(path: string, content: string): void;
  appendText(path: string, content: string): void;
  deleteFile(path: string): boolean;
  copyFile(src: string, dst: string): boolean;
  mkdir(path: string): void;
  listDirectory(path: string): string[];
  getWrittenFiles(): WrittenFile[];
  getBaseUrlForAsset?(path: string): string | null;
  registerPendingFlush?(path: string, flushFn: () => void, onClear?: () => void): void;
  unregisterPendingFlush?(path: string, flushFn?: () => void): void;
  flushPath?(path: string): void;
  flushAll?(): void;
}

export function normalizeVfsPath(raw: string): string {
  let p = raw.replace(/\\/g, '/').trim();
  // Strip leading ./ repeatedly
  while (p.startsWith('./')) p = p.slice(2);
  // Collapse double slashes
  p = p.replace(/\/+/g, '/');
  // Strip trailing slash except root
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  // Resolve simple .. segments
  const isAbs = p.startsWith('/');
  const parts = p.split('/').filter(Boolean);
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== '..') {
        resolved.pop();
      } else if (!isAbs) {
        resolved.push(part);
      }
    } else {
      resolved.push(part);
    }
  }
  return (isAbs ? '/' : '') + resolved.join('/');
}

export class MemoryFS implements VirtualFS {
  private readonly files = new Map<string, { content: string; updatedAt: number; written: boolean }>();
  private readonly binaries = new Map<string, Uint8Array>();
  private readonly dirs = new Set<string>(['', '.', 'data', 'params', 'translations']);
  private readonly lowerIndex = new Map<string, string>();
  private readonly assetUrls = new Map<string, string>();
  private readonly pendingFlushes = new Map<string, { flush: () => void; onClear?: () => void }>();
  private readonly onWrite?: (path: string, content: string) => void;

  constructor(opts?: { onWrite?: (path: string, content: string) => void }) {
    this.onWrite = opts?.onWrite;
  }

  registerPendingFlush(rawPath: string, flushFn: () => void, onClear?: () => void): void {
    const key = normalizeVfsPath(rawPath).toLowerCase();
    const prev = this.pendingFlushes.get(key);
    if (prev && prev.flush !== flushFn) {
      prev.onClear?.();
    }
    this.pendingFlushes.set(key, { flush: flushFn, onClear });
  }

  unregisterPendingFlush(rawPath: string, flushFn?: () => void): void {
    if (this.pendingFlushes.size === 0) return;
    const key = normalizeVfsPath(rawPath).toLowerCase();
    const prev = this.pendingFlushes.get(key);
    if (prev && (!flushFn || prev.flush === flushFn)) {
      this.pendingFlushes.delete(key);
      prev.onClear?.();
    }
  }

  flushPath(rawPath: string): void {
    if (this.pendingFlushes.size === 0) return;
    const norm = normalizeVfsPath(rawPath);
    const key = norm.toLowerCase();
    let entry = this.pendingFlushes.get(key);
    if (entry) {
      this.pendingFlushes.delete(key);
      entry.onClear?.();
      entry.flush();
      return;
    }
    const stripped = norm.replace(/^\/usr\/local\/share\/pebl2\//i, '').replace(/^\/+/, '').toLowerCase();
    if (stripped !== key) {
      entry = this.pendingFlushes.get(stripped);
      if (entry) {
        this.pendingFlushes.delete(stripped);
        entry.onClear?.();
        entry.flush();
      }
    }
  }

  flushAll(): void {
    if (this.pendingFlushes.size === 0) return;
    const entries = Array.from(this.pendingFlushes.values());
    this.pendingFlushes.clear();
    for (let i = 0; i < entries.length; i++) {
      entries[i].onClear?.();
      entries[i].flush();
    }
  }

  private resolveKey(rawPath: string): string | null {
    const norm = normalizeVfsPath(rawPath);
    if (this.files.has(norm) || this.binaries.has(norm)) return norm;
    // Strip upstream Emscripten resource prefix or leading slashes (handles `//media/settings/...`)
    const stripped = norm.replace(/^\/usr\/local\/share\/pebl2\//i, '').replace(/^\/+/, '');
    if (stripped !== norm) {
      if (this.files.has(stripped) || this.binaries.has(stripped)) return stripped;
      const lowerS = this.lowerIndex.get(stripped.toLowerCase());
      if (lowerS) return lowerS;
    }
    const lower = this.lowerIndex.get(norm.toLowerCase());
    if (lower) return lower;
    return null;
  }

  private registerParentDirs(norm: string): void {
    const parts = norm.split('/').filter(Boolean);
    let cur = '';
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      this.dirs.add(cur);
    }
  }

  preloadText(rawPath: string, content: string): void {
    const norm = normalizeVfsPath(rawPath);
    this.files.set(norm, { content, updatedAt: Date.now(), written: false });
    this.lowerIndex.set(norm.toLowerCase(), norm);
    this.registerParentDirs(norm);
  }

  preloadBinary(rawPath: string, data: Uint8Array, assetUrl?: string): void {
    const norm = normalizeVfsPath(rawPath);
    this.binaries.set(norm, data);
    this.lowerIndex.set(norm.toLowerCase(), norm);
    if (assetUrl) this.assetUrls.set(norm, assetUrl);
    this.registerParentDirs(norm);
  }

  writeBinary(rawPath: string, data: Uint8Array): void {
    this.preloadBinary(rawPath, data);
  }

  registerAssetUrl(rawPath: string, url: string): void {
    const norm = normalizeVfsPath(rawPath);
    this.assetUrls.set(norm, url);
    this.lowerIndex.set(norm.toLowerCase(), norm);
    this.registerParentDirs(norm);
  }

  getBaseUrlForAsset(rawPath: string): string | null {
    const norm = normalizeVfsPath(rawPath);
    if (this.assetUrls.has(norm)) return this.assetUrls.get(norm)!;
    const stripped = norm.replace(/^\/usr\/local\/share\/pebl2\//i, '').replace(/^\/+/, '');
    if (this.assetUrls.has(stripped)) return this.assetUrls.get(stripped)!;
    const key = this.lowerIndex.get(norm.toLowerCase()) ?? this.lowerIndex.get(stripped.toLowerCase());
    if (key && this.assetUrls.has(key)) return this.assetUrls.get(key)!;
    return null;
  }

  exists(rawPath: string): boolean {
    if (this.pendingFlushes.size > 0) this.flushPath(rawPath);
    if (this.resolveKey(rawPath) !== null) return true;
    const norm = normalizeVfsPath(rawPath);
    if (this.assetUrls.has(norm)) return true;
    return this.isDirectory(rawPath);
  }

  isDirectory(rawPath: string): boolean {
    const norm = normalizeVfsPath(rawPath);
    if (norm === '' || norm === '.' || norm === '/') return true;
    if (this.dirs.has(norm)) return true;
    const lowerNorm = norm.toLowerCase();
    for (const d of this.dirs) {
      if (d.toLowerCase() === lowerNorm) return true;
    }
    return false;
  }

  readText(rawPath: string): string {
    if (this.pendingFlushes.size > 0) this.flushPath(rawPath);
    const key = this.resolveKey(rawPath);
    if (!key) return '';
    const entry = this.files.get(key);
    if (entry) return entry.content;
    const bin = this.binaries.get(key);
    if (bin) return new TextDecoder().decode(bin);
    return '';
  }

  readBinary(rawPath: string): Uint8Array | null {
    if (this.pendingFlushes.size > 0) this.flushPath(rawPath);
    const key = this.resolveKey(rawPath);
    if (!key) return null;
    return this.binaries.get(key) ?? null;
  }

  writeText(rawPath: string, content: string): void {
    const norm = normalizeVfsPath(rawPath);
    const lower = norm.toLowerCase();
    // External writeText supersedes any stale buffered stream registered for this path
    if (this.pendingFlushes.size > 0) {
      const prev = this.pendingFlushes.get(lower);
      if (prev) {
        this.pendingFlushes.delete(lower);
        prev.onClear?.();
      }
    }
    const updatedAt = Date.now();
    this.files.set(norm, { content, updatedAt, written: true });
    this.lowerIndex.set(lower, norm);
    this.registerParentDirs(norm);
    this.onWrite?.(norm, content);
  }

  appendText(rawPath: string, content: string): void {
    if (this.pendingFlushes.size > 0) this.flushPath(rawPath);
    const norm = normalizeVfsPath(rawPath);
    const existing = this.resolveKey(rawPath);
    const prev = existing ? this.files.get(existing)?.content ?? '' : '';
    const next = prev + content;
    this.writeText(norm, next);
  }

  deleteFile(rawPath: string): boolean {
    if (this.pendingFlushes.size > 0) {
      const lower = normalizeVfsPath(rawPath).toLowerCase();
      const prev = this.pendingFlushes.get(lower);
      if (prev) {
        this.pendingFlushes.delete(lower);
        prev.onClear?.();
      }
    }
    const key = this.resolveKey(rawPath);
    if (!key) return false;
    this.lowerIndex.delete(key.toLowerCase());
    this.binaries.delete(key);
    this.assetUrls.delete(key);
    return this.files.delete(key);
  }

  copyFile(src: string, dst: string): boolean {
    if (this.pendingFlushes.size > 0) this.flushPath(src);
    const key = this.resolveKey(src);
    if (!key) return false;
    const f = this.files.get(key);
    if (f) {
      this.writeText(dst, f.content);
      return true;
    }
    const b = this.binaries.get(key);
    if (b) {
      this.preloadBinary(dst, b.slice());
      return true;
    }
    return false;
  }

  mkdir(rawPath: string): void {
    const norm = normalizeVfsPath(rawPath);
    if (!norm) return;
    this.dirs.add(norm);
    this.registerParentDirs(norm);
  }

  listDirectory(rawPath: string): string[] {
    if (this.pendingFlushes.size > 0) this.flushAll();
    const norm = normalizeVfsPath(rawPath);
    const prefix = norm === '' || norm === '.' || norm === '/' ? '' : `${norm}/`;
    const entries = new Set<string>();
    const lowerPrefix = prefix.toLowerCase();

    for (const k of [...this.files.keys(), ...this.binaries.keys(), ...this.assetUrls.keys()]) {
      if (prefix === '') {
        const first = k.split('/')[0];
        if (first) entries.add(first);
      } else if (k.toLowerCase().startsWith(lowerPrefix)) {
        const rest = k.slice(prefix.length);
        const first = rest.split('/')[0];
        if (first) entries.add(first);
      }
    }
    for (const d of this.dirs) {
      if (!d || d === '.') continue;
      if (prefix === '') {
        const first = d.split('/')[0];
        if (first) entries.add(first);
      } else if (d.toLowerCase().startsWith(lowerPrefix)) {
        const rest = d.slice(prefix.length);
        const first = rest.split('/')[0];
        if (first) entries.add(first);
      }
    }
    return Array.from(entries).sort();
  }

  getWrittenFiles(): WrittenFile[] {
    if (this.pendingFlushes.size > 0) this.flushAll();
    const out: WrittenFile[] = [];
    for (const [path, entry] of this.files.entries()) {
      if (entry.written) {
        out.push({ path, content: entry.content, updatedAt: entry.updatedAt });
      }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}
