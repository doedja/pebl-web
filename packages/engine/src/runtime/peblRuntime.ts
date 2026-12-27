import { HeadlessAudioBackend, WebAudioBackend, type IAudioBackend } from '../audio/audioBackend.js';
import { EventController, type PeblInputEvent } from '../events/eventController.js';
import type { ProgramNode } from '../lang/ast.js';
import { parsePebl } from '../lang/parser.js';

const MAX_PARSED_AST_CACHE_ENTRIES = 64;

interface CachedAstEntry {
  source: string;
  ast: ProgramNode;
}

const parsedAstCache = new Map<string, CachedAstEntry>();

export function parsePeblCached(source: string, filename: string, cacheKey = filename): ProgramNode {
  const cached = parsedAstCache.get(cacheKey);
  if (cached && cached.source === source) {
    // Refresh LRU recency so hot autoload libraries never get evicted.
    parsedAstCache.delete(cacheKey);
    parsedAstCache.set(cacheKey, cached);
    return cached.ast;
  }
  const ast = parsePebl(source, filename);
  if (cached) {
    parsedAstCache.delete(cacheKey);
  } else if (parsedAstCache.size >= MAX_PARSED_AST_CACHE_ENTRIES) {
    const oldestKey = parsedAstCache.keys().next().value;
    if (oldestKey !== undefined) {
      parsedAstCache.delete(oldestKey);
    }
  }
  parsedAstCache.set(cacheKey, { source, ast });
  return ast;
}

export function clearParsedAstCache(): void {
  parsedAstCache.clear();
}

export function getParsedAstCacheSize(): number {
  return parsedAstCache.size;
}
import { Canvas2DRenderer } from '../renderer/canvas2dRenderer.js';
import { HeadlessRenderer, type FrameTelemetry, type IRenderer } from '../renderer/renderer.js';
import { MemoryFS, type WrittenFile } from '../vfs/virtualFs.js';
import { PeblEvaluator, type DebuggerSnapshot } from './evaluator.js';
import { pInt, pList, pStr } from './value.js';

export interface PeblRunConfig {
  entryScript: string;
  entrySource: string;
  libraries?: Array<{ name: string; source: string }>;
  taskFiles?: Array<{ path: string; content?: string; binary?: Uint8Array; assetUrl?: string }>;
  subjectNum?: string;
  language?: string;
  paramFile?: string;
  paramOverrides?: Record<string, string | number | boolean>;
  videoWidth?: number;
  videoHeight?: number;
  seed?: number;
  allowNetwork?: boolean;
  canvas?: HTMLCanvasElement | null;
  headless?: boolean;
  autoReplyForTests?: boolean;
  scriptedEvents?: PeblInputEvent[];
  onPrint?: (text: string, newline: boolean) => void;
  onError?: (err: Error) => void;
  onLslMarker?: (marker: string, timestampMs: number) => void;
  onTelemetry?: (t: FrameTelemetry) => void;
  onVariableSnapshot?: (s: DebuggerSnapshot) => void;
}

export interface PeblRunResult {
  exitCode: number;
  exitMessage: string;
  durationMs: number;
  writtenFiles: WrittenFile[];
  telemetry: FrameTelemetry;
  output: string;
  error?: string;
}

export interface IPeblRuntime {
  readonly id: 'ts' | 'wasm';
  run(config: PeblRunConfig): Promise<PeblRunResult>;
  stop(): void;
  getTelemetry(): FrameTelemetry;
  getWrittenFiles(): WrittenFile[];
}

export class TsPeblRuntime implements IPeblRuntime {
  readonly id = 'ts' as const;
  private abortController: AbortController | null = null;
  private activeRenderer: IRenderer | null = null;
  private activeVfs: MemoryFS | null = null;
  private activeEvents: EventController | null = null;
  private activeAudio: IAudioBackend | null = null;
  private lastTelemetry: FrameTelemetry | null = null;
  private lastWrittenFiles: WrittenFile[] = [];

  stop(): void {
    this.abortController?.abort();
    this.activeEvents?.dispose();
    this.activeAudio?.dispose();
    this.activeRenderer?.dispose();
  }

  getTelemetry(): FrameTelemetry {
    return (
      this.activeRenderer?.getTelemetry() ??
      this.lastTelemetry ?? {
        fps: 60,
        meanFrameMs: 16.67,
        lastFrameMs: 16.67,
        droppedFrames: 0,
        drawCalls: 0,
        lastDrawTimestamp: 0,
      }
    );
  }

  getWrittenFiles(): WrittenFile[] {
    return this.activeVfs?.getWrittenFiles() ?? this.lastWrittenFiles;
  }

  async run(config: PeblRunConfig): Promise<PeblRunResult> {
    this.stop();
    this.lastTelemetry = null;
    this.lastWrittenFiles = [];
    const abortController = new AbortController();
    this.abortController = abortController;

    const vfs = new MemoryFS();
    this.activeVfs = vfs;

    // Preload task files & asset URLs
    if (config.taskFiles) {
      for (const f of config.taskFiles) {
        if (f.binary) vfs.preloadBinary(f.path, f.binary, f.assetUrl);
        else if (f.content !== undefined) vfs.preloadText(f.path, f.content);
        else if (f.assetUrl) vfs.registerAssetUrl(f.path, f.assetUrl);
      }
    }

    // Write parameter override JSON and pass exact VirtualFS path to gParamFile so CreateParameters() finds it!
    let paramFile = config.paramFile ?? 'default';
    if (config.paramOverrides && Object.keys(config.paramOverrides).length > 0) {
      if (!paramFile || paramFile === 'default') paramFile = 'params/web-override.par.json';
      else if (!paramFile.startsWith('params/')) paramFile = `params/${paramFile}`;
      vfs.preloadText(paramFile, JSON.stringify(config.paramOverrides, null, 2));
    }

    const useHeadless = config.headless || !config.canvas;
    const renderer: IRenderer = useHeadless
      ? new HeadlessRenderer()
      : new Canvas2DRenderer(config.canvas!, { onTelemetry: config.onTelemetry });
    this.activeRenderer = renderer;

    const audio: IAudioBackend = useHeadless ? new HeadlessAudioBackend() : new WebAudioBackend();
    this.activeAudio = audio;

    const events = new EventController({
      abortSignal: abortController.signal,
      autoReplyForTests: config.autoReplyForTests ?? useHeadless,
      scriptedEvents: config.scriptedEvents,
      onEmergencyAbort: () => this.stop(),
    });
    this.activeEvents = events;

    if (!useHeadless && config.canvas && renderer.clientToWindow) {
      events.attachToDom(config.canvas, (cx, cy) => renderer.clientToWindow!(cx, cy));
    }

    const evaluator = new PeblEvaluator({
      vfs,
      renderer,
      audio,
      events,
      abortSignal: abortController.signal,
      seed: config.seed,
      allowNetwork: config.allowNetwork ?? false,
      onPrint: config.onPrint,
      onError: config.onError,
      onLslMarker: config.onLslMarker,
      onVariableSnapshot: config.onVariableSnapshot,
    });

    evaluator.setGlobal('gVideoWidth', pInt(config.videoWidth ?? 1280));
    evaluator.setGlobal('gVideoHeight', pInt(config.videoHeight ?? 800));
    evaluator.setGlobal('gSubNum', pStr(config.subjectNum ?? '0'));
    evaluator.setGlobal('gLanguage', pStr((config.language ?? 'en').toLowerCase()));
    evaluator.setGlobal('gParamFile', pStr(paramFile));
    evaluator.setGlobal('gScriptName', pStr(config.entryScript));

    const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let exitCode = 0;
    let exitMessage = 'completed';
    let error: string | undefined;

    try {
      // Load standard libraries first (reusing immutable cached ASTs & activating verified stdlib intrinsics)
      for (const lib of config.libraries ?? []) {
        const libAst = parsePeblCached(lib.source, lib.name, `lib:${lib.name}`);
        evaluator.loadProgram(libAst, true, true);
      }
      // Load user/task script (overrides library defaults and any stdlib intrinsics)
      const entryAst = parsePeblCached(config.entrySource, config.entryScript, `entry:${config.entryScript}`);
      evaluator.loadProgram(entryAst, true, false);

      // Pass an empty PEBL list to Start(p) matching upstream PEBL.cpp (IsList(p) == 1)
      const res = await evaluator.runStart([pList([])]);
      exitCode = res.exitCode;
      exitMessage = res.exitMessage;
    } catch (err) {
      exitCode = 1;
      exitMessage = 'error';
      error = (err as Error)?.message ?? String(err);
      config.onError?.(err instanceof Error ? err : new Error(error));
    } finally {
      vfs.flushAll();
      this.lastTelemetry = renderer.getTelemetry();
      this.lastWrittenFiles = vfs.getWrittenFiles();
      evaluator.dispose();
      events.dispose();
      audio.dispose();
      renderer.dispose();
      if (this.activeEvents === events) this.activeEvents = null;
      if (this.activeAudio === audio) this.activeAudio = null;
      if (this.activeRenderer === renderer) this.activeRenderer = null;
      if (this.activeVfs === vfs) this.activeVfs = null;
      if (this.abortController === abortController) this.abortController = null;
    }

    const ended = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      exitCode,
      exitMessage,
      durationMs: Math.round(ended - started),
      writtenFiles: this.lastWrittenFiles,
      telemetry: this.lastTelemetry ?? this.getTelemetry(),
      output: evaluator.getCapturedOutput(),
      error,
    };
  }
}
