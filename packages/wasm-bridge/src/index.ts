import type { FrameTelemetry, IPeblRuntime, PeblRunConfig, PeblRunResult, WrittenFile } from '@pebl-web/engine';

interface EmscriptenFS {
  mkdirTree(path: string): void;
  writeFile(path: string, data: string | Uint8Array): void;
  readFile(path: string, opts?: { encoding: 'utf8' }): string | Uint8Array;
  readdir(path: string): string[];
  stat(path: string): { mode: number };
  isDir(mode: number): boolean;
}

interface EmscriptenModule {
  FS: EmscriptenFS;
  callMain(args: string[]): number;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
  canvas?: HTMLCanvasElement;
}

type ModuleFactory = (opts: {
  canvas?: HTMLCanvasElement;
  noInitialRun?: boolean;
  locateFile?: (path: string) => string;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
}) => Promise<EmscriptenModule>;

export interface WasmBridgeStatus {
  available: boolean;
  scriptUrl: string;
  reason?: string;
}

export async function checkWasmAvailable(scriptUrl = '/wasm/pebl2.js'): Promise<WasmBridgeStatus> {
  if (typeof fetch === 'undefined') {
    return { available: false, scriptUrl, reason: 'Non-browser environment' };
  }
  try {
    const resp = await fetch(scriptUrl, { method: 'HEAD' });
    const ct = resp.headers.get('content-type') ?? '';
    if (resp.ok && !ct.includes('text/html')) {
      return { available: true, scriptUrl };
    }
    return {
      available: false,
      scriptUrl,
      reason: 'Optional Emscripten build not installed. Run `pnpm build:wasm` to enable dual-engine mode.',
    };
  } catch {
    return {
      available: false,
      scriptUrl,
      reason: 'Unable to probe /wasm/pebl2.js.',
    };
  }
}

export class WasmPeblRuntime implements IPeblRuntime {
  readonly id = 'wasm' as const;
  private readonly scriptUrl: string;
  private lastFiles: WrittenFile[] = [];
  private aborted = false;

  constructor(scriptUrl = '/wasm/pebl2.js') {
    this.scriptUrl = scriptUrl;
  }

  stop(): void {
    this.aborted = true;
  }

  getTelemetry(): FrameTelemetry {
    return {
      fps: 60,
      meanFrameMs: 16.67,
      lastFrameMs: 16.67,
      droppedFrames: 0,
      drawCalls: 0,
      lastDrawTimestamp: 0,
    };
  }

  getWrittenFiles(): WrittenFile[] {
    return this.lastFiles;
  }

  async run(config: PeblRunConfig): Promise<PeblRunResult> {
    this.aborted = false;
    this.lastFiles = [];
    const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const status = await checkWasmAvailable(this.scriptUrl);
    if (!status.available) {
      return {
        exitCode: 1,
        exitMessage: 'wasm_unavailable',
        durationMs: 0,
        writtenFiles: [],
        telemetry: this.getTelemetry(),
        output: '',
        error: status.reason ?? 'Optional Emscripten WASM build is not installed.',
      };
    }

    let output = '';
    try {
      const modImport = (await import(/* @vite-ignore */ this.scriptUrl)) as {
        default?: ModuleFactory;
        createPEBLModule?: ModuleFactory;
      };
      const factory = modImport.default ?? modImport.createPEBLModule;
      if (!factory) throw new Error('Emscripten module does not export createPEBLModule.');

      const module = await factory({
        canvas: config.canvas ?? undefined,
        noInitialRun: true,
        locateFile: (file) => `/wasm/${file}`,
        print: (txt) => {
          output += txt + '\n';
          config.onPrint?.(txt, true);
        },
        printErr: (txt) => {
          output += `[stderr] ${txt}\n`;
          config.onPrint?.(txt, true);
        },
      });

      const workDir = '/work';
      module.FS.mkdirTree(`${workDir}/data`);
      module.FS.mkdirTree(`${workDir}/params`);
      module.FS.writeFile(`${workDir}/${config.entryScript}`, config.entrySource);

      for (const f of config.taskFiles ?? []) {
        const dest = `${workDir}/${f.path}`;
        const parent = dest.slice(0, dest.lastIndexOf('/'));
        if (parent) module.FS.mkdirTree(parent);
        if (f.binary) module.FS.writeFile(dest, f.binary);
        else if (f.content !== undefined) module.FS.writeFile(dest, f.content);
      }

      const args = [`${workDir}/${config.entryScript}`];
      if (config.subjectNum) args.push('-s', config.subjectNum);
      if (config.language) args.push('--language', config.language);
      if (config.paramOverrides && Object.keys(config.paramOverrides).length > 0) {
        const pfile = 'web-override.par.json';
        module.FS.writeFile(`${workDir}/params/${pfile}`, JSON.stringify(config.paramOverrides, null, 2));
        args.push('--pfile', pfile);
      }

      const exitCode = this.aborted ? 130 : module.callMain(args);

      // Extract written data files recursively from /work/data
      const collect = (dir: string, relBase: string) => {
        try {
          for (const name of module.FS.readdir(dir)) {
            if (name === '.' || name === '..') continue;
            const full = `${dir}/${name}`;
            const rel = relBase ? `${relBase}/${name}` : name;
            const st = module.FS.stat(full);
            if (module.FS.isDir(st.mode)) {
              collect(full, rel);
            } else {
              const content = module.FS.readFile(full, { encoding: 'utf8' }) as string;
              this.lastFiles.push({ path: `data/${rel}`, content, updatedAt: Date.now() });
            }
          }
        } catch {
          // Ignore missing directory
        }
      };
      collect(`${workDir}/data`, '');

      return {
        exitCode,
        exitMessage: exitCode === 0 ? 'completed' : 'exited',
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
        writtenFiles: this.lastFiles,
        telemetry: this.getTelemetry(),
        output,
      };
    } catch (err) {
      return {
        exitCode: 1,
        exitMessage: 'error',
        durationMs: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started),
        writtenFiles: this.lastFiles,
        telemetry: this.getTelemetry(),
        output,
        error: (err as Error)?.message ?? String(err),
      };
    }
  }
}
