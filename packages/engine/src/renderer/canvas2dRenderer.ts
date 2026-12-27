import {
  PCanvas,
  PColor,
  PFont,
  PImageBox,
  PLabel,
  PMovie,
  PShape,
  PTextBox,
  PWidget,
  PWindow,
  resolveColorByName,
} from '../objects/peblObjects.js';
import { fetchWithRetry, sleepAbortable } from '../net/fetchWithRetry.js';
import { pNum, toNumber, type PeblValue } from '../runtime/value.js';
import type { FrameTelemetry, IRenderer } from './renderer.js';

const TEXTBOX_PAD_X = 4;
const TEXTBOX_PAD_Y = 3;
const TEXTBOX_LINE_HEIGHT_RATIO = 1.18;
const FORMATTED_LINE_HEIGHT_RATIO = 1.2;
const MAX_TEXTBOX_BITMAPS = 64;
const MAX_TEXTBOX_BITMAP_PIXELS = 4_000_000;
const DEFAULT_FONT_FAMILY = '"PEBL-DejaVuSans", "Geist", system-ui, sans-serif';

const FONT_ALIAS_MAP: Record<string, string> = {
  'dejavusans.ttf': '"PEBL-DejaVuSans", "Geist", system-ui, sans-serif',
  'dejavusans-bold.ttf': '"PEBL-DejaVuSans-Bold", "PEBL-DejaVuSans", system-ui, sans-serif',
  'dejavusansmono.ttf': '"PEBL-DejaVuSansMono", "Geist Mono", ui-monospace, monospace',
  'dejavuserif.ttf': '"PEBL-DejaVuSerif", Georgia, serif',
  'dejavuserif-bold.ttf': '"PEBL-DejaVuSerif-Bold", "PEBL-DejaVuSerif", Georgia, serif',
  'notosans-regular.ttf': '"PEBL-NotoSans", "PEBL-DejaVuSans", system-ui, sans-serif',
  'notosans-bold.ttf': '"PEBL-NotoSans-Bold", "PEBL-NotoSans", system-ui, sans-serif',
  'notosansmono-regular.ttf': '"PEBL-NotoSansMono", "Geist Mono", monospace',
  'notosansmono-bold.ttf': '"PEBL-NotoSansMono-Bold", "Geist Mono", monospace',
  'notoserif-regular.ttf': '"PEBL-NotoSerif", Georgia, serif',
  'notoserif-bold.ttf': '"PEBL-NotoSerif-Bold", Georgia, serif',
  'vera.ttf': '"PEBL-DejaVuSans", system-ui, sans-serif',
  'verabd.ttf': '"PEBL-DejaVuSans-Bold", system-ui, sans-serif',
  'veramono.ttf': '"PEBL-DejaVuSansMono", ui-monospace, monospace',
  'verase.ttf': '"PEBL-DejaVuSerif", Georgia, serif',
  'calibri.ttf': '"PEBL-DejaVuSans", system-ui, sans-serif',
  'arial.ttf': '"PEBL-DejaVuSans", Arial, sans-serif',
  'freesans.ttf': '"PEBL-DejaVuSans", system-ui, sans-serif',
  'optician-sans.otf': '"PEBL-OpticianSans", "PEBL-DejaVuSans", sans-serif',
  'stimulasia.ttf': '"PEBL-Stimulasia", "PEBL-DejaVuSans", sans-serif',
};

const FONT_URL_MAP: Record<string, string> = {
  'PEBL-DejaVuSans': '/pebl/media/fonts/DejaVuSans.ttf',
  'PEBL-DejaVuSans-Bold': '/pebl/media/fonts/DejaVuSans-Bold.ttf',
  'PEBL-DejaVuSansMono': '/pebl/media/fonts/DejaVuSansMono.ttf',
  'PEBL-DejaVuSerif': '/pebl/media/fonts/DejaVuSerif.ttf',
  'PEBL-DejaVuSerif-Bold': '/pebl/media/fonts/DejaVuSerif-Bold.ttf',
  'PEBL-NotoSans': '/pebl/media/fonts/NotoSans-Regular.ttf',
  'PEBL-NotoSans-Bold': '/pebl/media/fonts/NotoSans-Bold.ttf',
  'PEBL-NotoSansMono': '/pebl/media/fonts/NotoSansMono-Regular.ttf',
  'PEBL-NotoSansMono-Bold': '/pebl/media/fonts/NotoSansMono-Bold.ttf',
  'PEBL-NotoSerif': '/pebl/media/fonts/NotoSerif-Regular.ttf',
  'PEBL-NotoSerif-Bold': '/pebl/media/fonts/NotoSerif-Bold.ttf',
  'PEBL-OpticianSans': '/pebl/media/fonts/Optician-Sans.otf',
  'PEBL-Stimulasia': '/pebl/media/fonts/Stimulasia.ttf',
};

let globalFontGeneration = 0;
const fontPromises = new Map<string, Promise<FontFace | null>>();
const loadedFontFamilies = new Set<string>();
const fontLoadListeners = new Set<(family: string) => void>();

export function resolvePeblFontFamily(familyOrFilename: string): string {
  if (familyOrFilename in FONT_URL_MAP) return familyOrFilename;
  const slash = familyOrFilename.lastIndexOf('/');
  const base = (slash >= 0 ? familyOrFilename.slice(slash + 1) : familyOrFilename).toLowerCase() || 'dejavusans.ttf';
  const alias = FONT_ALIAS_MAP[base] ?? '"PEBL-DejaVuSans", "Geist", system-ui, sans-serif';
  const matches = alias.matchAll(/"(PEBL-[^"]+)"/g);
  for (const m of matches) {
    if (m[1] in FONT_URL_MAP) return m[1];
  }
  return 'PEBL-DejaVuSans';
}

async function readFontFromCache(url: string): Promise<ArrayBuffer | null> {
  try {
    if (typeof caches === 'undefined' || typeof caches.match !== 'function') return null;
    const cached = await caches.match(url);
    if (cached && cached.ok) return await cached.arrayBuffer();
  } catch {
    // ignore Cache Storage errors
  }
  return null;
}

async function writeFontToCache(url: string, resp: Response): Promise<void> {
  try {
    if (typeof caches === 'undefined' || typeof caches.open !== 'function') return;
    const keys = typeof caches.keys === 'function' ? await caches.keys() : [];
    const target = keys.find((k) => k.startsWith('pebl-assets-')) ?? 'pebl-assets-fonts';
    const cache = await caches.open(target);
    await cache.put(url, resp);
  } catch {
    // ignore Cache Storage quota/security errors
  }
}

export function onPeblFontLoaded(listener: (family: string) => void): () => void {
  fontLoadListeners.add(listener);
  return () => {
    fontLoadListeners.delete(listener);
  };
}

/**
 * Lazily loads a single PEBL font family on demand (deduplicated per family).
 * Failed loads are evicted from the in-flight map so transient errors recover on retry.
 */
export function ensureFontFamilyLoaded(
  familyOrFilename: string,
  baseUrlPrefix = '',
): Promise<FontFace | null> {
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') {
    return Promise.resolve(null);
  }
  const family = resolvePeblFontFamily(familyOrFilename);
  const relUrl = FONT_URL_MAP[family];
  if (!relUrl) return Promise.resolve(null);

  const existing = fontPromises.get(family);
  if (existing) return existing;

  const fullUrl = `${baseUrlPrefix}${relUrl}`;
  let load!: Promise<FontFace | null>;
  load = (async (): Promise<FontFace | null> => {
    let face: FontFace;
    if (typeof fetch === 'function') {
      let buf = await readFontFromCache(fullUrl);
      if (!buf) {
        const resp = await fetchWithRetry(fullUrl, { retries: 2, baseDelayMs: 80, priority: 'low' });
        if (!resp.ok) {
          throw new Error(`Failed to fetch font ${fullUrl} (HTTP ${resp.status})`);
        }
        const toCache = typeof resp.clone === 'function' ? resp.clone() : null;
        buf = await resp.arrayBuffer();
        if (toCache) void writeFontToCache(fullUrl, toCache);
      }
      face = new FontFace(family, buf);
    } else {
      face = new FontFace(family, `url(${fullUrl})`);
    }
    const loaded = await face.load();
    document.fonts.add(loaded);
    loadedFontFamilies.add(family);
    globalFontGeneration++;
    for (const listener of fontLoadListeners) {
      try {
        listener(family);
      } catch {
        // ignore listener failure
      }
    }
    return loaded;
  })().catch(() => {
    // Clear failed entry so subsequent uses retry cleanly instead of permanent failure
    if (fontPromises.get(family) === load) {
      fontPromises.delete(family);
    }
    return null;
  });

  fontPromises.set(family, load);
  return load;
}

/**
 * Backward-compatible helper: lazily loads only the requested PEBL font family
 * (defaults to PEBL-DejaVuSans) instead of eagerly firing all 9 fonts (3.5 MB).
 */
export function ensurePeblFontsLoaded(baseUrlPrefix = '', family = 'PEBL-DejaVuSans'): void {
  void ensureFontFamilyLoaded(family, baseUrlPrefix);
}

export function resetPeblFontCacheForTests(): void {
  fontPromises.clear();
  loadedFontFamilies.clear();
  fontLoadListeners.clear();
}

export interface LoadedImageResult {
  width: number;
  height: number;
  data: HTMLImageElement;
}

export interface LoadImageOptions {
  retries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
}

const MAX_IMAGE_CACHE_ENTRIES = 250;
const imageCache = new Map<string, Promise<LoadedImageResult | null>>();
const abortedImagePromises = new WeakSet<Promise<LoadedImageResult | null>>();

function touchImageCacheLru(url: string, entry: Promise<LoadedImageResult | null>): void {
  imageCache.delete(url);
  while (imageCache.size >= MAX_IMAGE_CACHE_ENTRIES) {
    const oldest = imageCache.keys().next().value;
    if (oldest === undefined) break;
    imageCache.delete(oldest);
  }
  imageCache.set(url, entry);
}

function loadSingleImageAttempt(url: string, signal?: AbortSignal): Promise<LoadedImageResult | null> {
  if (typeof Image === 'undefined' || signal?.aborted) {
    return Promise.resolve(null);
  }
  return new Promise<LoadedImageResult | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = 'high';
    let done = false;
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (done) return;
      done = true;
      cleanup();
      try {
        img.src = '';
      } catch {
        // ignore
      }
      resolve(null);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    img.onload = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve({ width: img.naturalWidth, height: img.naturalHeight, data: img });
    };
    img.onerror = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Loads an image through a bounded LRU cache (max 250 entries) with retry on
 * transient network failures and cache eviction on error/abort.
 */
export function loadCachedImage(
  url: string,
  opts: LoadImageOptions = {},
): Promise<LoadedImageResult | null> {
  const existing = imageCache.get(url);
  if (existing) {
    touchImageCacheLru(url, existing);
    return existing;
  }
  if (opts.signal?.aborted || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }

  const maxRetries = Math.max(0, opts.retries ?? 3);
  const baseDelayMs = opts.baseDelayMs ?? 80;
  const { signal } = opts;

  let promise!: Promise<LoadedImageResult | null>;
  promise = (async () => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) {
        abortedImagePromises.add(promise);
        break;
      }
      const loaded = await loadSingleImageAttempt(url, signal);
      if (loaded) return loaded;
      if (signal?.aborted) {
        abortedImagePromises.add(promise);
        break;
      }
      if (attempt === maxRetries) break;
      try {
        await sleepAbortable(baseDelayMs * Math.pow(2, attempt), signal);
      } catch {
        abortedImagePromises.add(promise);
        break;
      }
    }
    // Evict failed or aborted entries so subsequent requests retry cleanly
    if (imageCache.get(url) === promise) {
      imageCache.delete(url);
    }
    return null;
  })();

  touchImageCacheLru(url, promise);
  return promise;
}

/**
 * Preloads unique image URLs into the shared bounded LRU image cache with
 * bounded concurrency (default: 6) and abort support.
 */
export async function preloadImageUrls(
  urls: string[],
  opts: { concurrency?: number; retries?: number; baseDelayMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  if (typeof Image === 'undefined' || urls.length === 0 || opts.signal?.aborted) return;
  const uniqueUrls = Array.from(new Set(urls));
  const pending = uniqueUrls.filter((u) => !imageCache.has(u));
  if (pending.length === 0) return;

  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 6, pending.length));
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length && !opts.signal?.aborted) {
      const url = pending[cursor++];
      if (!url || imageCache.has(url)) continue;
      await loadCachedImage(url, {
        retries: opts.retries ?? 3,
        baseDelayMs: opts.baseDelayMs ?? 80,
        signal: opts.signal,
      });
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

export function clearImageCache(): void {
  imageCache.clear();
}

export function getImageCacheSize(): number {
  return imageCache.size;
}

const fontFamilyCache = new Map<string, string>();

function resolveFontFamily(filename: string): string {
  let fam = fontFamilyCache.get(filename);
  if (fam !== undefined) return fam;
  const slash = filename.lastIndexOf('/');
  const base = (slash >= 0 ? filename.slice(slash + 1) : filename).toLowerCase() || 'dejavusans.ttf';
  fam = FONT_ALIAS_MAP[base] ?? DEFAULT_FONT_FAMILY;
  fontFamilyCache.set(filename, fam);
  void ensureFontFamilyLoaded(filename);
  return fam;
}

const fontCssCache = new WeakMap<PFont, { version: number; css: string }>();

function cssFont(font: PFont, overrideSize?: number): string {
  if (overrideSize === undefined || overrideSize === font.size) {
    const cached = fontCssCache.get(font);
    if (cached && cached.version === font._version) return cached.css;
    const family = resolveFontFamily(font.filename);
    const css = `${font.italic ? 'italic ' : ''}${font.bold ? 'bold ' : ''}${font.size}px ${family}`;
    fontCssCache.set(font, { version: font._version, css });
    return css;
  }
  const family = resolveFontFamily(font.filename);
  return `${font.italic ? 'italic ' : ''}${font.bold ? 'bold ' : ''}${overrideSize}px ${family}`;
}

function isWhitespaceOnly(s: string): boolean {
  const len = s.length;
  if (len === 0) return false;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 10 && c !== 13 && c !== 160) return false;
  }
  return true;
}

export interface WrappedLine {
  text: string;
  startIndex: number;
  width: number;
}

interface RichSpan {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  sizeScale: number;
  color: string | null;
}

interface RichBlock {
  indent: number;
  isRule: boolean;
  sizeScale: number;
  spans: RichSpan[];
}

export interface FormattedSegment {
  text: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string | null;
  width: number;
  cssFont: string;
}

export interface FormattedLine {
  isRule: boolean;
  indent: number;
  height: number;
  width: number;
  segments: FormattedSegment[];
}

function decodeHtmlEntities(input: string): string {
  if (input.indexOf('&') < 0) return input;
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function parseFormattedBlocks(raw: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  let current: RichBlock = { indent: 0, isRule: false, sizeScale: 1, spans: [] };
  let boldDepth = 0;
  let italicDepth = 0;
  let underlineDepth = 0;
  const sizeStack: number[] = [1];
  const colorStack: Array<string | null> = [null];
  const indentStack: number[] = [0];

  const flushBlock = (allowEmpty = false) => {
    if (allowEmpty || current.spans.length > 0 || current.isRule) {
      blocks.push(current);
    }
    current = {
      indent: indentStack[indentStack.length - 1] ?? 0,
      isRule: false,
      sizeScale: sizeStack[sizeStack.length - 1] ?? 1,
      spans: [],
    };
  };

  const pushText = (txt: string) => {
    if (!txt) return;
    const parts = txt.split(/\r?\n/);
    parts.forEach((part, idx) => {
      if (part) {
        current.spans.push({
          text: decodeHtmlEntities(part),
          bold: boldDepth > 0,
          italic: italicDepth > 0,
          underline: underlineDepth > 0,
          sizeScale: sizeStack[sizeStack.length - 1] ?? 1,
          color: colorStack[colorStack.length - 1] ?? null,
        });
      }
      if (idx < parts.length - 1) flushBlock(true);
    });
  };

  const tagRe = /<\/?([a-z][a-z0-9]*)([^>]*)>/gi;
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(raw)) !== null) {
    if (m.index > cursor) pushText(raw.slice(cursor, m.index));
    const isClose = m[0].startsWith('</');
    const tag = m[1].toLowerCase();
    const attrs = m[2] ?? '';

    if (tag === 'br') {
      flushBlock(true);
    } else if (tag === 'hr') {
      flushBlock(false);
      blocks.push({ indent: 0, isRule: true, sizeScale: 1, spans: [] });
      current = {
        indent: indentStack[indentStack.length - 1] ?? 0,
        isRule: false,
        sizeScale: sizeStack[sizeStack.length - 1] ?? 1,
        spans: [],
      };
    } else if (tag === 'b' || tag === 'strong') {
      boldDepth = isClose ? Math.max(0, boldDepth - 1) : boldDepth + 1;
    } else if (tag === 'i' || tag === 'em') {
      italicDepth = isClose ? Math.max(0, italicDepth - 1) : italicDepth + 1;
    } else if (tag === 'u') {
      underlineDepth = isClose ? Math.max(0, underlineDepth - 1) : underlineDepth + 1;
    } else if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      if (!isClose) {
        flushBlock(false);
        boldDepth++;
        sizeStack.push(tag === 'h1' ? 1.5 : tag === 'h2' ? 1.3 : 1.15);
        current.sizeScale = sizeStack[sizeStack.length - 1];
      } else {
        flushBlock(false);
        boldDepth = Math.max(0, boldDepth - 1);
        if (sizeStack.length > 1) sizeStack.pop();
        current.sizeScale = sizeStack[sizeStack.length - 1] ?? 1;
      }
    } else if (tag === 'p') {
      if (!isClose) {
        flushBlock(false);
        const sm = attrs.match(/size\s*=\s*["']?(\d+(?:\.\d+)?)["']?/i);
        sizeStack.push(sm ? Math.max(0.5, Math.min(3, Number(sm[1]) / 100)) : 1);
        current.sizeScale = sizeStack[sizeStack.length - 1];
      } else {
        flushBlock(false);
        if (sizeStack.length > 1) sizeStack.pop();
        current.sizeScale = sizeStack[sizeStack.length - 1] ?? 1;
      }
    } else if (tag === 'li') {
      if (!isClose) {
        flushBlock(false);
        pushText('• ');
      } else {
        flushBlock(false);
      }
    } else if (tag === 'indent') {
      if (!isClose) {
        const im = attrs.match(/=\s*["']?(\d+)["']?/);
        indentStack.push(im ? Math.max(0, Math.min(200, Number(im[1]))) : 20);
        current.indent = indentStack[indentStack.length - 1];
      } else {
        if (indentStack.length > 1) indentStack.pop();
        current.indent = indentStack[indentStack.length - 1] ?? 0;
      }
    } else if (tag === 'size') {
      if (!isClose) {
        const sm = attrs.match(/=\s*["']?(\d+(?:\.\d+)?)["']?/);
        sizeStack.push(sm ? Math.max(0.5, Math.min(3, Number(sm[1]) / 100)) : 1);
      } else if (sizeStack.length > 1) {
        sizeStack.pop();
      }
    } else if (tag === 'color') {
      if (!isClose) {
        const cm = attrs.match(/=\s*["']?([^"'\s>]+)["']?/);
        colorStack.push(cm ? resolveColorByName(cm[1]).toCss() : null);
      } else if (colorStack.length > 1) {
        colorStack.pop();
      }
    }
    cursor = tagRe.lastIndex;
  }
  if (cursor < raw.length) pushText(raw.slice(cursor));
  flushBlock(false);
  return blocks.length > 0 ? blocks : [{ indent: 0, isRule: false, sizeScale: 1, spans: [] }];
}

function layoutFormattedBlocks(
  ctx: CanvasRenderingContext2D,
  font: PFont,
  baseSize: number,
  blocks: RichBlock[],
  innerW: number,
  lineWrap: boolean,
  maxHeightLimit?: number,
): FormattedLine[] | null {
  const out: FormattedLine[] = [];
  const baseFamily = resolveFontFamily(font.filename);
  let activeFont = '';
  let totalH = 0;

  const setFont = (css: string) => {
    if (activeFont !== css) {
      ctx.font = css;
      activeFont = css;
    }
  };

  for (let bi = 0; bi < blocks.length; bi++) {
    const blk = blocks[bi];
    if (blk.isRule) {
      const rh = Math.max(8, Math.round(baseSize * 0.6));
      totalH += rh;
      if (maxHeightLimit !== undefined && totalH > maxHeightLimit) return null;
      out.push({ isRule: true, indent: 0, height: rh, width: innerW, segments: [] });
      continue;
    }
    const maxLineW = Math.max(20, innerW - blk.indent);
    const defaultH = Math.ceil(baseSize * blk.sizeScale * FORMATTED_LINE_HEIGHT_RATIO);
    if (blk.spans.length === 0) {
      totalH += defaultH;
      if (maxHeightLimit !== undefined && totalH > maxHeightLimit) return null;
      out.push({ isRule: false, indent: blk.indent, height: defaultH, width: 0, segments: [] });
      continue;
    }

    let lineSegs: FormattedSegment[] = [];
    let segMerged: boolean[] = [];
    let lineW = 0;
    let lineH = defaultH;

    const commitLine = (): boolean => {
      // Re-measure coalesced multi-token segments once so kerning & subsequent segment offsets stay exact
      if (lineSegs.length > 0) {
        let exactW = 0;
        for (let i = 0; i < lineSegs.length; i++) {
          const seg = lineSegs[i];
          if (segMerged[i]) {
            setFont(seg.cssFont);
            seg.width = ctx.measureText(seg.text).width;
          }
          exactW += seg.width;
        }
        lineW = exactW;
      }
      totalH += lineH;
      if (maxHeightLimit !== undefined && totalH > maxHeightLimit) return false;
      out.push({ isRule: false, indent: blk.indent, height: lineH, width: lineW, segments: lineSegs });
      lineSegs = [];
      segMerged = [];
      lineW = 0;
      lineH = defaultH;
      return true;
    };

    for (let si = 0; si < blk.spans.length; si++) {
      const sp = blk.spans[si];
      const fSize = Math.max(8, Math.round(baseSize * sp.sizeScale));
      const b = font.bold || sp.bold;
      const it = font.italic || sp.italic;
      const ul = font.underline || sp.underline;
      const segCss = `${it ? 'italic ' : ''}${b ? 'bold ' : ''}${fSize}px ${baseFamily}`;
      setFont(segCss);

      const tokens = lineWrap ? sp.text.split(/(\s+)/) : [sp.text];
      for (let ti = 0; ti < tokens.length; ti++) {
        const tok = tokens[ti];
        if (!tok) continue;
        const ws = lineWrap ? isWhitespaceOnly(tok) : false;
        const w = ctx.measureText(tok).width;
        if (lineWrap && lineW > 0 && lineW + w > maxLineW && !ws) {
          if (!commitLine()) return null;
          setFont(segCss);
        }
        if (lineWrap && lineW === 0 && ws) continue;

        const prevIdx = lineSegs.length - 1;
        const prev = prevIdx >= 0 ? lineSegs[prevIdx] : null;
        if (
          prev &&
          prev.fontSize === fSize &&
          prev.bold === b &&
          prev.italic === it &&
          prev.underline === ul &&
          prev.color === sp.color
        ) {
          prev.text += tok;
          prev.width += w;
          segMerged[prevIdx] = true;
        } else {
          lineSegs.push({
            text: tok,
            fontSize: fSize,
            bold: b,
            italic: it,
            underline: ul,
            color: sp.color,
            width: w,
            cssFont: segCss,
          });
          segMerged.push(false);
        }
        lineW += w;
        const segH = Math.ceil(fSize * FORMATTED_LINE_HEIGHT_RATIO);
        if (segH > lineH) lineH = segH;
      }
    }
    if (lineSegs.length > 0) {
      if (!commitLine()) return null;
    }
  }
  return out;
}

export function layoutFormattedLines(
  ctx: CanvasRenderingContext2D,
  font: PFont,
  baseSize: number,
  rawText: string,
  innerW: number,
  lineWrap: boolean,
): FormattedLine[] {
  const blocks = parseFormattedBlocks(rawText);
  return layoutFormattedBlocks(ctx, font, baseSize, blocks, innerW, lineWrap) ?? [];
}

export function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  lineWrap: boolean,
  maxLinesLimit?: number,
): WrappedLine[] {
  const lines: WrappedLine[] = [];
  const paragraphs = text.split(/\r?\n/);
  let offset = 0;

  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p];
    if (!lineWrap || maxWidth <= 20 || para.length === 0) {
      lines.push({ text: para, startIndex: offset, width: ctx.measureText(para).width });
      if (maxLinesLimit !== undefined && lines.length > maxLinesLimit) return lines;
      offset += para.length + 1;
      continue;
    }

    let cursor = 0;
    while (cursor < para.length) {
      const remaining = cursor === 0 ? para : para.slice(cursor);
      const remW = ctx.measureText(remaining).width;
      if (remW <= maxWidth) {
        lines.push({
          text: remaining,
          startIndex: offset + cursor,
          width: remW,
        });
        if (maxLinesLimit !== undefined && lines.length > maxLinesLimit) return lines;
        break;
      }

      // Binary search max fitting characters
      let lo = 1;
      let hi = remaining.length;
      let loW = 0;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        const mw = ctx.measureText(remaining.slice(0, mid)).width;
        if (mw <= maxWidth) {
          lo = mid;
          loW = mw;
        } else {
          hi = mid - 1;
        }
      }

      let breakAt = lo;
      const slice = remaining.slice(0, lo);
      const lastSpace = slice.lastIndexOf(' ');
      const lastHyphen = slice.lastIndexOf('-');
      if (lastHyphen > lastSpace && lastHyphen + 1 < remaining.length) {
        breakAt = lastHyphen + 1;
      } else if (lastSpace > 0) {
        breakAt = lastSpace;
      }
      const lineStr = breakAt === lo ? slice : remaining.slice(0, breakAt);
      const lineW = breakAt === lo && loW > 0 ? loW : ctx.measureText(lineStr).width;
      lines.push({
        text: lineStr,
        startIndex: offset + cursor,
        width: lineW,
      });
      if (maxLinesLimit !== undefined && lines.length > maxLinesLimit) return lines;
      cursor += breakAt;
      if (para[cursor] === ' ') cursor++;
    }

    offset += para.length + 1;
  }

  return lines.length > 0 ? lines : [{ text: '', startIndex: 0, width: 0 }];
}

interface CanvasBacking {
  off: HTMLCanvasElement;
  octx: CanvasRenderingContext2D | null;
  ref: WeakRef<HTMLCanvasElement> | null;
  readbackHook: () => Uint8ClampedArray | null;
}

interface TextBoxLayoutEntry {
  text: string;
  fontFilename: string;
  fontSize: number;
  fontBold: boolean;
  fontItalic: boolean;
  fontUnderline: boolean;
  innerW: number;
  lineWrap: boolean;
  isFormatted: boolean;
  fontGen: number;
  cssFont: string;
  lines: WrappedLine[] | null;
  fLines: FormattedLine[] | null;
}

interface TextBoxBitmapEntry {
  layout: TextBoxLayoutEntry;
  w: number;
  h: number;
  justify: string;
  fgCss: string;
  bgCss: string;
  bgAlpha: number;
  dpr: number;
  fontGen: number;
  drawCount: number;
  canvas: HTMLCanvasElement | null;
  octx: CanvasRenderingContext2D | null;
  ref: WeakRef<HTMLCanvasElement> | null;
  physW: number;
  physH: number;
  drawW: number;
  drawH: number;
}

interface LabelLayoutEntry {
  text: string;
  directionNeg: boolean;
  formatted: boolean;
  fontFilename: string;
  fontSize: number;
  fontBold: boolean;
  fontItalic: boolean;
  fontUnderline: boolean;
  fontGen: number;
  effectiveText: string;
  cssFont: string;
  singleLine: boolean;
  lines: string[];
  widths: number[] | null;
  maxW: number;
  fLines: FormattedLine[] | null;
  totalH: number;
}

interface BezierCacheEntry {
  steps: number;
  coords: Float64Array;
  path: Path2D | null;
  polyline: Float64Array | null;
}

export class Canvas2DRenderer implements IRenderer {
  private static readonly FRAME_WINDOW = 90;
  private static readonly CALIBRATION_SAMPLES = 20;
  private static readonly IDLE_STOP_MS = 300;
  private static readonly TELEMETRY_INTERVAL_MS = 500;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private currentWindow: PWindow | null = null;
  private canvasCache = new WeakMap<PCanvas, CanvasBacking>();
  private offscreenCanvasRefs = new Set<WeakRef<HTMLCanvasElement>>();
  private canvasFinalizer: FinalizationRegistry<{ canvas: HTMLCanvasElement; ref: WeakRef<HTMLCanvasElement> | null }> | null = null;
  private textBoxLayoutCache = new WeakMap<PTextBox, TextBoxLayoutEntry>();
  private textBoxBitmapCache = new WeakMap<PTextBox, TextBoxBitmapEntry>();
  private textBoxBitmapLru: Array<WeakRef<PTextBox>> = [];
  private labelLayoutCache = new WeakMap<PLabel, LabelLayoutEntry>();
  private bezierCache = new WeakMap<PShape, BezierCacheEntry>();
  private cachedRect: DOMRect | null = null;
  private rectCleanupFns: Array<() => void> = [];
  private fontGeneration = 0;
  private trackedFont = '';
  private trackedFill = '';
  private trackedAlign = '';
  private trackedBaseline = '';
  private readonly frameIntervals = new Float64Array(Canvas2DRenderer.FRAME_WINDOW);
  private frameIntervalIdx = 0;
  private frameIntervalCount = 0;
  private frameIntervalSum = 0;
  private lastFrameInterval = 16.67;
  private lastDrawTs = 0;
  private lastActivityTs = 0;
  private lastTelemetryTs = -Infinity;
  private calibrationRemaining = Canvas2DRenderer.CALIBRATION_SAMPLES;
  private droppedFrames = 0;
  private drawCalls = 0;
  private onTelemetry?: (t: FrameTelemetry) => void;
  private logicalWidth = 1280;
  private logicalHeight = 800;
  private currentDpr = 1;
  private monitorRafId: number | null = null;
  private monitorLastTs = 0;
  private pendingDrawResolvers = new Map<number, () => void>();
  private disposed = false;
  private unsubscribeFontLoaded: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, opts?: { onTelemetry?: (t: FrameTelemetry) => void }) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D context is unavailable');
    this.ctx = ctx;
    this.onTelemetry = opts?.onTelemetry;
    if (typeof FinalizationRegistry !== 'undefined') {
      const refs = this.offscreenCanvasRefs;
      this.canvasFinalizer = new FinalizationRegistry(({ canvas: off, ref }) => {
        off.width = 0;
        off.height = 0;
        if (ref) refs.delete(ref);
      });
    }

    this.setupRectInvalidation();
    this.unsubscribeFontLoaded = onPeblFontLoaded(() => {
      if (this.disposed || !this.currentWindow) return;
      this.remeasureTree(this.currentWindow);
      this.renderWindowImmediate(this.currentWindow);
    });
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (this.disposed) return;
        this.fontGeneration++;
        if (!this.currentWindow) return;
        this.remeasureTree(this.currentWindow);
        this.renderWindowImmediate(this.currentWindow);
      }).catch(() => {});
    }
    this.ensureDisplayMonitorRunning();
  }

  private getFontGen(): number {
    return globalFontGeneration + this.fontGeneration;
  }

  private resetCtxTrack(): void {
    this.trackedFont = '';
    this.trackedFill = '';
    this.trackedAlign = '';
    this.trackedBaseline = '';
  }

  private setupRectInvalidation(): void {
    const invalidate = () => {
      this.cachedRect = null;
    };

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(invalidate);
      ro.observe(this.canvas);
      if (this.canvas.parentElement) {
        ro.observe(this.canvas.parentElement);
      }
      this.rectCleanupFns.push(() => ro.disconnect());
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', invalidate, { passive: true });
      window.addEventListener('scroll', invalidate, { capture: true, passive: true });
      this.rectCleanupFns.push(() => {
        window.removeEventListener('resize', invalidate);
        window.removeEventListener('scroll', invalidate, { capture: true });
      });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('fullscreenchange', invalidate);
      this.rectCleanupFns.push(() => {
        document.removeEventListener('fullscreenchange', invalidate);
      });
    }
  }

  invalidateCanvasRect(): void {
    this.cachedRect = null;
  }

  private remeasureTree(widget: PWidget): void {
    if (widget instanceof PLabel) this.measureLabel(widget);
    else if (widget instanceof PTextBox) this.measureTextBox(widget);
    for (const child of widget.children) {
      this.remeasureTree(child);
    }
  }

  private recordFrameInterval(dt: number): void {
    const cap = Canvas2DRenderer.FRAME_WINDOW;
    if (this.frameIntervalCount < cap) {
      this.frameIntervals[this.frameIntervalIdx] = dt;
      this.frameIntervalSum += dt;
      this.frameIntervalCount++;
    } else {
      this.frameIntervalSum -= this.frameIntervals[this.frameIntervalIdx];
      this.frameIntervals[this.frameIntervalIdx] = dt;
      this.frameIntervalSum += dt;
    }
    this.frameIntervalIdx = (this.frameIntervalIdx + 1) % cap;
    this.lastFrameInterval = dt;
    const mean = this.frameIntervalSum / this.frameIntervalCount;
    if (this.frameIntervalCount >= 10 && dt > mean * 1.65) {
      this.droppedFrames++;
    }
  }

  private emitTelemetry(now: number, force = false): void {
    if (!this.onTelemetry) return;
    if (!force && now - this.lastTelemetryTs < Canvas2DRenderer.TELEMETRY_INTERVAL_MS) {
      return;
    }
    this.lastTelemetryTs = now;
    this.onTelemetry(this.getTelemetry());
  }

  private ensureDisplayMonitorRunning(): void {
    if (this.disposed || this.monitorRafId !== null || typeof requestAnimationFrame !== 'function') {
      return;
    }
    const tick = (now: number) => {
      this.monitorRafId = null;
      if (this.disposed) return;

      if (this.monitorLastTs > 0 && (typeof document === 'undefined' || !document.hidden)) {
        const dt = now - this.monitorLastTs;
        if (dt > 1 && dt < 200) {
          this.recordFrameInterval(dt);
          if (this.calibrationRemaining > 0) {
            this.calibrationRemaining--;
            if (this.calibrationRemaining === 0) {
              this.emitTelemetry(now, true);
            }
          }
        }
      }
      this.monitorLastTs = now;

      const moviePlaying = this.currentWindow !== null && this.hasPlayingMovie(this.currentWindow);
      if (moviePlaying && this.currentWindow) {
        this.renderWindowImmediate(this.currentWindow);
      }

      const recentlyActive =
        this.lastActivityTs > 0 && now - this.lastActivityTs < Canvas2DRenderer.IDLE_STOP_MS;
      if (this.calibrationRemaining > 0 || moviePlaying || recentlyActive) {
        this.monitorRafId = requestAnimationFrame(tick);
      } else {
        // Pause monitor cleanly when idle; reset timestamp so restart never logs a huge dt
        this.monitorLastTs = 0;
      }
    };
    this.monitorRafId = requestAnimationFrame(tick);
  }

  notifyMoviePlayback(): void {
    if (this.disposed) return;
    this.lastActivityTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.ensureDisplayMonitorRunning();
  }

  private hasPlayingMovie(widget: PWidget): boolean {
    if (widget instanceof PMovie && widget.visible && widget.playing) return true;
    for (const child of widget.children) {
      if (this.hasPlayingMovie(child)) return true;
    }
    return false;
  }

  attachWindow(win: PWindow): void {
    this.currentWindow = win;
    this.logicalWidth = Math.max(1, Math.round(win.width));
    this.logicalHeight = Math.max(1, Math.round(win.height));
    this.cachedRect = null;
    this.syncBackingStore();
  }

  private syncBackingStore(): void {
    const dpr = Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 2);
    this.currentDpr = dpr;
    const targetW = Math.round(this.logicalWidth * dpr);
    const targetH = Math.round(this.logicalHeight * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this.cachedRect = null;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  clientToWindow(clientX: number, clientY: number): [number, number] {
    let rect = this.cachedRect;
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      rect = this.canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [0, 0];
      this.cachedRect = rect;
    }
    const x = ((clientX - rect.left) / rect.width) * this.logicalWidth;
    const y = ((clientY - rect.top) / rect.height) * this.logicalHeight;
    return [Math.round(x), Math.round(y)];
  }

  setCursorVisible(visible: boolean): void {
    this.canvas.style.cursor = visible ? 'default' : 'none';
  }

  private getLabelLayout(ctx: CanvasRenderingContext2D, label: PLabel, needWidths: boolean): LabelLayoutEntry {
    const rawText = label.text;
    const directionNeg = label.direction < 0;
    const formatted = label.formatted;
    const font = label.font;
    const fontFilename = font.filename;
    const fontSize = font.size;
    const fontBold = font.bold;
    const fontItalic = font.italic;
    const fontUnderline = font.underline;
    const fontGen = this.getFontGen();

    let entry = this.labelLayoutCache.get(label);
    if (
      entry &&
      entry.text === rawText &&
      entry.directionNeg === directionNeg &&
      entry.formatted === formatted &&
      entry.fontFilename === fontFilename &&
      entry.fontSize === fontSize &&
      entry.fontBold === fontBold &&
      entry.fontItalic === fontItalic &&
      entry.fontUnderline === fontUnderline &&
      entry.fontGen === fontGen
    ) {
      if (!formatted && needWidths && entry.widths === null) {
        ctx.font = entry.cssFont;
        const widths = new Array<number>(entry.lines.length);
        let maxW = 0;
        for (let i = 0; i < entry.lines.length; i++) {
          const lw = ctx.measureText(entry.lines[i]).width;
          widths[i] = lw;
          if (lw > maxW) maxW = lw;
        }
        entry.widths = widths;
        entry.maxW = maxW;
      }
      return entry;
    }

    const effectiveText = directionNeg ? Array.from(rawText).reverse().join('') : rawText;
    const fontStr = cssFont(font);

    if (formatted) {
      const fLines = layoutFormattedLines(ctx, font, fontSize, effectiveText, 4096, false);
      let maxW = 0;
      let totalH = 0;
      for (let i = 0; i < fLines.length; i++) {
        if (fLines[i].width > maxW) maxW = fLines[i].width;
        totalH += fLines[i].height;
      }
      entry = {
        text: rawText,
        directionNeg,
        formatted: true,
        fontFilename,
        fontSize,
        fontBold,
        fontItalic,
        fontUnderline,
        fontGen,
        effectiveText,
        cssFont: fontStr,
        singleLine: false,
        lines: [],
        widths: null,
        maxW,
        fLines,
        totalH,
      };
      this.labelLayoutCache.set(label, entry);
      return entry;
    }

    const singleLine = effectiveText.indexOf('\n') < 0 && effectiveText.indexOf('\r') < 0;
    const lines = singleLine ? [effectiveText] : effectiveText.split(/\r?\n/);
    let widths: number[] | null = null;
    let maxW = 0;
    if (needWidths) {
      ctx.font = fontStr;
      widths = new Array<number>(lines.length);
      for (let i = 0; i < lines.length; i++) {
        const lw = ctx.measureText(lines[i]).width;
        widths[i] = lw;
        if (lw > maxW) maxW = lw;
      }
    }

    entry = {
      text: rawText,
      directionNeg,
      formatted: false,
      fontFilename,
      fontSize,
      fontBold,
      fontItalic,
      fontUnderline,
      fontGen,
      effectiveText,
      cssFont: fontStr,
      singleLine,
      lines,
      widths,
      maxW,
      fLines: null,
      totalH: lines.length * Math.ceil(fontSize * 1.25),
    };
    this.labelLayoutCache.set(label, entry);
    return entry;
  }

  measureLabel(label: PLabel): void {
    const ctx = this.ctx;
    ctx.save();
    const entry = this.getLabelLayout(ctx, label, true);
    const lineH = Math.ceil(label.font.size * 1.25);
    if (entry.formatted) {
      label.props.set('WIDTH', pNum(Math.max(1, Math.ceil(entry.maxW))));
      label.props.set('HEIGHT', pNum(Math.max(lineH, entry.totalH)));
    } else {
      label.props.set('WIDTH', pNum(Math.max(1, Math.ceil(entry.maxW))));
      label.props.set('HEIGHT', pNum(Math.max(lineH, entry.lines.length * lineH)));
    }
    ctx.restore();
  }

  private getTextBoxLayout(
    ctx: CanvasRenderingContext2D,
    tb: PTextBox,
    innerW: number,
  ): TextBoxLayoutEntry {
    const text = tb.text;
    const font = tb.font;
    const fontFilename = font.filename;
    const fontSize = font.size;
    const fontBold = font.bold;
    const fontItalic = font.italic;
    const fontUnderline = font.underline;
    const lineWrap = tb.lineWrap;
    const isFormatted = tb.formatted;
    const fontGen = this.getFontGen();

    const cached = this.textBoxLayoutCache.get(tb);
    if (
      cached &&
      cached.text === text &&
      cached.fontFilename === fontFilename &&
      cached.fontSize === fontSize &&
      cached.fontBold === fontBold &&
      cached.fontItalic === fontItalic &&
      cached.fontUnderline === fontUnderline &&
      cached.innerW === innerW &&
      cached.lineWrap === lineWrap &&
      cached.isFormatted === isFormatted &&
      cached.fontGen === fontGen
    ) {
      return cached;
    }

    const fontStr = cssFont(font, fontSize);
    let lines: WrappedLine[] | null = null;
    let fLines: FormattedLine[] | null = null;
    if (isFormatted) {
      fLines = layoutFormattedLines(ctx, font, fontSize, text, innerW, lineWrap);
    } else {
      ctx.font = fontStr;
      lines = wrapTextLines(ctx, text, innerW, lineWrap);
    }

    const entry: TextBoxLayoutEntry = {
      text,
      fontFilename,
      fontSize,
      fontBold,
      fontItalic,
      fontUnderline,
      innerW,
      lineWrap,
      isFormatted,
      fontGen,
      cssFont: fontStr,
      lines,
      fLines,
    };
    this.textBoxLayoutCache.set(tb, entry);
    return entry;
  }

  measureTextBox(tb: PTextBox): void {
    const ctx = this.ctx;
    ctx.save();
    const padX = TEXTBOX_PAD_X;
    const padY = TEXTBOX_PAD_Y;
    const innerW = Math.max(10, Math.max(1, tb.width) - padX * 2);
    const lineWrap = tb.lineWrap;
    const isAdaptive = tb.isAdaptive;
    const isFormatted = tb.formatted;
    const startSize = tb.font.size;
    let fontSize = startSize;
    const fontGen = this.getFontGen();

    if (isFormatted) {
      const blocks = parseFormattedBlocks(tb.text);
      const maxH = tb.height - padY * 2;
      let fLines: FormattedLine[];

      if (isAdaptive && tb.height > 20 && startSize > 10) {
        const probe0 = layoutFormattedBlocks(ctx, tb.font, startSize, blocks, innerW, lineWrap, maxH);
        if (probe0 !== null) {
          fLines = probe0;
        } else {
          const maxK = Math.min(30, Math.ceil(startSize - 10));
          let lo = 1;
          let hi = maxK;
          let bestK = maxK;
          let bestLines: FormattedLine[] | null = null;

          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const candSize = startSize - mid;
            const cand = layoutFormattedBlocks(ctx, tb.font, candSize, blocks, innerW, lineWrap, maxH);
            if (cand !== null) {
              bestK = mid;
              bestLines = cand;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }

          fontSize = startSize - bestK;
          if (bestLines !== null) {
            fLines = bestLines;
          } else {
            fLines = layoutFormattedBlocks(ctx, tb.font, fontSize, blocks, innerW, lineWrap) ?? [];
          }
          if (fontSize !== startSize) {
            tb.font.props.set('SIZE', pNum(fontSize));
          }
        }
      } else {
        fLines = layoutFormattedBlocks(ctx, tb.font, fontSize, blocks, innerW, lineWrap) ?? [];
      }

      let totalH = 0;
      for (let i = 0; i < fLines.length; i++) totalH += fLines[i].height;
      tb.lineBreaks = fLines.map((_, idx) => idx);
      tb.props.set('NUMTEXTLINES', pNum(fLines.length));
      tb.props.set('TEXTCOMPLETE', pNum(totalH + padY * 2 <= tb.height ? 1 : 0));

      this.textBoxLayoutCache.set(tb, {
        text: tb.text,
        fontFilename: tb.font.filename,
        fontSize,
        fontBold: tb.font.bold,
        fontItalic: tb.font.italic,
        fontUnderline: tb.font.underline,
        innerW,
        lineWrap,
        isFormatted: true,
        fontGen,
        cssFont: cssFont(tb.font, fontSize),
        lines: null,
        fLines,
      });
      ctx.restore();
      return;
    }

    let lines: WrappedLine[];
    let lineH = Math.ceil(fontSize * TEXTBOX_LINE_HEIGHT_RATIO);
    const maxH = tb.height - padY * 2;

    if (isAdaptive && tb.height > 20 && startSize > 10) {
      const maxAllowed0 = Math.floor(maxH / lineH);
      let fit0: WrappedLine[] | null = null;
      if (maxAllowed0 >= 1) {
        ctx.font = cssFont(tb.font, startSize);
        const cand0 = wrapTextLines(ctx, tb.text, innerW, lineWrap, maxAllowed0);
        if (cand0.length <= maxAllowed0) {
          fit0 = cand0;
        }
      }

      if (fit0 !== null) {
        lines = fit0;
      } else {
        const maxK = Math.min(30, Math.ceil(startSize - 10));
        let lo = 1;
        let hi = maxK;
        let bestK = maxK;
        let bestLines: WrappedLine[] | null = null;

        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const candSize = startSize - mid;
          const candLineH = Math.ceil(candSize * TEXTBOX_LINE_HEIGHT_RATIO);
          const maxAllowed = Math.floor(maxH / candLineH);
          if (maxAllowed < 1) {
            lo = mid + 1;
            continue;
          }
          ctx.font = cssFont(tb.font, candSize);
          const candLines = wrapTextLines(ctx, tb.text, innerW, lineWrap, maxAllowed);
          if (candLines.length <= maxAllowed) {
            bestK = mid;
            bestLines = candLines;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }

        fontSize = startSize - bestK;
        lineH = Math.ceil(fontSize * TEXTBOX_LINE_HEIGHT_RATIO);
        if (bestLines !== null) {
          lines = bestLines;
        } else {
          ctx.font = cssFont(tb.font, fontSize);
          lines = wrapTextLines(ctx, tb.text, innerW, lineWrap);
        }
        if (fontSize !== startSize) {
          tb.font.props.set('SIZE', pNum(fontSize));
        }
      }
    } else {
      ctx.font = cssFont(tb.font, fontSize);
      lines = wrapTextLines(ctx, tb.text, innerW, lineWrap);
    }

    tb.lineBreaks = lines.map((l) => l.startIndex);
    const visibleLines = Math.max(1, Math.floor((tb.height - padY * 2) / lineH));
    tb.props.set('NUMTEXTLINES', pNum(lines.length));
    tb.props.set('TEXTCOMPLETE', pNum(lines.length <= visibleLines ? 1 : 0));

    this.textBoxLayoutCache.set(tb, {
      text: tb.text,
      fontFilename: tb.font.filename,
      fontSize,
      fontBold: tb.font.bold,
      fontItalic: tb.font.italic,
      fontUnderline: tb.font.underline,
      innerW,
      lineWrap,
      isFormatted: false,
      fontGen,
      cssFont: cssFont(tb.font, fontSize),
      lines,
      fLines: null,
    });
    ctx.restore();
  }

  getCursorFromClick(tb: PTextBox, localX: number, localY: number): number {
    const ctx = this.ctx;
    ctx.save();
    const padX = TEXTBOX_PAD_X;
    const padY = TEXTBOX_PAD_Y;
    const innerW = Math.max(10, Math.max(1, tb.width) - padX * 2);
    const lineH = Math.ceil(tb.font.size * TEXTBOX_LINE_HEIGHT_RATIO);
    const fontStr = cssFont(tb.font);
    ctx.font = fontStr;

    let lines: WrappedLine[];
    if (!tb.formatted) {
      const layout = this.getTextBoxLayout(ctx, tb, innerW);
      lines = layout.lines ?? wrapTextLines(ctx, tb.text, innerW, tb.lineWrap);
    } else {
      lines = wrapTextLines(ctx, tb.text, innerW, tb.lineWrap);
    }

    const lineIdx = Math.max(0, Math.min(lines.length - 1, Math.floor((localY - padY) / lineH)));
    const line = lines[lineIdx];
    const targetX = Math.max(0, localX - padX);
    let bestCol = 0;
    let bestDist = Infinity;
    for (let i = 0; i <= line.text.length; i++) {
      const w = ctx.measureText(line.text.slice(0, i)).width;
      const d = Math.abs(w - targetX);
      if (d < bestDist) {
        bestDist = d;
        bestCol = i;
      }
    }
    ctx.restore();
    return line.startIndex + bestCol;
  }

  async loadImage(url: string): Promise<{ width: number; height: number; data: unknown } | null> {
    const p = loadCachedImage(url);
    const loaded = await p;
    if (loaded) return loaded;
    if (!this.disposed && abortedImagePromises.has(p)) {
      return loadCachedImage(url);
    }
    return null;
  }

  private trackOffscreenCanvas(owner: object, off: HTMLCanvasElement): WeakRef<HTMLCanvasElement> | null {
    const ref = typeof WeakRef !== 'undefined' ? new WeakRef(off) : null;
    if (ref) this.offscreenCanvasRefs.add(ref);
    this.canvasFinalizer?.register(owner, { canvas: off, ref }, owner);
    return ref;
  }

  private ensureCanvasBacking(pCanvas: PCanvas): CanvasBacking {
    const w = Math.max(1, Math.round(pCanvas.width));
    const h = Math.max(1, Math.round(pCanvas.height));
    let backing = this.canvasCache.get(pCanvas);
    let created = false;

    if (!backing || backing.off.width !== w || backing.off.height !== h) {
      if (backing) {
        this.canvasFinalizer?.unregister(pCanvas);
        if (backing.ref) this.offscreenCanvasRefs.delete(backing.ref);
        backing.off.width = 0;
        backing.off.height = 0;
      }
      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const octx = off.getContext('2d');
      const ref = this.trackOffscreenCanvas(pCanvas, off);
      // Readback closure captures only octx/off (never pCanvas or renderer) so WeakMap GC works cleanly.
      const readbackHook = () => {
        if (!octx || off.width <= 0 || off.height <= 0) return null;
        try {
          return octx.getImageData(0, 0, off.width, off.height).data;
        } catch {
          return null;
        }
      };
      backing = { off, octx, ref, readbackHook };
      this.canvasCache.set(pCanvas, backing);
      created = true;
    }

    if ((created || pCanvas.dirty) && backing.octx) {
      pCanvas.syncToContext2D(backing.octx, w, h, created, backing.readbackHook);
    }

    return backing;
  }

  drawToCanvas(widget: PWidget): void {
    if (widget instanceof PCanvas) {
      const backing = this.ensureCanvasBacking(widget);
      const { octx, readbackHook } = backing;
      // If unbaked and it has children (e.g. jewels/globallocal/antisaccade Draw(canv)), stamp them synchronously!
      if (octx && widget.children.length > 0 && !widget.baked) {
        for (const child of widget.children) {
          this.renderWidget(octx, child);
        }
        widget.baked = true;
        widget.markGpuWritten(readbackHook);
      } else if (octx && widget.children.length > 0 && !(widget.parentWidget instanceof PCanvas)) {
        // Repeated Draw(canv) stamping on a top-level canvas (e.g. jewels/globallocal loops)
        for (const child of widget.children) {
          this.renderWidget(octx, child);
        }
        widget.markGpuWritten(readbackHook);
      }
      // If this canvas itself is attached to a parent canvas (e.g. flanker Arrow -> MakeStim), stamp onto parent!
      if (widget.parentWidget instanceof PCanvas) {
        const parentBacking = this.ensureCanvasBacking(widget.parentWidget);
        if (parentBacking.octx) {
          this.renderCanvas(parentBacking.octx, widget);
          widget.parentWidget.baked = true;
          widget.parentWidget.markGpuWritten(parentBacking.readbackHook);
        }
      }
      return;
    }

    if (widget.parentWidget instanceof PCanvas) {
      const parentBacking = this.ensureCanvasBacking(widget.parentWidget);
      if (parentBacking.octx) {
        this.renderWidget(parentBacking.octx, widget);
        widget.parentWidget.baked = true;
        widget.parentWidget.markGpuWritten(parentBacking.readbackHook);
      }
    }
  }

  private renderWidget(ctx: CanvasRenderingContext2D, widget: PWidget): void {
    if (!widget.visible) return;

    if (widget instanceof PLabel) {
      this.renderLabel(ctx, widget);
    } else if (widget instanceof PTextBox) {
      this.renderTextBox(ctx, widget);
    } else if (widget instanceof PCanvas) {
      this.renderCanvas(ctx, widget);
    } else if (widget instanceof PImageBox) {
      this.renderImage(ctx, widget);
    } else if (widget instanceof PMovie) {
      this.renderMovie(ctx, widget);
    } else if (widget instanceof PShape) {
      this.renderShape(ctx, widget);
    } else if (widget.children.length > 0) {
      for (const child of widget.children) {
        this.renderWidget(ctx, child);
      }
    }
  }

  private applyTransform(ctx: CanvasRenderingContext2D, w: PWidget): void {
    ctx.translate(w.x, w.y);
    if (w.rotation !== 0) {
      ctx.rotate((-w.rotation * Math.PI) / 180);
    }
    if (w.zoomX !== 1 || w.zoomY !== 1) {
      ctx.scale(w.zoomX, w.zoomY);
    }
  }

  private renderLabel(ctx: CanvasRenderingContext2D, label: PLabel): void {
    const rawText = label.text;
    if (!rawText) return;

    const font = label.font;
    const isFormatted = label.formatted;
    const bg = font.bgColor;
    // Upstream PlatformFont.cpp:373-425: aa == 0 (EasyLabel & Layout.pbl headers) ALWAYS uses transparent Blended mode!
    const drawBg = font.antiAliased && bg.a > 0;
    const needWidths = drawBg || font.underline;

    // Fast path for the dominant EasyLabel / aa=0 plain-text case: no save/restore, no translate, no measureText!
    if (!isFormatted && !needWidths && label.rotation === 0 && label.zoomX === 1 && label.zoomY === 1) {
      const entry = this.getLabelLayout(ctx, label, false);
      const fgCss = font.fgColor.toCss();
      if (ctx === this.ctx) {
        if (this.trackedFont !== entry.cssFont) {
          ctx.font = entry.cssFont;
          this.trackedFont = entry.cssFont;
        }
        if (this.trackedFill !== fgCss) {
          ctx.fillStyle = fgCss;
          this.trackedFill = fgCss;
        }
        if (this.trackedAlign !== 'center') {
          ctx.textAlign = 'center';
          this.trackedAlign = 'center';
        }
        if (this.trackedBaseline !== 'middle') {
          ctx.textBaseline = 'middle';
          this.trackedBaseline = 'middle';
        }
      } else {
        ctx.font = entry.cssFont;
        ctx.fillStyle = fgCss;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
      }

      if (entry.singleLine) {
        ctx.fillText(entry.effectiveText, label.x, label.y);
      } else {
        const lines = entry.lines;
        const lineH = Math.ceil(font.size * 1.25);
        const startY = label.y - (lines.length * lineH) / 2 + lineH * 0.5;
        for (let i = 0; i < lines.length; i++) {
          ctx.fillText(lines[i], label.x, startY + i * lineH);
        }
      }
      return;
    }

    ctx.save();
    this.applyTransform(ctx, label);

    if (isFormatted) {
      const entry = this.getLabelLayout(ctx, label, true);
      const fLines = entry.fLines!;
      const defaultFg = font.fgColor.toCss();
      if (drawBg && entry.maxW > 0) {
        ctx.fillStyle = bg.toCss();
        ctx.fillRect(-entry.maxW / 2 - 2, -entry.totalH / 2 - 1, entry.maxW + 4, entry.totalH + 2);
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let lastFont = '';
      let lastFill = '';
      let ly = -entry.totalH / 2;
      for (let li = 0; li < fLines.length; li++) {
        const line = fLines[li];
        let lx = -line.width / 2;
        const midY = ly + line.height / 2;
        const segs = line.segments;
        for (let si = 0; si < segs.length; si++) {
          const seg = segs[si];
          if (seg.cssFont !== lastFont) {
            ctx.font = seg.cssFont;
            lastFont = seg.cssFont;
          }
          const fill = seg.color ?? defaultFg;
          if (fill !== lastFill) {
            ctx.fillStyle = fill;
            lastFill = fill;
          }
          ctx.fillText(seg.text, lx, midY);
          if (seg.underline) {
            ctx.fillRect(lx, midY + seg.fontSize * 0.45, seg.width, Math.max(1, seg.fontSize / 16));
          }
          lx += seg.width;
        }
        ly += line.height;
      }
      ctx.restore();
      return;
    }

    const entry = this.getLabelLayout(ctx, label, needWidths);
    const lines = entry.lines;
    const lineH = Math.ceil(font.size * 1.25);
    const totalH = lines.length * lineH;

    if (drawBg && entry.maxW > 0) {
      ctx.fillStyle = bg.toCss();
      ctx.fillRect(-entry.maxW / 2 - 2, -totalH / 2 - 1, entry.maxW + 4, totalH + 2);
    }

    ctx.font = entry.cssFont;
    ctx.fillStyle = font.fgColor.toCss();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const widths = entry.widths;
    for (let i = 0; i < lines.length; i++) {
      const ly = -totalH / 2 + lineH * (i + 0.5);
      ctx.fillText(lines[i], 0, ly);
      if (font.underline && widths) {
        const lw = widths[i];
        ctx.fillRect(-lw / 2, ly + font.size * 0.45, lw, Math.max(1, font.size / 16));
      }
    }
    ctx.restore();
  }

  private drawTextBoxContent(
    ctx: CanvasRenderingContext2D,
    tb: PTextBox,
    layout: TextBoxLayoutEntry,
    w: number,
    h: number,
    justify: string,
    fgCss: string,
    bgCss: string,
    bgAlpha: number,
  ): void {
    if (bgAlpha > 0) {
      ctx.fillStyle = bgCss;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();

    const padX = TEXTBOX_PAD_X;
    const padY = TEXTBOX_PAD_Y;
    const innerW = layout.innerW;

    if (layout.isFormatted) {
      const fLines = layout.fLines!;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      let lastFont = '';
      let lastFill = '';
      let ly = padY;
      for (let li = 0; li < fLines.length; li++) {
        const line = fLines[li];
        if (ly > h) break;
        if (line.isRule) {
          if (lastFill !== fgCss) {
            ctx.fillStyle = fgCss;
            lastFill = fgCss;
          }
          ctx.globalAlpha = 0.35;
          ctx.fillRect(padX, ly + Math.floor(line.height / 2), innerW, 1);
          ctx.globalAlpha = 1;
          ly += line.height;
          continue;
        }
        let lx = padX + line.indent;
        const availW = Math.max(10, innerW - line.indent);
        if (justify === 'CENTER') {
          lx = padX + line.indent + (availW - line.width) / 2;
        } else if (justify === 'RIGHT') {
          lx = padX + line.indent + (availW - line.width);
        }
        const segs = line.segments;
        for (let si = 0; si < segs.length; si++) {
          const seg = segs[si];
          if (seg.cssFont !== lastFont) {
            ctx.font = seg.cssFont;
            lastFont = seg.cssFont;
          }
          const fill = seg.color ?? fgCss;
          if (fill !== lastFill) {
            ctx.fillStyle = fill;
            lastFill = fill;
          }
          const yOff = Math.max(0, Math.round((line.height - seg.fontSize * FORMATTED_LINE_HEIGHT_RATIO) / 2));
          ctx.fillText(seg.text, lx, ly + yOff);
          if (seg.underline) {
            ctx.fillRect(lx, ly + yOff + seg.fontSize * 1.05, seg.width, Math.max(1, seg.fontSize / 16));
          }
          lx += seg.width;
        }
        ly += line.height;
      }
      return;
    }

    const lineH = Math.ceil(layout.fontSize * TEXTBOX_LINE_HEIGHT_RATIO);
    ctx.font = layout.cssFont;
    ctx.fillStyle = fgCss;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const lines = layout.lines!;
    for (let idx = 0; idx < lines.length; idx++) {
      const ly = padY + idx * lineH;
      if (ly > h) break;
      const line = lines[idx];
      let lx = padX;
      if (justify === 'CENTER') {
        lx = padX + (innerW - line.width) / 2;
      } else if (justify === 'RIGHT') {
        lx = padX + (innerW - line.width);
      }
      ctx.fillText(line.text, lx, ly);

      // Draw caret if editable
      if (tb.editable) {
        const lineEnd = line.startIndex + line.text.length;
        const isLastLine = idx === lines.length - 1;
        if (
          tb.cursorPos >= line.startIndex &&
          (tb.cursorPos < lineEnd || (isLastLine && tb.cursorPos === lineEnd))
        ) {
          const caretOffset = ctx.measureText(
            line.text.slice(0, Math.max(0, tb.cursorPos - line.startIndex)),
          ).width;
          if (Math.floor(performance.now() / 520) % 2 === 0) {
            ctx.fillRect(lx + caretOffset, ly, 2, lineH - 2);
          }
        }
      }
    }
  }

  private evictOldestTextBoxBitmapsIfNeeded(): void {
    // Compact dead WeakRefs and evict oldest entries above MAX_TEXTBOX_BITMAPS
    if (this.textBoxBitmapLru.length <= MAX_TEXTBOX_BITMAPS) return;
    const alive: Array<WeakRef<PTextBox>> = [];
    for (let i = 0; i < this.textBoxBitmapLru.length; i++) {
      const ref = this.textBoxBitmapLru[i];
      const tb = ref.deref();
      if (tb && this.textBoxBitmapCache.get(tb)?.canvas) {
        alive.push(ref);
      }
    }
    while (alive.length > MAX_TEXTBOX_BITMAPS) {
      const oldestRef = alive.shift()!;
      const oldTb = oldestRef.deref();
      if (oldTb) {
        const entry = this.textBoxBitmapCache.get(oldTb);
        if (entry?.canvas) {
          this.canvasFinalizer?.unregister(oldTb);
          if (entry.ref) this.offscreenCanvasRefs.delete(entry.ref);
          entry.canvas.width = 0;
          entry.canvas.height = 0;
          entry.canvas = null;
          entry.octx = null;
          entry.ref = null;
        }
        this.textBoxBitmapCache.delete(oldTb);
      }
    }
    this.textBoxBitmapLru = alive;
  }

  private renderTextBox(ctx: CanvasRenderingContext2D, tb: PTextBox): void {
    const w = Math.max(1, tb.width);
    const h = Math.max(1, tb.height);
    const innerW = Math.max(10, w - TEXTBOX_PAD_X * 2);
    const justify = tb.justify;
    const fgCss = tb.font.fgColor.toCss();
    const bg = tb.font.bgColor;
    const bgAlpha = bg.a;
    const bgCss = bgAlpha > 0 ? bg.toCss() : '';
    const dpr = this.currentDpr;
    const fontGen = this.getFontGen();
    const layout = this.getTextBoxLayout(ctx, tb, innerW);

    const canBitmapCache =
      ctx === this.ctx &&
      !tb.editable &&
      tb.rotation === 0 &&
      tb.zoomX === 1 &&
      tb.zoomY === 1 &&
      typeof document !== 'undefined' &&
      w * h * dpr * dpr <= MAX_TEXTBOX_BITMAP_PIXELS;

    if (canBitmapCache) {
      let bm = this.textBoxBitmapCache.get(tb);
      const matches =
        bm !== undefined &&
        bm.layout === layout &&
        bm.w === w &&
        bm.h === h &&
        bm.justify === justify &&
        bm.fgCss === fgCss &&
        bm.bgCss === bgCss &&
        bm.bgAlpha === bgAlpha &&
        bm.dpr === dpr &&
        bm.fontGen === fontGen;

      if (matches && bm!.canvas) {
        ctx.drawImage(bm!.canvas, 0, 0, bm!.physW, bm!.physH, tb.x, tb.y, bm!.drawW, bm!.drawH);
        return;
      }

      if (matches && bm!.drawCount >= 1) {
        // Promote to DPR-scaled offscreen bitmap on repeated unchanged draw!
        const physW = Math.max(1, Math.ceil(w * dpr));
        const physH = Math.max(1, Math.ceil(h * dpr));
        let off = bm!.canvas;
        let octx = bm!.octx;
        let ref = bm!.ref;
        if (!off) {
          off = document.createElement('canvas');
          off.width = physW;
          off.height = physH;
          octx = off.getContext('2d');
          ref = this.trackOffscreenCanvas(tb, off);
          if (typeof WeakRef !== 'undefined') {
            this.textBoxBitmapLru.push(new WeakRef(tb));
            this.evictOldestTextBoxBitmapsIfNeeded();
          }
        } else if (off.width !== physW || off.height !== physH) {
          off.width = physW;
          off.height = physH;
        }

        if (octx) {
          octx.save();
          octx.setTransform(dpr, 0, 0, dpr, 0, 0);
          octx.clearRect(0, 0, w, h);
          this.drawTextBoxContent(octx, tb, layout, w, h, justify, fgCss, bgCss, bgAlpha);
          octx.restore();

          bm!.canvas = off;
          bm!.octx = octx;
          bm!.ref = ref;
          bm!.physW = physW;
          bm!.physH = physH;
          bm!.drawW = physW / dpr;
          bm!.drawH = physH / dpr;
          bm!.drawCount++;

          ctx.drawImage(off, 0, 0, physW, physH, tb.x, tb.y, bm!.drawW, bm!.drawH);
          return;
        }
      } else {
        // First draw with this layout/style: render directly without allocating an offscreen canvas!
        if (bm?.canvas) {
          // Layout or style changed on an already-cached textbox -> re-render directly into existing offscreen canvas!
          const physW = Math.max(1, Math.ceil(w * dpr));
          const physH = Math.max(1, Math.ceil(h * dpr));
          if (bm.canvas.width !== physW || bm.canvas.height !== physH) {
            bm.canvas.width = physW;
            bm.canvas.height = physH;
          }
          if (bm.octx) {
            bm.octx.save();
            bm.octx.setTransform(dpr, 0, 0, dpr, 0, 0);
            bm.octx.clearRect(0, 0, w, h);
            this.drawTextBoxContent(bm.octx, tb, layout, w, h, justify, fgCss, bgCss, bgAlpha);
            bm.octx.restore();
            bm.layout = layout;
            bm.w = w;
            bm.h = h;
            bm.justify = justify;
            bm.fgCss = fgCss;
            bm.bgCss = bgCss;
            bm.bgAlpha = bgAlpha;
            bm.dpr = dpr;
            bm.fontGen = fontGen;
            bm.physW = physW;
            bm.physH = physH;
            bm.drawW = physW / dpr;
            bm.drawH = physH / dpr;
            bm.drawCount = 2;
            ctx.drawImage(bm.canvas, 0, 0, physW, physH, tb.x, tb.y, bm.drawW, bm.drawH);
            return;
          }
        }
        this.textBoxBitmapCache.set(tb, {
          layout,
          w,
          h,
          justify,
          fgCss,
          bgCss,
          bgAlpha,
          dpr,
          fontGen,
          drawCount: 1,
          canvas: null,
          octx: null,
          ref: null,
          physW: 0,
          physH: 0,
          drawW: w,
          drawH: h,
        });
      }
    }

    ctx.save();
    // PTextBox is TOP-LEFT anchored!
    ctx.translate(tb.x, tb.y);
    if (tb.rotation !== 0) ctx.rotate((-tb.rotation * Math.PI) / 180);
    if (tb.zoomX !== 1 || tb.zoomY !== 1) ctx.scale(tb.zoomX, tb.zoomY);
    this.drawTextBoxContent(ctx, tb, layout, w, h, justify, fgCss, bgCss, bgAlpha);
    ctx.restore();
  }

  private renderCanvas(ctx: CanvasRenderingContext2D, pCanvas: PCanvas): void {
    const w = Math.max(1, Math.round(pCanvas.width));
    const h = Math.max(1, Math.round(pCanvas.height));
    const { off } = this.ensureCanvasBacking(pCanvas);

    if (pCanvas.rotation === 0 && pCanvas.zoomX === 1 && pCanvas.zoomY === 1 && (pCanvas.baked || pCanvas.children.length === 0)) {
      ctx.drawImage(off, pCanvas.x - w / 2, pCanvas.y - h / 2);
      return;
    }

    ctx.save();
    this.applyTransform(ctx, pCanvas);
    // PCanvas is CENTER anchored
    ctx.drawImage(off, -w / 2, -h / 2);

    // Draw unbaked live children in canvas-local coordinates (origin = top-left of canvas)
    if (!pCanvas.baked && pCanvas.children.length > 0) {
      ctx.translate(-w / 2, -h / 2);
      for (const child of pCanvas.children) {
        this.renderWidget(ctx, child);
      }
    }
    ctx.restore();
  }

  private renderImage(ctx: CanvasRenderingContext2D, imgBox: PImageBox): void {
    const img = imgBox.imageData as CanvasImageSource | null;
    if (!img) return;
    const w = imgBox.width;
    const h = imgBox.height;
    if (imgBox.rotation === 0 && imgBox.zoomX === 1 && imgBox.zoomY === 1) {
      ctx.drawImage(img, imgBox.x - w / 2, imgBox.y - h / 2, w, h);
      return;
    }
    ctx.save();
    this.applyTransform(ctx, imgBox);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    ctx.restore();
  }

  private renderMovie(ctx: CanvasRenderingContext2D, movie: PMovie): void {
    ctx.save();
    this.applyTransform(ctx, movie);
    const w = Math.max(1, movie.width || 320);
    const h = Math.max(1, movie.height || 240);
    if (movie.videoEl && movie.videoEl.readyState >= 2) {
      ctx.drawImage(movie.videoEl, -w / 2, -h / 2, w, h);
    } else {
      ctx.fillStyle = '#141418';
      ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.strokeRect(-w / 2 + 0.5, -h / 2 + 0.5, w - 1, h - 1);
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.font = '13px "Geist Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const label = movie.path.split('/').pop() || movie.path || 'movie';
      ctx.fillText(label, 0, 0);
    }
    ctx.restore();
  }

  private getBezierCache(
    shape: PShape,
    xItems: PeblValue[],
    yItems: PeblValue[],
    steps: number,
  ): BezierCacheEntry {
    const n = xItems.length;
    const cached = this.bezierCache.get(shape);
    if (cached && cached.steps === steps && cached.coords.length === n * 2) {
      let same = true;
      for (let i = 0; i < n; i++) {
        const xv = toNumber(xItems[i]);
        const yv = i < yItems.length ? toNumber(yItems[i]) : 0;
        if (cached.coords[i * 2] !== xv || cached.coords[i * 2 + 1] !== yv) {
          same = false;
          break;
        }
      }
      if (same) return cached;
    }

    const coords = new Float64Array(n * 2);
    const bx = new Float64Array(n);
    const by = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      coords[i * 2] = toNumber(xItems[i]);
      coords[i * 2 + 1] = i < yItems.length ? toNumber(yItems[i]) : 0;
    }

    const hasPath2D = typeof Path2D !== 'undefined';
    const path = hasPath2D ? new Path2D() : null;
    const polyline = hasPath2D ? null : new Float64Array((steps + 1) * 2);

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      for (let i = 0; i < n; i++) {
        bx[i] = coords[i * 2];
        by[i] = coords[i * 2 + 1];
      }
      for (let k = 1; k < n; k++) {
        const limit = n - k;
        for (let i = 0; i < limit; i++) {
          bx[i] = omt * bx[i] + t * bx[i + 1];
          by[i] = omt * by[i] + t * by[i + 1];
        }
      }
      if (path) {
        if (s === 0) path.moveTo(bx[0], by[0]);
        else path.lineTo(bx[0], by[0]);
      } else if (polyline) {
        polyline[s * 2] = bx[0];
        polyline[s * 2 + 1] = by[0];
      }
    }

    const entry: BezierCacheEntry = { steps, coords, path, polyline };
    this.bezierCache.set(shape, entry);
    return entry;
  }

  private setFillStyle(ctx: CanvasRenderingContext2D, css: string): void {
    if (ctx === this.ctx) {
      if (this.trackedFill !== css) {
        ctx.fillStyle = css;
        this.trackedFill = css;
      }
    } else {
      ctx.fillStyle = css;
    }
  }

  private renderShape(ctx: CanvasRenderingContext2D, shape: PShape): void {
    const filled = shape.filled;
    const simpleTransform = shape.rotation === 0 && shape.zoomX === 1 && shape.zoomY === 1;

    switch (shape.shapeKind) {
      case '<LINE>': {
        ctx.strokeStyle = shape.color.toCss();
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(shape.x, shape.y);
        ctx.lineTo(shape.x + shape.width, shape.y + shape.height);
        ctx.stroke();
        return;
      }
      case '<THICKLINE>': {
        ctx.save();
        ctx.strokeStyle = shape.color.toCss();
        ctx.lineWidth = Math.max(1, shape.thickness);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(shape.x1, shape.y1);
        ctx.lineTo(shape.x2, shape.y2);
        ctx.stroke();
        ctx.restore();
        return;
      }
      case '<RECTANGLE>': {
        const w = shape.width;
        const h = shape.height;
        if (simpleTransform) {
          const rx = shape.x - w / 2;
          const ry = shape.y - h / 2;
          if (filled) {
            this.setFillStyle(ctx, shape.color.toCss());
            ctx.fillRect(rx, ry, w, h);
            if (shape.hasExplicitOutline) {
              ctx.strokeStyle = shape.outlineColor.toCss();
              ctx.lineWidth = 1.5;
              ctx.strokeRect(rx, ry, w, h);
            }
          } else {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.strokeRect(rx, ry, w, h);
          }
          return;
        }
        ctx.save();
        this.applyTransform(ctx, shape);
        if (filled) {
          ctx.fillStyle = shape.color.toCss();
          ctx.fillRect(-w / 2, -h / 2, w, h);
          if (shape.hasExplicitOutline) {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.strokeRect(-w / 2, -h / 2, w, h);
          }
        } else {
          ctx.strokeStyle = shape.outlineColor.toCss();
          ctx.lineWidth = 1.5;
          ctx.strokeRect(-w / 2, -h / 2, w, h);
        }
        ctx.restore();
        return;
      }
      case '<SQUARE>': {
        const s = shape.squareSize || shape.width;
        if (simpleTransform) {
          const rx = shape.x - s / 2;
          const ry = shape.y - s / 2;
          if (filled) {
            this.setFillStyle(ctx, shape.color.toCss());
            ctx.fillRect(rx, ry, s, s);
            if (shape.hasExplicitOutline) {
              ctx.strokeStyle = shape.outlineColor.toCss();
              ctx.lineWidth = 1.5;
              ctx.strokeRect(rx, ry, s, s);
            }
          } else {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.strokeRect(rx, ry, s, s);
          }
          return;
        }
        ctx.save();
        this.applyTransform(ctx, shape);
        if (filled) {
          ctx.fillStyle = shape.color.toCss();
          ctx.fillRect(-s / 2, -s / 2, s, s);
          if (shape.hasExplicitOutline) {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.strokeRect(-s / 2, -s / 2, s, s);
          }
        } else {
          ctx.strokeStyle = shape.outlineColor.toCss();
          ctx.lineWidth = 1.5;
          ctx.strokeRect(-s / 2, -s / 2, s, s);
        }
        ctx.restore();
        return;
      }
      case '<CIRCLE>': {
        const r = Math.max(0.5, shape.radius);
        if (simpleTransform) {
          ctx.beginPath();
          ctx.arc(shape.x, shape.y, r, 0, Math.PI * 2);
          if (filled) {
            this.setFillStyle(ctx, shape.color.toCss());
            ctx.fill();
            if (shape.hasExplicitOutline) {
              ctx.strokeStyle = shape.outlineColor.toCss();
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }
          } else {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
          return;
        }
        ctx.save();
        this.applyTransform(ctx, shape);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        if (filled) {
          ctx.fillStyle = shape.color.toCss();
          ctx.fill();
          if (shape.hasExplicitOutline) {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        } else {
          ctx.strokeStyle = shape.outlineColor.toCss();
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.restore();
        return;
      }
      case '<ELLIPSE>': {
        const rx = Math.max(0.5, shape.radiusX);
        const ry = Math.max(0.5, shape.radiusY);
        if (simpleTransform) {
          ctx.beginPath();
          ctx.ellipse(shape.x, shape.y, rx, ry, 0, 0, Math.PI * 2);
          if (filled) {
            this.setFillStyle(ctx, shape.color.toCss());
            ctx.fill();
            if (shape.hasExplicitOutline) {
              ctx.strokeStyle = shape.outlineColor.toCss();
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }
          } else {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
          return;
        }
        ctx.save();
        this.applyTransform(ctx, shape);
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        if (filled) {
          ctx.fillStyle = shape.color.toCss();
          ctx.fill();
          if (shape.hasExplicitOutline) {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        } else {
          ctx.strokeStyle = shape.outlineColor.toCss();
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.restore();
        return;
      }
      case '<POLYGON>': {
        const xp = shape.props.get('XPOINTS');
        const yp = shape.props.get('YPOINTS');
        if (xp?.kind === 'list' && yp?.kind === 'list' && xp.items.length >= 2) {
          ctx.save();
          this.applyTransform(ctx, shape);
          ctx.beginPath();
          const n = Math.min(xp.items.length, yp.items.length);
          ctx.moveTo(toNumber(xp.items[0]), toNumber(yp.items[0]));
          for (let i = 1; i < n; i++) {
            ctx.lineTo(toNumber(xp.items[i]), toNumber(yp.items[i]));
          }
          ctx.closePath();
          if (filled) {
            ctx.fillStyle = shape.color.toCss();
            ctx.fill();
            if (shape.hasExplicitOutline) {
              ctx.strokeStyle = shape.outlineColor.toCss();
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }
          } else {
            ctx.strokeStyle = shape.outlineColor.toCss();
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
          ctx.restore();
        }
        return;
      }
      case '<BEZIER>': {
        const xp = shape.props.get('XPOINTS');
        const yp = shape.props.get('YPOINTS');
        if (xp?.kind === 'list' && yp?.kind === 'list' && xp.items.length >= 3) {
          ctx.save();
          this.applyTransform(ctx, shape);
          const steps = Math.max(10, shape.steps || 24);
          const cached = this.getBezierCache(shape, xp.items, yp.items, steps);
          ctx.strokeStyle = shape.color.toCss();
          ctx.lineWidth = 1.5;
          if (cached.path) {
            ctx.stroke(cached.path);
          } else if (cached.polyline) {
            const poly = cached.polyline;
            ctx.beginPath();
            ctx.moveTo(poly[0], poly[1]);
            for (let i = 2; i < poly.length; i += 2) {
              ctx.lineTo(poly[i], poly[i + 1]);
            }
            ctx.stroke();
          }
          ctx.restore();
        }
        return;
      }
    }
  }

  private renderWindowImmediate(target: PWindow): void {
    this.logicalWidth = Math.max(1, Math.round(target.width));
    this.logicalHeight = Math.max(1, Math.round(target.height));
    this.syncBackingStore();

    const ctx = this.ctx;
    ctx.save();
    const bgCss = target.bgColor.toCss();
    ctx.fillStyle = bgCss;
    ctx.fillRect(0, 0, this.logicalWidth, this.logicalHeight);
    this.resetCtxTrack();
    this.trackedFill = bgCss;
    const children = target.children;
    for (let i = 0; i < children.length; i++) {
      this.renderWidget(ctx, children[i]);
    }
    ctx.restore();
    this.resetCtxTrack();
  }

  async draw(win?: PWindow): Promise<number> {
    const target = win ?? this.currentWindow;
    if (!target || this.disposed) return performance.now();
    this.renderWindowImmediate(target);

    const ts = performance.now();
    this.lastDrawTs = ts;
    this.lastActivityTs = ts;
    this.drawCalls++;
    target.lastDrawTime = ts;
    this.ensureDisplayMonitorRunning();

    // Wait for next animation frame when tab is visible to align with vsync onset
    if (typeof requestAnimationFrame === 'function' && !document.hidden && !this.disposed) {
      await new Promise<void>((resolve) => {
        const rafId = requestAnimationFrame(() => {
          this.pendingDrawResolvers.delete(rafId);
          resolve();
        });
        this.pendingDrawResolvers.set(rafId, resolve);
      });
    }

    const onset = performance.now();
    target.lastDrawTime = onset;
    this.emitTelemetry(onset);
    return onset;
  }

  exportPng(_widget: PWidget, range?: [number, number, number, number]): string | null {
    try {
      if (range && range[2] > 0 && range[3] > 0) {
        const dpr = Math.min((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 2);
        const [rx, ry, rw, rh] = range;
        const off = document.createElement('canvas');
        off.width = Math.max(1, Math.round(rw));
        off.height = Math.max(1, Math.round(rh));
        const octx = off.getContext('2d');
        if (octx) {
          octx.drawImage(this.canvas, rx * dpr, ry * dpr, rw * dpr, rh * dpr, 0, 0, rw, rh);
          return off.toDataURL('image/png');
        }
      }
      return this.canvas.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  getTelemetry(): FrameTelemetry {
    const mean =
      this.frameIntervalCount > 0
        ? Math.max(0.01, this.frameIntervalSum / this.frameIntervalCount)
        : 16.67;
    const last = this.lastFrameInterval;
    const fps = mean > 0 ? Math.min(240, Math.round(1000 / mean)) : 60;
    return {
      fps,
      meanFrameMs: Math.round(mean * 100) / 100,
      lastFrameMs: Math.round(last * 100) / 100,
      droppedFrames: this.droppedFrames,
      drawCalls: this.drawCalls,
      lastDrawTimestamp: this.lastDrawTs,
    };
  }

  dispose(): void {
    const wasDisposed = this.disposed;
    this.disposed = true;
    this.unsubscribeFontLoaded?.();
    this.unsubscribeFontLoaded = null;
    if (this.monitorRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.monitorRafId);
      this.monitorRafId = null;
    }
    if (this.pendingDrawResolvers.size > 0) {
      const pending = Array.from(this.pendingDrawResolvers.entries());
      this.pendingDrawResolvers.clear();
      for (const [rafId, resolve] of pending) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        resolve();
      }
    }
    if (!wasDisposed && this.onTelemetry) {
      try {
        this.onTelemetry(this.getTelemetry());
      } catch {
        // ignore telemetry callback errors on teardown
      }
    }
    this.currentWindow = null;
    this.onTelemetry = undefined;

    for (const fn of this.rectCleanupFns) fn();
    this.rectCleanupFns = [];
    this.cachedRect = null;

    for (const ref of this.offscreenCanvasRefs) {
      const off = ref.deref();
      if (off) {
        off.width = 0;
        off.height = 0;
      }
    }
    this.offscreenCanvasRefs.clear();
    this.textBoxBitmapLru = [];
    this.canvasCache = new WeakMap();
    this.textBoxLayoutCache = new WeakMap();
    this.textBoxBitmapCache = new WeakMap();
    this.labelLayoutCache = new WeakMap();
    this.bezierCache = new WeakMap();
  }
}

export function createSolidColorCanvas(color: PColor, w: number, h: number): PCanvas {
  return new PCanvas(w, h, color);
}
