import { fetchWithRetry, isAbortError } from '../net/fetchWithRetry.js';
import type { PAudioOut } from '../objects/peblObjects.js';
import type { VirtualFS } from '../vfs/virtualFs.js';

export interface IAudioBackend {
  preload?(audio: PAudioOut, vfs: VirtualFS): void;
  play(
    audio: PAudioOut,
    waitForEnd: boolean,
    vfs: VirtualFS,
    onWarning?: (msg: string) => void,
    abortSignal?: AbortSignal,
  ): Promise<void>;
  stop(audio: PAudioOut): void;
  dispose(): void;
}

export class HeadlessAudioBackend implements IAudioBackend {
  preload(_audio: PAudioOut, _vfs: VirtualFS): void {}
  async play(
    _audio: PAudioOut,
    _waitForEnd: boolean,
    _vfs: VirtualFS,
    _onWarning?: (msg: string) => void,
    _abortSignal?: AbortSignal,
  ): Promise<void> {
    // Deterministic instant no-op in headless/test environments
  }
  stop(_audio: PAudioOut): void {}
  dispose(): void {}
}

const MAX_RAW_AUDIO_ENTRIES = 64;
const MAX_RAW_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_DECODED_AUDIO_ENTRIES = 64;

const rawAudioCache = new Map<string, ArrayBuffer>();
let rawAudioTotalBytes = 0;
const decodedAudioCache = new Map<string, AudioBuffer>();
const inFlightAudioFetches = new Map<string, Promise<ArrayBuffer>>();
const inFlightAudioDecodes = new Map<string, Promise<AudioBuffer>>();

function getRawAudio(url: string): ArrayBuffer | undefined {
  const buf = rawAudioCache.get(url);
  if (buf) {
    rawAudioCache.delete(url);
    rawAudioCache.set(url, buf);
  }
  return buf;
}

function setRawAudio(url: string, buf: ArrayBuffer): void {
  const prev = rawAudioCache.get(url);
  if (prev) {
    rawAudioTotalBytes -= prev.byteLength;
    rawAudioCache.delete(url);
  }
  if (buf.byteLength > MAX_RAW_AUDIO_BYTES) return;
  while (
    rawAudioCache.size >= MAX_RAW_AUDIO_ENTRIES ||
    (rawAudioCache.size > 0 && rawAudioTotalBytes + buf.byteLength > MAX_RAW_AUDIO_BYTES)
  ) {
    const oldestKey = rawAudioCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestBuf = rawAudioCache.get(oldestKey);
    if (oldestBuf) rawAudioTotalBytes -= oldestBuf.byteLength;
    rawAudioCache.delete(oldestKey);
  }
  rawAudioCache.set(url, buf);
  rawAudioTotalBytes += buf.byteLength;
}

function getDecodedAudio(url: string): AudioBuffer | undefined {
  const buf = decodedAudioCache.get(url);
  if (buf) {
    decodedAudioCache.delete(url);
    decodedAudioCache.set(url, buf);
  }
  return buf;
}

function setDecodedAudio(url: string, buf: AudioBuffer): void {
  decodedAudioCache.delete(url);
  while (decodedAudioCache.size >= MAX_DECODED_AUDIO_ENTRIES) {
    const oldestKey = decodedAudioCache.keys().next().value;
    if (oldestKey === undefined) break;
    decodedAudioCache.delete(oldestKey);
  }
  decodedAudioCache.set(url, buf);
}

function fetchAudioBytes(
  url: string,
  signal?: AbortSignal,
  priority: 'high' | 'low' | 'auto' = 'auto',
): Promise<ArrayBuffer> {
  const cached = getRawAudio(url);
  if (cached) return Promise.resolve(cached);

  const existing = inFlightAudioFetches.get(url);
  if (existing) return existing;

  const p = (async () => {
    const resp = await fetchWithRetry(url, { retries: 2, baseDelayMs: 80, signal, priority });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const arr = await resp.arrayBuffer();
    setRawAudio(url, arr);
    return arr;
  })();

  inFlightAudioFetches.set(url, p);
  p.then(
    () => {
      if (inFlightAudioFetches.get(url) === p) inFlightAudioFetches.delete(url);
    },
    () => {
      if (inFlightAudioFetches.get(url) === p) inFlightAudioFetches.delete(url);
    },
  );
  return p;
}

function decodeAudioOnce(ctx: AudioContext, url: string, raw: ArrayBuffer): Promise<AudioBuffer> {
  const cached = getDecodedAudio(url);
  if (cached) return Promise.resolve(cached);
  const existing = inFlightAudioDecodes.get(url);
  if (existing) return existing;

  const p = ctx.decodeAudioData(raw.slice(0)).then((decoded) => {
    setDecodedAudio(url, decoded);
    return decoded;
  });
  inFlightAudioDecodes.set(url, p);
  p.then(
    () => {
      if (inFlightAudioDecodes.get(url) === p) inFlightAudioDecodes.delete(url);
    },
    () => {
      if (inFlightAudioDecodes.get(url) === p) inFlightAudioDecodes.delete(url);
    },
  );
  return p;
}

export function clearAudioCaches(): void {
  rawAudioCache.clear();
  rawAudioTotalBytes = 0;
  decodedAudioCache.clear();
  inFlightAudioFetches.clear();
  inFlightAudioDecodes.clear();
}

export function getAudioCacheStats(): {
  rawEntries: number;
  rawBytes: number;
  decodedEntries: number;
  inFlight: number;
} {
  return {
    rawEntries: rawAudioCache.size,
    rawBytes: rawAudioTotalBytes,
    decodedEntries: decodedAudioCache.size,
    inFlight: inFlightAudioFetches.size,
  };
}

export class WebAudioBackend implements IAudioBackend {
  private ctx: AudioContext | null = null;
  private disposed = false;
  private disposeController = new AbortController();
  private activeStops = new Set<() => void>();
  private disposeEpoch = 0;
  private preloadQueue: string[] = [];
  private preloadQueuedSet = new Set<string>();
  private activePreloads = 0;
  private readonly maxPreloadConcurrency = 3;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined' || this.disposed) return null;
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  preload(audio: PAudioOut, vfs: VirtualFS): void {
    if (this.disposed) return;
    const { spec } = audio;
    if (spec.type !== 'file' || !spec.path) return;
    const url = vfs.getBaseUrlForAsset?.(spec.path) ?? null;
    if (!url) return;
    if (
      decodedAudioCache.has(url) ||
      rawAudioCache.has(url) ||
      inFlightAudioFetches.has(url) ||
      this.preloadQueuedSet.has(url)
    ) {
      return;
    }
    this.preloadQueuedSet.add(url);
    this.preloadQueue.push(url);
    this.pumpPreloadQueue();
  }

  private pumpPreloadQueue(): void {
    while (
      !this.disposed &&
      this.activePreloads < this.maxPreloadConcurrency &&
      this.preloadQueue.length > 0
    ) {
      const url = this.preloadQueue.shift()!;
      this.preloadQueuedSet.delete(url);
      if (decodedAudioCache.has(url) || rawAudioCache.has(url) || inFlightAudioFetches.has(url)) {
        continue;
      }
      this.activePreloads++;
      fetchAudioBytes(url, this.disposeController.signal, 'low')
        .then((raw) => {
          if (this.disposed || decodedAudioCache.has(url)) return;
          if (this.ctx && this.ctx.state === 'running') {
            return decodeAudioOnce(this.ctx, url, raw).catch(() => {});
          }
        })
        .catch(() => {
          // Preload failures stay uncached so play() retries cleanly
        })
        .finally(() => {
          this.activePreloads = Math.max(0, this.activePreloads - 1);
          this.pumpPreloadQueue();
        });
    }
  }

  async play(
    audio: PAudioOut,
    waitForEnd: boolean,
    vfs: VirtualFS,
    onWarning?: (msg: string) => void,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    if (abortSignal?.aborted) return;
    const epoch = this.disposeEpoch;
    const ctx = this.getContext();
    if (!ctx) {
      onWarning?.('Web Audio API unavailable in this environment.');
      return;
    }

    // Stop any previous active playback on the same PAudioOut to avoid orphan nodes
    if (audio.stopHandle) {
      audio.stopHandle();
      audio.stopHandle = undefined;
    }

    const { spec } = audio;
    const totalPlays = audio.repeats < 0 ? Infinity : Math.max(1, audio.repeats + 1);
    const pan = Math.max(-1, Math.min(1, audio.panRight - audio.panLeft));
    let cancelled = false;

    const isAborted = () => cancelled || Boolean(abortSignal?.aborted) || epoch !== this.disposeEpoch;

    if (spec.type === 'file' && spec.path) {
      const url = vfs.getBaseUrlForAsset?.(spec.path) ?? null;
      if (!url) {
        onWarning?.(`Missing audio asset: ${spec.path}`);
        return;
      }

      // If queued for low-priority preload, pull it immediately for active playback
      if (this.preloadQueuedSet.has(url)) {
        this.preloadQueuedSet.delete(url);
        const idx = this.preloadQueue.indexOf(url);
        if (idx !== -1) this.preloadQueue.splice(idx, 1);
      }

      let buf = getDecodedAudio(url);
      if (!buf) {
        try {
          let raw: ArrayBuffer;
          let fetchSignal: AbortSignal = this.disposeController.signal;
          let onExternalAbort: (() => void) | null = null;
          let localController: AbortController | null = null;
          if (abortSignal) {
            localController = new AbortController();
            const ctrl = localController;
            onExternalAbort = () => ctrl.abort();
            if (abortSignal.aborted || this.disposeController.signal.aborted) {
              return;
            }
            abortSignal.addEventListener('abort', onExternalAbort, { once: true });
            this.disposeController.signal.addEventListener('abort', onExternalAbort, { once: true });
            fetchSignal = ctrl.signal;
          }
          try {
            try {
              raw = await fetchAudioBytes(url, fetchSignal, 'high');
            } catch (err) {
              // If an earlier preload fetch from another disposed backend aborted, retry once if active
              if (!isAborted() && isAbortError(err)) {
                raw = await fetchAudioBytes(url, fetchSignal, 'high');
              } else {
                throw err;
              }
            }
          } finally {
            if (onExternalAbort && abortSignal) {
              abortSignal.removeEventListener('abort', onExternalAbort);
              this.disposeController.signal.removeEventListener('abort', onExternalAbort);
            }
          }
          if (isAborted()) return;
          buf = await decodeAudioOnce(ctx, url, raw);
          if (isAborted()) return;
        } catch (err) {
          if (isAborted() || isAbortError(err)) return;
          onWarning?.(`Failed to load/decode audio asset ${spec.path}: ${(err as Error).message}`);
          return;
        }
      }
      if (isAborted()) return;

      const playBufferOnce = (loopInfinite: boolean): Promise<void> =>
        new Promise<void>((resolve) => {
          if (isAborted()) {
            resolve();
            return;
          }
          const src = ctx.createBufferSource();
          src.buffer = buf!;
          src.loop = loopInfinite;
          let panner: StereoPannerNode | null = null;
          if (ctx.createStereoPanner) {
            panner = ctx.createStereoPanner();
            panner.pan.value = pan;
            src.connect(panner);
            panner.connect(ctx.destination);
          } else {
            src.connect(ctx.destination);
          }

          let settled = false;
          const cleanup = () => {
            if (settled) return;
            settled = true;
            this.activeStops.delete(stopPlayback);
            if (audio.stopHandle === stopPlayback) {
              audio.stopHandle = undefined;
            }
            src.onended = null;
            try { src.disconnect(); } catch { /* ignore */ }
            try { panner?.disconnect(); } catch { /* ignore */ }
            abortSignal?.removeEventListener('abort', stopPlayback);
            resolve();
          };
          const stopPlayback = () => {
            cancelled = true;
            try { src.stop(); } catch { /* ignore */ }
            cleanup();
          };

          this.activeStops.add(stopPlayback);
          audio.stopHandle = stopPlayback;
          abortSignal?.addEventListener('abort', stopPlayback, { once: true });
          src.onended = cleanup;
          try {
            src.start();
          } catch {
            cleanup();
          }
        });

      if (audio.repeats < 0) {
        if (waitForEnd) await playBufferOnce(true);
        else playBufferOnce(true).catch(() => {});
        return;
      }
      const runSeq = async () => {
        for (let i = 0; i < totalPlays && !isAborted(); i++) {
          await playBufferOnce(false);
        }
      };
      if (waitForEnd) await runSeq();
      else runSeq().catch(() => {});
      return;
    }

    // Procedural waveform synthesis (sine, square, sawtooth, chirp)
    const durationSec = Math.max(0.01, (spec.durationMs ?? 250) / 1000);
    const amp = Math.max(0, Math.min(1, spec.amplitude ?? 0.35));
    const freq = Math.max(20, Math.min(20000, spec.freq ?? 440));
    const endFreq = Math.max(20, Math.min(20000, spec.endFreq ?? freq));

    const playOnce = (): Promise<void> =>
      new Promise<void>((resolve) => {
        if (isAborted()) {
          resolve();
          return;
        }
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = spec.type === 'chirp' || spec.type === 'file' ? 'sine' : spec.type;
        const now = ctx.currentTime;
        osc.frequency.setValueAtTime(freq, now);
        if (spec.type === 'chirp' && endFreq !== freq) {
          osc.frequency.exponentialRampToValueAtTime(endFreq, now + durationSec);
        }
        const fade = Math.min(0.004, durationSec / 4);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(amp, now + fade);
        gain.gain.setValueAtTime(amp, now + Math.max(fade, durationSec - fade));
        gain.gain.linearRampToValueAtTime(0.0001, now + durationSec);

        osc.connect(gain);
        let panner: StereoPannerNode | null = null;
        if (ctx.createStereoPanner) {
          panner = ctx.createStereoPanner();
          panner.pan.value = pan;
          gain.connect(panner);
          panner.connect(ctx.destination);
        } else {
          gain.connect(ctx.destination);
        }

        let settled = false;
        const cleanup = () => {
          if (settled) return;
          settled = true;
          this.activeStops.delete(stopPlayback);
          if (audio.stopHandle === stopPlayback) {
            audio.stopHandle = undefined;
          }
          osc.onended = null;
          try { osc.disconnect(); } catch { /* ignore */ }
          try { gain.disconnect(); } catch { /* ignore */ }
          try { panner?.disconnect(); } catch { /* ignore */ }
          abortSignal?.removeEventListener('abort', stopPlayback);
          resolve();
        };
        const stopPlayback = () => {
          cancelled = true;
          try { osc.stop(); } catch { /* ignore */ }
          cleanup();
        };

        this.activeStops.add(stopPlayback);
        audio.stopHandle = stopPlayback;
        abortSignal?.addEventListener('abort', stopPlayback, { once: true });
        osc.onended = cleanup;
        try {
          osc.start(now);
          osc.stop(now + durationSec + 0.01);
        } catch {
          cleanup();
        }
      });

    const runSeq = async () => {
      for (let i = 0; i < totalPlays && !isAborted(); i++) {
        await playOnce();
      }
    };
    if (waitForEnd) await runSeq();
    else runSeq().catch(() => {});
  }

  stop(audio: PAudioOut): void {
    const fn = audio.stopHandle;
    audio.stopHandle = undefined;
    fn?.();
  }

  dispose(): void {
    this.disposed = true;
    this.disposeEpoch++;
    this.disposeController.abort();
    this.preloadQueue.length = 0;
    this.preloadQueuedSet.clear();
    const stops = Array.from(this.activeStops);
    this.activeStops.clear();
    for (const stopFn of stops) {
      try {
        stopFn();
      } catch {
        // ignore
      }
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    // Cross-run bounded caches (rawAudioCache & decodedAudioCache) intentionally persist across runs.
  }
}
