import type { IAudioBackend } from '../audio/audioBackend.js';
import type { EventController } from '../events/eventController.js';
import type { PWindow } from '../objects/peblObjects.js';
import type { IRenderer } from '../renderer/renderer.js';
import type { PeblValue } from '../runtime/value.js';
import type { VirtualFS } from '../vfs/virtualFs.js';

export type BuiltinStatus = 'implemented' | 'stubbed' | 'unsupported';

export interface RngState {
  state: number;
  next(): number; // [0, 1)
  seed(s: number): void;
}

export interface BuiltinContext {
  vfs: VirtualFS;
  renderer: IRenderer;
  audio: IAudioBackend;
  events: EventController;
  rng: RngState;
  getGlobal(name: string): PeblValue;
  setGlobal(name: string, val: PeblValue): void;
  hasGlobal(name: string): boolean;
  hasLocal(name: string): boolean;
  callFunction(name: string, args: PeblValue[]): Promise<PeblValue>;
  getMainWindow(): PWindow | null;
  setMainWindow(win: PWindow): void;
  getLanguage(): string;
  getStartTime(): number;
  print(text: string, newline: boolean): void;
  onLslMarker?(marker: string, timestampMs: number): void;
  onWindowCreated?(win: PWindow): void;
  onStopRequested?: () => void;
  onAudioWarning?: (msg: string) => void;
  onFileLaunched?: (path: string, mimeType: string) => void;
  registerDisposable?: (fn: () => void) => void;
  abortSignal?: AbortSignal;
  allowNetwork: boolean;
  cwd: string;
  lslOutletName: string | null;
  clipboard: string;
}

export type BuiltinFn = (args: PeblValue[], ctx: BuiltinContext) => PeblValue | Promise<PeblValue>;

export interface BuiltinMeta {
  name: string;
  namespace: string;
  category: string;
  minArgs: number;
  maxArgs: number;
  status: BuiltinStatus;
  signature: string;
  doc: string;
  fn: BuiltinFn;
}

export function createSeededRng(initialSeed = Date.now() & 0xffffffff): RngState {
  let state = initialSeed >>> 0;
  return {
    get state() {
      return state;
    },
    set state(v: number) {
      state = v >>> 0;
    },
    seed(s: number) {
      state = Math.trunc(s) >>> 0;
      if (state === 0) state = 0x6d2b79f5;
    },
    next() {
      // Mulberry32 fast deterministic PRNG
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}
