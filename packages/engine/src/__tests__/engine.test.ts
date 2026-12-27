import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

interface MatcherApi {
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toContain(expected: unknown): void;
  toHaveLength(expected: number): void;
  toMatchObject(expected: Record<string, unknown>): void;
  toBeDefined(): void;
  toBeUndefined(): void;
  toBeNull(): void;
  toBeGreaterThan(expected: number): void;
  toBeGreaterThanOrEqual(expected: number): void;
  toBeLessThanOrEqual(expected: number): void;
  toBeCloseTo(expected: number, precision?: number): void;
}

function makeMatchers(actual: unknown, negated: boolean, msg?: string): MatcherApi {
  const check = (pass: boolean, defaultMsg: string) => {
    const ok = negated ? !pass : pass;
    if (!ok) {
      assert.fail(msg ?? `${negated ? 'NOT ' : ''}${defaultMsg}`);
    }
  };
  return {
    toBe(expected) {
      check(Object.is(actual, expected), `Expected ${String(actual)} to be ${String(expected)}`);
    },
    toEqual(expected) {
      let eq = true;
      try {
        assert.deepStrictEqual(actual, expected);
      } catch {
        eq = false;
      }
      check(eq, `Expected ${JSON.stringify(actual)} to deeply equal ${JSON.stringify(expected)}`);
    },
    toContain(expected) {
      const ok =
        typeof actual === 'string'
          ? actual.includes(String(expected))
          : Array.isArray(actual)
            ? actual.includes(expected)
            : false;
      check(ok, `Expected ${JSON.stringify(actual)} to contain ${JSON.stringify(expected)}`);
    },
    toHaveLength(expected) {
      const len = (actual as { length?: number } | null | undefined)?.length;
      check(len === expected, `Expected length ${expected}, got ${len}`);
    },
    toMatchObject(expected) {
      const obj = (actual ?? {}) as Record<string, unknown>;
      let ok = true;
      for (const [k, v] of Object.entries(expected)) {
        try {
          assert.deepStrictEqual(obj[k], v);
        } catch {
          ok = false;
          break;
        }
      }
      check(ok, `Expected ${JSON.stringify(actual)} to match ${JSON.stringify(expected)}`);
    },
    toBeDefined() {
      check(actual !== undefined, `Expected value to be defined`);
    },
    toBeUndefined() {
      check(actual === undefined, `Expected ${String(actual)} to be undefined`);
    },
    toBeNull() {
      check(actual === null, `Expected ${String(actual)} to be null`);
    },
    toBeGreaterThan(expected) {
      check(typeof actual === 'number' && actual > expected, `Expected ${String(actual)} > ${expected}`);
    },
    toBeGreaterThanOrEqual(expected) {
      check(typeof actual === 'number' && actual >= expected, `Expected ${String(actual)} >= ${expected}`);
    },
    toBeLessThanOrEqual(expected) {
      check(typeof actual === 'number' && actual <= expected, `Expected ${String(actual)} <= ${expected}`);
    },
    toBeCloseTo(expected, precision = 2) {
      const tol = Math.pow(10, -precision) / 2;
      check(
        typeof actual === 'number' && Math.abs(actual - expected) < tol,
        `Expected ${String(actual)} to be close to ${expected} (precision ${precision})`,
      );
    },
  };
}

function expect(actual: unknown, msg?: string): MatcherApi & { not: MatcherApi } {
  const pos = makeMatchers(actual, false, msg);
  return Object.assign(pos, { not: makeMatchers(actual, true, msg) });
}
import {
  EventController,
  HeadlessAudioBackend,
  HeadlessRenderer,
  MemoryFS,
  PAudioIn,
  PCanvas,
  PComPort,
  PFont,
  PMovie,
  PeblEvaluator,
  TsPeblRuntime,
  keysMatch,
  parsePebl,
  tokenize,
  validatePebl,
  BUILTIN_MAP,
  BUILTIN_REGISTRY,
  parseLenientJson,
  resolveColorByName,
  pInt,
  pObj,
  pStr,
  toNumber,
  toStringVal,
} from '../index.js';

function findRepoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const p = path.dirname(dir);
    if (p === dir) break;
    dir = p;
  }
  return process.cwd();
}

function loadUpstreamLibraries(root: string): Array<{ name: string; source: string }> {
  const manifestPath = path.join(root, 'apps', 'web', 'public', 'pebl', 'pebl-lib-manifest.json');
  const libDir = path.join(root, 'apps', 'web', 'public', 'pebl', 'pebl-lib');
  if (!fs.existsSync(manifestPath)) return [];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { autoload: string[] };
  return manifest.autoload.map((name) => ({
    name,
    source: fs.readFileSync(path.join(libDir, name), 'utf8'),
  }));
}

function loadTaskFiles(taskDir: string, skipScript?: string): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  const root = findRepoRoot();

  // Preload upstream media/text/* first so task-local files override if names collide.
  const textDir = path.join(root, 'apps', 'web', 'public', 'pebl', 'media', 'text');
  if (fs.existsSync(textDir)) {
    const walkText = (dir: string, relBase: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walkText(full, rel);
        else if (entry.isFile() && /\.(json|txt|csv)$/i.test(entry.name)) {
          const content = fs.readFileSync(full, 'utf8');
          out.push({ path: `media/text/${rel}`, content });
          out.push({ path: entry.name, content });
        }
      }
    };
    walkText(textDir, '');
  }

  // Preload upstream media/settings/* (response-modes.json, default-layout.json, etc.)
  const settingsDir = path.join(root, 'apps', 'web', 'public', 'pebl', 'media', 'settings');
  if (fs.existsSync(settingsDir)) {
    const walkSettings = (dir: string, relBase: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walkSettings(full, rel);
        else if (entry.isFile() && /\.(json|txt|csv)$/i.test(entry.name)) {
          out.push({ path: `media/settings/${rel}`, content: fs.readFileSync(full, 'utf8') });
        }
      }
    };
    walkSettings(settingsDir, '');
  }

  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'data') continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile() && /\.(json|csv|txt|schema|pbl)$/i.test(entry.name)) {
        if (skipScript && rel === skipScript) continue;
        out.push({ path: rel, content: fs.readFileSync(full, 'utf8') });
      }
    }
  };
  walk(taskDir, '');
  return out;
}

describe('PEBL Lexer, Parser & Validator', () => {
  it('tokenizes PEBL comments, strings without escapes, dotted globals, and keywords', () => {
    const src = `# hello comment
define Start(p) {
  gParams.blocks <- 4
  msg <- "path\\to\\file"
  if(gParams.blocks == 4 and not 0) {
    Print(msg)
  }
}`;
    const toks = tokenize(src, 'test.pbl');
    expect(toks.some((t) => t.type === 'GLOBALVAR' && t.value === 'gParams.blocks')).toBe(true);
    expect(toks.some((t) => t.type === 'STRING' && t.value === 'path\\to\\file')).toBe(true);
    const ast = parsePebl(src, 'test.pbl');
    expect(ast.functions).toHaveLength(1);
    expect(ast.functions[0].name).toBe('Start');
  });

  it('validates non-terminal returns as errors and flags undefined functions', () => {
    const src = `define Foo(x) {
  if(x > 0) {
    return(1)
  }
  NoSuchFunc(x)
  return(0)
}`;
    const res = validatePebl(src, { knownFunctions: BUILTIN_MAP.keys() });
    expect(res.valid).toBe(false);
    expect(res.diagnostics.some((d) => d.code === 'NON_TERMINAL_RETURN' && d.severity === 'error')).toBe(true);
    expect(res.diagnostics.some((d) => d.code === 'UNDEFINED_FUNCTION')).toBe(true);
  });

  it('handles constructor identifiers, 2^-2 unary RHS power, and Start(p) list arg', async () => {
    const src = `define Start(p) {
  constructor <- 7
  gPow <- 2^-2
  gStartIsList <- IsList(p)
  gCtor <- constructor
}`;
    const vfs = new MemoryFS();
    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    ev.loadProgram(parsePebl(src, 'edge.pbl'));
    await ev.runStart([{ kind: 'list', items: [] }]);
    expect(toNumber(ev.getGlobal('gPow'))).toBeCloseTo(0.25);
    expect(toNumber(ev.getGlobal('gStartIsList'))).toBe(1);
    expect(toNumber(ev.getGlobal('gCtor'))).toBe(7);
  });

  it('enforces C2 MakeFont order, C3 integer loops, H3 shift identity, H10 lists, M3/M4/M6 parity', async () => {
    expect(keysMatch('<rshift>', '<lshift>')).toBe(false);
    expect(keysMatch('<lshift>', '<lshift>')).toBe(true);
    expect(keysMatch('<rshift>', '<shift>')).toBe(true);

    const src = `define Start(p) {
  f <- MakeFont(gPEBLBaseFont, 0, 48, MakeColor("white"), MakeColor("black"), 1)
  Print("font=" + f.size + "," + f.fgcolor.red + "," + f.bgcolor.red)

  acc <- []
  loop(i, 3) {
    PushOnEnd(acc, i)
  }
  Print("loop3=" + ListToString(acc, ","))

  zero <- []
  loop(i, 0) {
    PushOnEnd(zero, i)
  }
  Print("loop0=" + Length(zero))

  csn <- DesignFullCounterbalance(DesignFullCounterbalance(["Red"], ["Triangle"]), ["1"])
  pair <- First(csn)
  card <- ListToString([First(First(pair)), Second(First(pair)), Second(pair)])
  Print("card=" + card)

  ml <- ModList(["a", "b"], "pre_", "_post")
  Print("modlist=" + ListToString(ml, "|"))

  Print("floor=" + ListToString(Floor([3.5, 4.2]), ","))
  Print("mod=" + Mod(-1, 5))
  Print("regex=" + RegexMatch("abc", "b"))
  Print("divstr=" + ("8" / 2))

  if("FALSE") { Print("badfalse") } else { Print("false-ok") }
  if("0") { Print("zero-str-true") } else { Print("badzero") }

  SetWorkingDirectory("sub")
  s1 <- FileOpenWrite("out.txt")
  FilePrint(s1, "one")
  FileClose(s1)
  s2 <- FileOpenWrite("out.txt")
  FilePrint(s2, "two")
  FileClose(s2)
  Print("f1=" + s1.filename)
  Print("f2=" + s2.filename)
  Print("http=" + First(GetHTTPText("example.invalid", 443, "/test")))
}`;
    const vfs = new MemoryFS();
    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
      allowNetwork: false,
    });
    ev.loadProgram(parsePebl(src, 'conformance.pbl'));
    await ev.runStart([{ kind: 'list', items: [] }]);
    const lines = ev.getCapturedOutput().trim().split('\n');
    expect(lines).toContain('font=48,255,0');
    expect(lines).toContain('loop3=1,2,3');
    expect(lines).toContain('loop0=0');
    expect(lines).toContain('card=RedTriangle1');
    expect(lines).toContain('modlist=pre_a_post|pre_b_post');
    expect(lines).toContain('floor=3,4');
    expect(lines).toContain('mod=4');
    expect(lines).toContain('regex=2');
    expect(lines).toContain('divstr=0');
    expect(lines).toContain('false-ok');
    expect(lines).toContain('zero-str-true');
    expect(lines).toContain('f1=sub/out.txt');
    expect(lines).toContain('f2=sub/out1.txt');
    expect(lines).toContain('http=0');
    expect(vfs.readText('sub/out.txt')).toContain('one');
    expect(vfs.readText('sub/out1.txt')).toContain('two');
  });

  it('enforces H1 <MOUSE_BUTTON_PRESS> list payload and H2 relative timer callbacks mid-wait', async () => {
    const events = new EventController({ autoReplyForTests: false });
    const vfs = new MemoryFS();
    const ev = new PeblEvaluator({ vfs, renderer: new HeadlessRenderer(), audio: new HeadlessAudioBackend(), events });
    const code = `define OnTimer(arg) {
  gTimerFired <- 1
}
define Start(p) {
  RegisterEvent("<TIMER>", 1, GetTime() + 25, "<GEQ>", "OnTimer", [])
  WaitForListKeyPressWithTimeout(["a", "b"], 80)
  ClearEventLoop()
  RegisterEvent("<MOUSE_BUTTON_PRESS>", 1, 1, "<EQUAL>", "", [])
  gClick <- StartEventLoop()
  ClearEventLoop()
}`;
    ev.loadProgram(parsePebl(code, 'ev.pbl'));
    const runPromise = ev.runStart([{ kind: 'list', items: [] }]);
    setTimeout(() => {
      events.injectEvent({ kind: 'mouse_button', x: 320, y: 240, button: 1, pressed: true });
    }, 110);
    await runPromise;
    expect(toNumber(ev.getGlobal('gTimerFired'))).toBe(1);
    const click = ev.getGlobal('gClick');
    expect(click.kind).toBe('list');
    if (click.kind === 'list') {
      expect(toNumber(click.items[0])).toBe(320);
      expect(toNumber(click.items[1])).toBe(240);
      expect(toNumber(click.items[2])).toBe(1);
      expect(toStringVal(click.items[3])).toBe('<pressed>');
    }
  });

  it('verifies C1 SimpleRT renders 48pt white X to 1280x800 experiment window (not debug window)', async () => {
    const root = findRepoRoot();
    const taskDir = path.join(root, 'apps', 'web', 'public', 'pebl', 'battery', 'srt');
    expect(fs.existsSync(taskDir)).toBe(true);
    const libs = loadUpstreamLibraries(root);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'apps', 'web', 'public', 'pebl', 'pebl-lib-manifest.json'), 'utf8'),
    ) as { autoload: string[] };
    expect(manifest.autoload).not.toContain('Debug.pbl');

    const vfs = new MemoryFS();
    for (const f of loadTaskFiles(taskDir, 'SimpleRT.pbl')) {
      vfs.preloadText(f.path, f.content);
    }
    vfs.preloadText('params/web-override.par.json', JSON.stringify({ blocks: 1, blocklength: 3, delayMin: 10, delayMax: 20, delayStep: 10 }));

    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    ev.setGlobal('gParamFile', pStr('params/web-override.par.json'));
    ev.setGlobal('gSubNum', pStr('991'));
    for (const l of libs) ev.loadProgram(parsePebl(l.source, l.name));
    ev.loadProgram(parsePebl(fs.readFileSync(path.join(taskDir, 'SimpleRT.pbl'), 'utf8'), 'SimpleRT.pbl'));
    await ev.runStart([{ kind: 'list', items: [] }]);
    const win = ev.getMainWindow();
    expect(win).not.toBeNull();
    expect(win!.width).toBe(1280);
    expect(win!.height).toBe(800);
    expect(ev.getGlobal('gDebugWindow').kind).toBe('undef');
    const stimFontVal = ev.getGlobal('gStimFont');
    expect(stimFontVal.kind).toBe('object');
    if (stimFontVal.kind === 'object') {
      expect(toNumber(stimFontVal.obj.getProperty('SIZE'))).toBe(48);
      const fgVal = stimFontVal.obj.getProperty('FGCOLOR');
      const bgVal = stimFontVal.obj.getProperty('BGCOLOR');
      expect(fgVal.kind === 'object' ? toNumber(fgVal.obj.getProperty('RED')) : -1).toBe(255);
      expect(bgVal.kind === 'object' ? toNumber(bgVal.obj.getProperty('RED')) : -1).toBe(0);
    }
  });

  it('verifies C3 Flanker maps both z (left) and / (right) without false timeouts', async () => {
    const root = findRepoRoot();
    const taskDir = path.join(root, 'apps', 'web', 'public', 'pebl', 'battery', 'flanker');
    expect(fs.existsSync(taskDir)).toBe(true);
    const libs = loadUpstreamLibraries(root);
    const runtime = new TsPeblRuntime();
    const res = await runtime.run({
      entryScript: 'flanker.pbl',
      entrySource: fs.readFileSync(path.join(taskDir, 'flanker.pbl'), 'utf8'),
      libraries: libs,
      taskFiles: loadTaskFiles(taskDir, 'flanker.pbl'),
      subjectNum: '992',
      language: 'en',
      headless: true,
      autoReplyForTests: true,
      paramOverrides: { numreps: 1, practicereps: 0, fixationtime: 10, timeout: 100, iti: 10 },
    });
    expect(res.error).toBeUndefined();
    const csv = res.writtenFiles.find((f) => f.path.endsWith('.csv') && !f.path.includes('log') && !f.path.includes('pooled') && !f.path.includes('all'));
    expect(csv).toBeDefined();
    const rows = csv!.content.trim().split('\n').slice(1);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    const resps = rows.map((r) => r.split(',')[8]);
    expect(resps).toContain('left');
    expect(resps).toContain('right');
    expect(resps).not.toContain('<timeout>');
  });

  it('resolves upstream X11 RGB color names', () => {
    const c = resolveColorByName('steelblue');
    expect(c.r).toBe(70);
    expect(c.g).toBe(130);
    expect(c.b).toBe(180);
  });
});

describe('PEBL Core Evaluator Semantics', () => {
  async function evalCode(code: string) {
    const vfs = new MemoryFS();
    const renderer = new HeadlessRenderer();
    const audio = new HeadlessAudioBackend();
    const events = new EventController({ autoReplyForTests: true });
    const ev = new PeblEvaluator({ vfs, renderer, audio, events, seed: 42 });
    ev.loadProgram(parsePebl(code, 'test.pbl'));
    const res = await ev.runStart([]);
    return { res, ev, vfs, output: ev.getCapturedOutput() };
  }

  it('enforces case-insensitivity, 1-based indexing, string coercion, and implicit return 1', async () => {
    const { output, ev } = await evalCode(`
define Helper(x, y:10) {
  Print(x + y)
}
define Start(p) {
  gSubNum <- 0
  if(gSubNum + "" == "0") {
    Print("coerce-ok")
  }
  items <- [10, 20, 30, 40]
  Print(NTH(items, 2))
  Print(SubString("abcdef", 2, 3))
  Print(FindInString("hello world", "world", 1))
  ret <- Helper(5)
  Print(ret)
  obj <- MakeCustomObject("box")
  obj.score <- 99
  gScore <- obj.SCORE
}
`);
    expect(output.trim().split('\n')).toEqual(['coerce-ok', '20', 'bcd', '7', '15', '1']);
    expect(toNumber(ev.getGlobal('gScore'))).toBe(99);
  });

  it('evaluates call-time default parameters using globals', async () => {
    const { output } = await evalCode(`
define Greet(lang:gLanguage) {
  return("lang=" + lang)
}
define Start(p) {
  gLanguage <- "es"
  Print(Greet())
  gLanguage <- "fr"
  Print(Greet())
}
`);
    expect(output.trim().split('\n')).toEqual(['lang=es', 'lang=fr']);
  });

  it('supports seeded RNG, statistics builtins, and GetSize [height, width] order', async () => {
    const { output } = await evalCode(`
define Start(p) {
  SeedRNG(1234)
  a <- Shuffle(Sequence(1, 5, 1))
  SeedRNG(1234)
  b <- Shuffle(Sequence(1, 5, 1))
  Print(a == b)
  win <- MakeWindow("black", 800, 600)
  rect <- Rectangle(400, 300, 200, 100, MakeColor("white"), 1)
  sz <- GetSize(rect)
  Print(First(sz))
  Print(Second(sz))
}
`);
    expect(output.trim().split('\n')).toEqual(['1', '100', '200']);
  });

  it('handles FileOpenWrite, FilePrint, FileReadTable, ParseJSON, MD5Sum, and key matching', async () => {
    expect(keysMatch(' ', '<space>')).toBe(true);
    expect(keysMatch('<return>', '<enter>')).toBe(true);
    const { output, vfs } = await evalCode(`
define Start(p) {
  f <- FileOpenWrite("data/out.csv")
  FilePrint(f, "trial,rt")
  FilePrint(f, "1,312")
  FileClose(f)
  tbl <- FileReadTable("data/out.csv", ",")
  Print(Length(tbl))
  obj <- ParseJSON("{" + gQuote + "name" + gQuote + ":" + gQuote + "pebl" + gQuote + "}")
  Print(obj.name)
  Print(MD5Sum("abc"))
}
`);
    expect(output.trim().split('\n')).toEqual(['2', 'pebl', '900150983cd24fb0d6963f7d28e17f72']);
    expect(vfs.readText('data/out.csv')).toContain('1,312');
  });
});

describe('Upstream PEBL Repository Compatibility', () => {
  const root = findRepoRoot();
  const libDir = path.join(root, 'apps', 'web', 'public', 'pebl', 'pebl-lib');
  const batteryDir = path.join(root, 'apps', 'web', 'public', 'pebl', 'battery');

  it('parses 100% of autoloaded upstream pebl-lib/*.pbl files', () => {
    if (!fs.existsSync(libDir)) return;
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, 'apps', 'web', 'public', 'pebl', 'pebl-lib-manifest.json'), 'utf8'),
    ) as { autoload: string[] };
    expect(manifest.autoload.length).toBeGreaterThanOrEqual(8);
    const failures: string[] = [];
    for (const f of manifest.autoload) {
      const src = fs.readFileSync(path.join(libDir, f), 'utf8');
      try {
        parsePebl(src, f);
      } catch (err) {
        failures.push(`${f}: ${(err as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('parses >= 98% of all synced upstream battery/*/*.pbl scripts', () => {
    if (!fs.existsSync(batteryDir)) return;
    const pblFiles: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile() && e.name.toLowerCase().endsWith('.pbl')) pblFiles.push(full);
      }
    };
    walk(batteryDir);
    expect(pblFiles.length).toBeGreaterThan(100);

    const failures: string[] = [];
    for (const full of pblFiles) {
      const rel = path.relative(batteryDir, full);
      const src = fs.readFileSync(full, 'utf8');
      try {
        parsePebl(src, rel);
      } catch (err) {
        failures.push(`${rel}: ${(err as Error).message}`);
      }
    }
    const passRate = ((pblFiles.length - failures.length) / pblFiles.length) * 100;
    if (failures.length > 0) {
      console.log(`[parse-sweep] ${pblFiles.length - failures.length}/${pblFiles.length} (${passRate.toFixed(1)}%) passed. Failures:\n` + failures.slice(0, 20).join('\n'));
    }
    expect(passRate).toBeGreaterThanOrEqual(98);
  });

  it('executes real upstream SimpleRT.pbl end-to-end and writes CSV data', async () => {
    const taskDir = path.join(batteryDir, 'srt');
    if (!fs.existsSync(taskDir)) return;
    const libs = loadUpstreamLibraries(root);
    const runtime = new TsPeblRuntime();
    const res = await runtime.run({
      entryScript: 'SimpleRT.pbl',
      entrySource: fs.readFileSync(path.join(taskDir, 'SimpleRT.pbl'), 'utf8'),
      libraries: libs,
      taskFiles: loadTaskFiles(taskDir, 'SimpleRT.pbl'),
      subjectNum: '901',
      language: 'en',
      headless: true,
      autoReplyForTests: true,
      // Click the MessageBox OK button (gVideoWidth/2, gVideoHeight - 100) at end of run
      scriptedEvents: [{ kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 }],
      paramOverrides: { blocks: 1, blocklength: 3, delayMin: 10, delayMax: 30, delayStep: 10 },
    });
    if (res.error) console.error('SimpleRT error:', res.error, '\nOutput:', res.output);
    expect(res.error).toBeUndefined();
    expect(res.writtenFiles.length).toBeGreaterThan(0);
    const csv = res.writtenFiles.find((f) => f.path.endsWith('.csv'));
    expect(csv).toBeDefined();
    expect(csv!.content.split('\n').filter(Boolean).length).toBeGreaterThanOrEqual(4);
  });

  it('executes real upstream flanker.pbl end-to-end and writes CSV data', async () => {
    const taskDir = path.join(batteryDir, 'flanker');
    if (!fs.existsSync(taskDir)) return;
    const libs = loadUpstreamLibraries(root);
    const runtime = new TsPeblRuntime();
    const res = await runtime.run({
      entryScript: 'flanker.pbl',
      entrySource: fs.readFileSync(path.join(taskDir, 'flanker.pbl'), 'utf8'),
      libraries: libs,
      taskFiles: loadTaskFiles(taskDir, 'flanker.pbl'),
      subjectNum: '902',
      language: 'en',
      headless: true,
      autoReplyForTests: true,
      // Click the MessageBox OK button (gVideoWidth/2, gVideoHeight - 100) at end of run
      scriptedEvents: [{ kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 }],
      paramOverrides: { numreps: 1, practicereps: 0, fixationtime: 10, timeout: 100, iti: 10 },
    });
    if (res.error) console.error('Flanker error:', res.error, '\nOutput:', res.output);
    expect(res.error).toBeUndefined();
    expect(res.writtenFiles.length).toBeGreaterThan(0);
    const csv = res.writtenFiles.find((f) => f.path.endsWith('.csv') && !f.path.includes('log'));
    expect(csv).toBeDefined();
    expect(csv!.content.split('\n').filter(Boolean).length).toBeGreaterThan(2);
  });

  it('executes real upstream gonogo.pbl end-to-end and writes CSV data', async () => {
    const taskDir = path.join(batteryDir, 'gonogo');
    if (!fs.existsSync(taskDir)) return;
    const libs = loadUpstreamLibraries(root);
    const runtime = new TsPeblRuntime();
    const res = await runtime.run({
      entryScript: 'gonogo.pbl',
      entrySource: fs.readFileSync(path.join(taskDir, 'gonogo.pbl'), 'utf8'),
      libraries: libs,
      taskFiles: loadTaskFiles(taskDir, 'gonogo.pbl'),
      subjectNum: '903',
      language: 'en',
      headless: true,
      autoReplyForTests: true,
      // Click the MessageBox OK button (gVideoWidth/2, gVideoHeight - 100) at end of run
      scriptedEvents: [{ kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 }],
      paramOverrides: { reps: 1, isi: 10, timeout: 50 },
    });
    if (res.error) console.error('GoNoGo error:', res.error, '\nOutput:', res.output);
    expect(res.error).toBeUndefined();
    expect(res.writtenFiles.length).toBeGreaterThan(0);
  });

  it('executes real upstream fourchoice.pbl end-to-end and writes CSV data', async () => {
    const taskDir = path.join(batteryDir, 'fourchoice');
    if (!fs.existsSync(taskDir)) return;
    const libs = loadUpstreamLibraries(root);
    const runtime = new TsPeblRuntime();
    const res = await runtime.run({
      entryScript: 'fourchoice.pbl',
      entrySource: fs.readFileSync(path.join(taskDir, 'fourchoice.pbl'), 'utf8'),
      libraries: libs,
      taskFiles: loadTaskFiles(taskDir, 'fourchoice.pbl'),
      subjectNum: '904',
      language: 'en',
      headless: true,
      autoReplyForTests: true,
      // Click the MessageBox OK button (gVideoWidth/2, gVideoHeight - 100) at end of run
      scriptedEvents: [{ kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 }],
      paramOverrides: { numtrials: 4, iti: 10, timeout: 100 },
    });
    if (res.error) console.error('FourChoice error:', res.error, '\nOutput:', res.output);
    expect(res.error).toBeUndefined();
    expect(res.writtenFiles.length).toBeGreaterThan(0);
  });

  it('executes real upstream color-stroop.pbl end-to-end', async () => {
    const taskDir = path.join(batteryDir, 'stroop-color');
    if (!fs.existsSync(taskDir)) return;
    const libs = loadUpstreamLibraries(root);
    const runtime = new TsPeblRuntime();
    const res = await runtime.run({
      entryScript: 'color-stroop.pbl',
      entrySource: fs.readFileSync(path.join(taskDir, 'color-stroop.pbl'), 'utf8'),
      libraries: libs,
      taskFiles: loadTaskFiles(taskDir, 'color-stroop.pbl'),
      subjectNum: '905',
      language: 'en',
      headless: true,
      autoReplyForTests: true,
      // Click the MessageBox OK button (gVideoWidth/2, gVideoHeight - 100) at end of run
      scriptedEvents: [{ kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 }],
      paramOverrides: {
        usepreset: 0,
        custompractrials: 2,
        customtrials: 4,
        practicethreshold: 0,
        maxpracticerounds: 1,
        fixationTime: 10,
        responseTimeout: 100,
        GiveFeedback: 0,
      },
    });
    if (res.error) console.error('Stroop error:', res.error, '\nOutput:', res.output);
    expect(res.error).toBeUndefined();
    expect(res.writtenFiles.length).toBeGreaterThan(0);
  });

  it('verifies Value helpers', () => {
    expect(toStringVal(pInt(42))).toBe('42');
    expect(toNumber(pStr('3.14'))).toBeCloseTo(3.14);
  });

  it('parses lenient PEBL JSON (BOM, raw control chars, trailing commas) including upstream twocoladd', () => {
    const raw = '\uFEFF{"a": "line1\nline2\tend", "b": [1, 2,],}';
    const parsed = parseLenientJson(raw) as { a: string; b: number[] };
    expect(parsed.a).toBe('line1\nline2\tend');
    expect(parsed.b).toEqual([1, 2]);

    const twocolPath = path.join(batteryDir, 'twocoladd', 'translations', 'twocoladd.pbl-en.json');
    if (fs.existsSync(twocolPath)) {
      const enObj = parseLenientJson(fs.readFileSync(twocolPath, 'utf8')) as Record<string, unknown>;
      expect(typeof enObj).toBe('object');
      expect(Object.keys(enObj).length).toBeGreaterThan(0);
    }
  });

  it('syncs PShape OUTLINECOLOR with COLOR (unless explicit) and circle R with WIDTH/HEIGHT', async () => {
    const vfs = new MemoryFS();
    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    const code = `define Start(p) {
  r <- Rectangle(100, 100, 40, 20, MakeColor("red"), 0)
  r.color <- MakeColor("blue")
  Print("rectBlue=" + r.outlinecolor.blue)
  r.outlinecolor <- MakeColor("green")
  r.color <- MakeColor("red")
  Print("rectGreen=" + r.outlinecolor.green + ",rectRed=" + r.color.red)
  c <- Circle(100, 100, 15, MakeColor("white"), 1)
  c.r <- 25
  Print("circleW=" + c.width + ",circleH=" + c.height)
}`;
    ev.loadProgram(parsePebl(code, 'shape.pbl'));
    await ev.runStart([{ kind: 'list', items: [] }]);
    expect(ev.getCapturedOutput().trim().split('\n')).toEqual([
      'rectBlue=255',
      'rectGreen=255,rectRed=255',
      'circleW=50,circleH=50',
    ]);
  });

  it('supports Web Gamepad API across all 10 joystick builtins', async () => {
    const origGetGamepads = navigator.getGamepads;
    const mockGp = {
      id: 'Mock Controller',
      axes: [0.5, -1.0],
      buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: i === 0 || i === 12 || i === 15, value: 0, touched: false })),
    };
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => [mockGp],
    });
    try {
      const vfs = new MemoryFS();
      const ev = new PeblEvaluator({
        vfs,
        renderer: new HeadlessRenderer(),
        audio: new HeadlessAudioBackend(),
        events: new EventController({ autoReplyForTests: true }),
      });
      const code = `define Start(p) {
  Print("n=" + GetNumJoysticks())
  j <- OpenJoystick(0)
  Print("axes=" + GetNumJoystickAxes(j))
  Print("btns=" + GetNumJoystickButtons(j))
  Print("hats=" + GetNumJoystickHats(j))
  Print("balls=" + GetNumJoystickBalls(j))
  Print("btn1=" + GetJoystickButtonState(j, 1))
  Print("btn2=" + GetJoystickButtonState(j, 2))
  Print("ax1=" + GetJoystickAxisState(j, 1))
  Print("ax2=" + GetJoystickAxisState(j, 2))
  Print("hat=" + GetJoystickHatState(j, 1))
  b <- GetJoystickBallState(j, 1)
  Print("ball=" + First(b) + "," + Second(b))
}`;
      ev.loadProgram(parsePebl(code, 'gp.pbl'));
      await ev.runStart([{ kind: 'list', items: [] }]);
      expect(ev.getCapturedOutput().trim().split('\n')).toEqual([
        'n=1',
        'axes=2',
        'btns=16',
        'hats=1',
        'balls=0',
        'btn1=1',
        'btn2=0',
        'ax1=16384',
        'ax2=-32767',
        'hat=3',
        'ball=0,0',
      ]);
    } finally {
      Object.defineProperty(navigator, 'getGamepads', {
        configurable: true,
        value: origGetGamepads,
      });
    }
  });

  it('executes 17 additional core upstream battery tasks end-to-end with CSV output', async () => {
    if (!fs.existsSync(batteryDir)) return;
    const catPath = path.join(root, 'apps', 'web', 'public', 'pebl', 'battery-catalog.json');
    const catalog = JSON.parse(fs.readFileSync(catPath, 'utf8')) as {
      tasks: Array<{ id: string; entryScript: string }>;
    };
    const libs = loadUpstreamLibraries(root);
    const ids = [
      'ANT',
      'BNT',
      'BST',
      'clocktest',
      'crt',
      'dspan',
      'manikin',
      'oddball',
      'pcpt',
      'pcpt-ax',
      'ppvt',
      'stroop-number',
      'stroop-vic',
      'timewall',
      'toav',
      'urns',
      'wpt',
    ];
    for (const id of ids) {
      const meta = catalog.tasks.find((t) => t.id === id);
      expect(meta, `Missing catalog entry for ${id}`).toBeDefined();
      const taskDir = path.join(batteryDir, id);
      const runtime = new TsPeblRuntime();
      const res = await runtime.run({
        entryScript: meta!.entryScript,
        entrySource: fs.readFileSync(path.join(taskDir, meta!.entryScript), 'utf8'),
        libraries: libs,
        taskFiles: loadTaskFiles(taskDir, meta!.entryScript),
        subjectNum: '910',
        language: 'en',
        headless: true,
        autoReplyForTests: true,
        scriptedEvents: [
          { kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 },
          { kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 },
        ],
      });
      expect(res.error, `${id} error: ${res.error}`).toBeUndefined();
      expect(res.exitCode, `${id} exitCode: ${res.exitCode}`).toBe(0);
      const hasCsv = res.writtenFiles.some((f) => f.path.endsWith('.csv') && f.content.trim().length > 0);
      expect(hasCsv, `${id} produced no non-empty CSV`).toBe(true);
    }
  });

  it('verifies MakeWindow black default, PFont.antiAliased, CustomObject dispatch, ThickLine Move, and non-blocking Draw(widget)', async () => {
    const renderer = new HeadlessRenderer();
    const vfs = new MemoryFS();
    const ev = new PeblEvaluator({
      vfs,
      renderer,
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    const code = `define CustomShow(obj, flag) {
  gCustomShown <- flag
  return(flag)
}
define Start(p) {
  win <- MakeWindow()
  Print("winbg=" + win.bgcolor.red + "," + win.bgcolor.green + "," + win.bgcolor.blue)
  f0 <- MakeFont(gPEBLBaseFont, 0, 18, MakeColor("white"), MakeColor("black"), 0)
  f1 <- MakeFont(gPEBLBaseFont, 0, 18, MakeColor("white"), MakeColor("black"), 1)
  Print("aa=" + f0.antialiased + "," + f1.antialiased)
  obj <- MakeCustomObject("timer")
  obj.show <- "CustomShow"
  Show(obj, 42)
  Print("custom=" + gCustomShown)
  tl <- ThickLine(10, 20, 50, 60, 4, MakeColor("white"))
  Move(tl, 30, 40)
  Print("tl=" + tl.x1 + "," + tl.y1 + "," + tl.x2 + "," + tl.y2)
  canv <- MakeCanvas(100, 100, MakeColor("black"))
  canv.bgcolor <- MakeColor("blue")
  Print("canvbg=" + canv.bgcolor.blue)
  Draw(canv)
  gWinRef <- win
  gCanvRef <- canv
  gF0 <- f0
  gF1 <- f1
}`;
    ev.loadProgram(parsePebl(code, 'systemic.pbl'));
    await ev.runStart([{ kind: 'list', items: [] }]);
    expect(ev.getCapturedOutput().trim().split('\n')).toEqual([
      'winbg=0,0,0',
      'aa=0,1',
      'custom=42',
      'tl=30,40,70,80',
      'canvbg=255',
    ]);
    // Draw(canv) must NOT trigger full-window draw/vsync!
    expect(renderer.getTelemetry().drawCalls).toBe(0);
    const f0 = ev.getGlobal('gF0');
    const f1 = ev.getGlobal('gF1');
    expect(f0.kind === 'object' && f0.obj instanceof PFont && f0.obj.antiAliased).toBe(false);
    expect(f1.kind === 'object' && f1.obj instanceof PFont && f1.obj.antiAliased).toBe(true);
    const canv = ev.getGlobal('gCanvRef');
    expect(canv.kind === 'object' && canv.obj instanceof PCanvas && canv.obj.bgColor.b === 255).toBe(true);
  });

  it('verifies linejudgment runs without Show arity crash and flanker DoInstructions uses <=2 window draws with canvas stimuli attached', async () => {
    const libs = loadUpstreamLibraries(root);

    // 1. linejudgment previously crashed on Show(gTimer, 1)
    const ljDir = path.join(batteryDir, 'linejudgment');
    if (fs.existsSync(ljDir)) {
      const ljRt = new TsPeblRuntime();
      const ljTimer = setTimeout(() => ljRt.stop(), 1000);
      const ljRes = await ljRt.run({
        entryScript: 'linejudgment.pbl',
        entrySource: fs.readFileSync(path.join(ljDir, 'linejudgment.pbl'), 'utf8'),
        libraries: libs,
        taskFiles: loadTaskFiles(ljDir, 'linejudgment.pbl'),
        subjectNum: '911',
        language: 'en',
        headless: true,
        autoReplyForTests: true,
        scriptedEvents: [
          { kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 },
          { kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 },
        ],
      });
      clearTimeout(ljTimer);
      expect(ljRes.error).toBeUndefined();
    }

    // 2. flanker DoInstructions must complete setup in <=2 full-window draws (not 105!) and attach PCanvas arrow stimuli
    const flDir = path.join(batteryDir, 'flanker');
    if (fs.existsSync(flDir)) {
      const flRenderer = new HeadlessRenderer();
      const flVfs = new MemoryFS();
      for (const f of loadTaskFiles(flDir, 'flanker.pbl')) flVfs.preloadText(f.path, f.content);
      const ac = new AbortController();
      const flEvents = new EventController({ autoReplyForTests: false, abortSignal: ac.signal });
      const flEv = new PeblEvaluator({
        vfs: flVfs,
        renderer: flRenderer,
        audio: new HeadlessAudioBackend(),
        events: flEvents,
        abortSignal: ac.signal,
      });
      flEv.setGlobal('gSubNum', pStr('912'));
      for (const l of libs) flEv.loadProgram(parsePebl(l.source, l.name));
      flEv.loadProgram(parsePebl(fs.readFileSync(path.join(flDir, 'flanker.pbl'), 'utf8'), 'flanker.pbl'));
      const t = setTimeout(() => {
        ac.abort();
      }, 250);
      await flEv.runStart([{ kind: 'list', items: [] }]).catch(() => {});
      clearTimeout(t);
      expect(flRenderer.getTelemetry().drawCalls).toBeLessThanOrEqual(2);
      const win = flEv.getMainWindow();
      expect(win).not.toBeNull();
      const canvasChildren = win!.children.filter((c) => c instanceof PCanvas);
      expect(canvasChildren.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('detaches unescaped local widgets on function exit & overwrite, keeps escaped/unbaked canvas children & Start widgets', async () => {
    const renderer = new HeadlessRenderer();
    const vfs = new MemoryFS();
    const ev = new PeblEvaluator({
      vfs,
      renderer,
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    for (const l of loadUpstreamLibraries(root)) ev.loadProgram(parsePebl(l.source, l.name));
    const code = `define ShowModal(win) {
  lab <- EasyLabel("Modal", 100, 100, win, 20)
  tb <- EasyTextBox("Body", 100, 150, win, 18, 200, 80)
  return(1)
}
define KeepWidget(win) {
  lab <- EasyLabel("Kept", 100, 200, win, 20)
  return(lab)
}
define MakeUnbakedCanvas(win) {
  canv <- MakeCanvas(120, 120, MakeColor("grey80"))
  c <- Circle(60, 60, 20, MakeColor("red"), 1)
  AddObject(c, canv)
  AddObject(canv, win)
  return(canv)
}
define Start(p) {
  gWin <- MakeWindow("black")
  ShowModal(gWin)
  kept <- KeepWidget(gWin)
  canv <- MakeUnbakedCanvas(gWin)
  stim <- EasyLabel("A", 50, 50, gWin, 20)
  stim <- EasyLabel("B", 50, 50, gWin, 20)
  gKept <- kept
  gCanv <- canv
}`;
    ev.loadProgram(parsePebl(code, 'raii.pbl'));
    await ev.runStart([{ kind: 'list', items: [] }]);
    const win = ev.getMainWindow();
    expect(win).not.toBeNull();
    // Should contain kept, canv, and "B" (ShowModal's lab+tb and overwritten "A" must be detached)
    expect(win!.children.length).toBe(3);
    const labelTexts = win!.children
      .filter((c) => c.objectType === 'label')
      .map((c) => toStringVal(c.getProperty('TEXT')))
      .sort();
    expect(labelTexts).toEqual(['B', 'Kept']);
    const canv = ev.getGlobal('gCanv');
    expect(canv.kind === 'object' && canv.obj instanceof PCanvas).toBe(true);
    if (canv.kind === 'object' && canv.obj instanceof PCanvas) {
      expect(canv.obj.children.length).toBe(1);
    }
  });

  it('returns "<timeout>" string from WaitForMouseButtonWithTimeout and unblocks aman and brownpeterson', async () => {
    // 1. Direct timeout contract test
    const timeoutEv = new PeblEvaluator({
      vfs: new MemoryFS(),
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: false }),
    });
    timeoutEv.loadProgram(
      parsePebl(
        `define Start(p) {
  gRes <- WaitForMouseButtonWithTimeout(15)
  gIsList <- IsList(gRes)
}`,
        'mouse-timeout.pbl',
      ),
    );
    await timeoutEv.runStart([{ kind: 'list', items: [] }]);
    expect(toStringVal(timeoutEv.getGlobal('gRes'))).toBe('<timeout>');
    expect(toNumber(timeoutEv.getGlobal('gIsList'))).toBe(0);

    const libs = loadUpstreamLibraries(root);

    // 2. Real upstream aman.pbl should animate and Draw() within 250ms instead of hanging
    const amanDir = path.join(batteryDir, 'aman');
    if (fs.existsSync(amanDir)) {
      const amanRenderer = new HeadlessRenderer();
      const amanVfs = new MemoryFS();
      for (const f of loadTaskFiles(amanDir, 'aman.pbl')) amanVfs.preloadText(f.path, f.content);
      const ac = new AbortController();
      const amanEv = new PeblEvaluator({
        vfs: amanVfs,
        renderer: amanRenderer,
        audio: new HeadlessAudioBackend(),
        events: new EventController({ autoReplyForTests: false, abortSignal: ac.signal }),
        abortSignal: ac.signal,
      });
      amanEv.setGlobal('gSubNum', pStr('921'));
      for (const l of libs) amanEv.loadProgram(parsePebl(l.source, l.name));
      amanEv.loadProgram(parsePebl(fs.readFileSync(path.join(amanDir, 'aman.pbl'), 'utf8'), 'aman.pbl'));
      const t = setTimeout(() => ac.abort(), 250);
      await amanEv.runStart([{ kind: 'list', items: [] }]).catch(() => {});
      clearTimeout(t);
      expect(amanRenderer.getTelemetry().drawCalls).toBeGreaterThanOrEqual(1);
    }

    // 3. Real upstream brownpeterson.pbl should preload UppercaseConsonants.txt and draw its MessageBox
    const bpDir = path.join(batteryDir, 'brownpeterson');
    if (fs.existsSync(bpDir)) {
      const bpRenderer = new HeadlessRenderer();
      const bpVfs = new MemoryFS();
      for (const f of loadTaskFiles(bpDir, 'brownpeterson.pbl')) bpVfs.preloadText(f.path, f.content);
      expect(bpVfs.exists('UppercaseConsonants.txt')).toBe(true);
      const ac = new AbortController();
      const bpEv = new PeblEvaluator({
        vfs: bpVfs,
        renderer: bpRenderer,
        audio: new HeadlessAudioBackend(),
        events: new EventController({ autoReplyForTests: false, abortSignal: ac.signal }),
        abortSignal: ac.signal,
      });
      bpEv.setGlobal('gSubNum', pStr('922'));
      for (const l of libs) bpEv.loadProgram(parsePebl(l.source, l.name));
      bpEv.loadProgram(
        parsePebl(fs.readFileSync(path.join(bpDir, 'brownpeterson.pbl'), 'utf8'), 'brownpeterson.pbl'),
      );
      const t = setTimeout(() => ac.abort(), 300);
      await bpEv.runStart([{ kind: 'list', items: [] }]).catch(() => {});
      clearTimeout(t);
      expect(bpRenderer.getTelemetry().drawCalls).toBeGreaterThanOrEqual(1);
    }
  });

  it('implements PAudioIn/voice-key/WAV, PMovie, LaunchFile, Web Serial PComPort, and achieves 0 web-gap stubs', async () => {
    // 1. Audio input / voice key / WAV export (7 built-ins)
    const audioVfs = new MemoryFS();
    const audioEv = new PeblEvaluator({
      vfs: audioVfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    const buf = new PAudioIn(1000, 44100);
    const silence = new Float32Array(Math.round(44100 * 0.1));
    const toneLen = Math.round(44100 * 0.2);
    const tone = new Float32Array(toneLen);
    for (let i = 0; i < toneLen; i++) {
      tone[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100);
    }
    buf.pushSamples(silence);
    buf.pushSamples(tone);
    audioEv.setGlobal('gPreBuf', pObj(buf));
    audioEv.loadProgram(
      parsePebl(
        `define Start(p) {
  gStats <- GetAudioStats(gPreBuf, 200)
  gOnset <- GetVocalResponseTime(gPreBuf, 0.1, 50)
  gSaved <- SaveAudioToWaveFile("voice.wav", gPreBuf)
  gEmpty <- MakeAudioInputBuffer(200)
  gMon <- StartAudioMonitor(gEmpty)
  gStop <- StopAudioMonitor(gEmpty)
  gRec <- RecordToBuffer(gEmpty, 20)
}`,
        'audio-in.pbl',
      ),
    );
    await audioEv.runStart([{ kind: 'list', items: [] }]);
    const stats = audioEv.getGlobal('gStats');
    expect(stats.kind === 'list' && stats.items.length === 3).toBe(true);
    if (stats.kind === 'list') {
      expect(toNumber(stats.items[0])).toBeGreaterThan(0.1); // energy ~0.125
      expect(toNumber(stats.items[1])).toBeCloseTo(0.353, 1); // RMS of 0.5 sine
      expect(toNumber(stats.items[2])).toBeGreaterThan(100); // zero crossings
    }
    const onset = audioEv.getGlobal('gOnset');
    expect(onset.kind === 'list' && onset.items.length === 3).toBe(true);
    if (onset.kind === 'list') {
      expect(toNumber(onset.items[0])).toBeGreaterThanOrEqual(85);
      expect(toNumber(onset.items[0])).toBeLessThanOrEqual(115);
      expect(toNumber(onset.items[2])).toBe(1);
    }
    expect(toNumber(audioEv.getGlobal('gSaved'))).toBe(1);
    const wavBytes = audioVfs.readBinary('voice.wav');
    expect(wavBytes).not.toBeNull();
    expect(new TextDecoder('ascii').decode(wavBytes!.subarray(0, 4))).toBe('RIFF');
    expect(new TextDecoder('ascii').decode(wavBytes!.subarray(8, 12))).toBe('WAVE');
    expect(toNumber(audioEv.getGlobal('gStop'))).toBe(1);

    // 2. Movie playback (4 built-ins) & LaunchFile (1 built-in)
    const launched: Array<{ path: string; mime: string }> = [];
    const mediaVfs = new MemoryFS();
    const mediaEv = new PeblEvaluator({
      vfs: mediaVfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
      onFileLaunched: (p, mime) => launched.push({ path: p, mime }),
    });
    mediaEv.loadProgram(
      parsePebl(
        `define Start(p) {
  win <- MakeWindow("black")
  m <- LoadMovie("clip.mp4", win, 320, 240)
  gStartOk <- StartPlayback(m)
  gPauseOk <- PausePlayback(m)
  gPlayOk <- PlayMovie(m)
  gMovie <- m
  gMissingLaunch <- LaunchFile("missing.html")
}`,
        'media-test.pbl',
      ),
    );
    await mediaEv.runStart([{ kind: 'list', items: [] }]);
    const mVal = mediaEv.getGlobal('gMovie');
    expect(mVal.kind === 'object' && mVal.obj instanceof PMovie).toBe(true);
    expect(toNumber(mediaEv.getGlobal('gStartOk'))).toBe(1);
    expect(toNumber(mediaEv.getGlobal('gPauseOk'))).toBe(1);
    expect(toNumber(mediaEv.getGlobal('gPlayOk'))).toBe(1);
    expect(toNumber(mediaEv.getGlobal('gMissingLaunch'))).toBe(0);
    mediaVfs.writeText('report.html', '<h1>Report</h1>');
    const launchEv = new PeblEvaluator({
      vfs: mediaVfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
      onFileLaunched: (p, mime) => launched.push({ path: p, mime }),
    });
    launchEv.loadProgram(parsePebl(`define Start(p) { gOk <- LaunchFile("report.html") }`, 'launch.pbl'));
    await launchEv.runStart([{ kind: 'list', items: [] }]);
    expect(toNumber(launchEv.getGlobal('gOk'))).toBe(1);
    expect(launched).toEqual([{ path: 'report.html', mime: 'text/html;charset=utf-8' }]);

    // 3. Web Serial PComPort (3 built-ins)
    const comVfs = new MemoryFS();
    const mockPort = new PComPort(1, 9600, '8N1');
    mockPort.attachMockStream();
    mockPort.rxQueue.push(42, 99);
    const comEv = new PeblEvaluator({
      vfs: comVfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    comEv.setGlobal('gPort', pObj(mockPort));
    comEv.loadProgram(
      parsePebl(
        `define Start(p) {
  gOpenFallback <- OpenComPort(1, 9600)
  gTx <- ComPortSendByte(gPort, 65)
  gRx1 <- ComPortGetByte(gPort)
  gRx2 <- ComPortGetByte(gPort)
  gRxEmpty <- ComPortGetByte(gPort)
}`,
        'serial.pbl',
      ),
    );
    await comEv.runStart([{ kind: 'list', items: [] }]);
    expect(toNumber(comEv.getGlobal('gOpenFallback'))).toBe(0);
    expect(toNumber(comEv.getGlobal('gTx'))).toBe(1);
    expect(mockPort.txQueue).toEqual([65]);
    expect(toNumber(comEv.getGlobal('gRx1'))).toBe(42);
    expect(toNumber(comEv.getGlobal('gRx2'))).toBe(99);
    expect(toNumber(comEv.getGlobal('gRxEmpty'))).toBe(-1);

    // 4. First-principles parity invariant: ZERO unimplemented web-feasible stubs remain
    expect(BUILTIN_REGISTRY.filter((b) => b.status === 'stubbed')).toEqual([]);
  });

  it('exposes lightweight @pebl-web/engine/validator subpath export for Studio linting', async () => {
    const mod = await import('@pebl-web/engine/validator');
    assert.equal(typeof mod.validatePebl, 'function');
    const ok = mod.validatePebl('define Start(p)\n{\n  x <- 1 + 2\n}\n', {
      file: 'studio.pbl',
      knownFunctions: ['PRINT'],
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.diagnostics.length, 0);

    const undef = mod.validatePebl('define Start(p)\n{\n  UnknownHelper(1)\n}\n', {
      file: 'studio.pbl',
      knownFunctions: ['PRINT'],
    });
    assert.equal(undef.valid, false);
    assert.equal(undef.diagnostics[0]?.code, 'UNDEFINED_FUNCTION');
  });
});
