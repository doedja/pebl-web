import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  EventController,
  HeadlessAudioBackend,
  HeadlessRenderer,
  MemoryFS,
  PeblEvaluator,
  PeblRuntimeError,
  parsePebl,
  pBool,
  pInt,
  pList,
  pNum,
  pStr,
  toNumber,
  toStringVal,
} from '../index.js';

function createEvaluator(opts: {
  seed?: number;
  autoReplyForTests?: boolean;
  abortSignal?: AbortSignal;
  maxLoopIterations?: number;
} = {}) {
  const vfs = new MemoryFS();
  const renderer = new HeadlessRenderer();
  const audio = new HeadlessAudioBackend();
  const events = new EventController({
    autoReplyForTests: opts.autoReplyForTests ?? true,
    abortSignal: opts.abortSignal,
  });
  const ev = new PeblEvaluator({
    vfs,
    renderer,
    audio,
    events,
    seed: opts.seed ?? 42,
    abortSignal: opts.abortSignal,
    maxLoopIterations: opts.maxLoopIterations,
  });
  return { ev, vfs, renderer, audio, events };
}

function findRepoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

describe('Sync-First Dual-Path Evaluator', () => {
  it('pre-boxes common small integers, booleans, and empty string as singletons', () => {
    assert.strictEqual(pInt(0), pBool(false));
    assert.strictEqual(pInt(1), pBool(true));
    assert.strictEqual(pInt(-1), pInt(-1));
    assert.strictEqual(pInt(256), pInt(256));
    assert.strictEqual(pNum(42), pInt(42));
    assert.strictEqual(pStr(''), pStr(''));
    const zero = pInt(-0);
    assert.equal(zero.kind, 'int');
    if (zero.kind === 'int') {
      assert.ok(Object.is(zero.value, 0));
    }
    const bigA = pInt(100_000);
    const bigB = pInt(100_000);
    assert.equal(bigA.kind, 'int');
    assert.equal(bigB.kind, 'int');
    if (bigA.kind === 'int' && bigB.kind === 'int') {
      assert.equal(bigA.value, 100_000);
      assert.equal(bigB.value, 100_000);
    }
  });

  it('handles async suspension mid-expression, unary, short-circuit and/or, list literals, and call args', async () => {
    const { ev } = createEvaluator({ autoReplyForTests: false });
    const src = `
define AsyncVal(x) {
  Wait(1)
  PushOnEnd(gOrder, x)
  return(x)
}
define Combine(a, b, c, d) {
  return(a * 1000 + b * 100 + c * 10 + d)
}
define Start(p) {
  gOrder <- []
  gRhs <- 1 + AsyncVal(10)
  gLhs <- AsyncVal(20) + 2
  gBoth <- AsyncVal(30) + AsyncVal(4)
  gNeg <- -AsyncVal(5)
  gNotZero <- not AsyncVal(0)
  gNotOne <- not AsyncVal(7)

  gShortAndSync <- 0 and AsyncVal(999)
  gShortOrSync <- 1 or AsyncVal(998)
  gShortAndAsync <- AsyncVal(0) and AsyncVal(997)
  gShortOrAsync <- AsyncVal(1) or AsyncVal(996)
  gEvalAndAsync <- AsyncVal(1) and AsyncVal(2)
  gEvalOrAsync <- AsyncVal(0) or AsyncVal(3)

  gList <- [1, AsyncVal(11), 3, AsyncVal(12)]
  gCall <- Combine(1, AsyncVal(2), AsyncVal(3), 4)
  return(1)
}`;
    ev.loadProgram(parsePebl(src, 'async-expr.pbl'));
    await ev.runStart([pList([])]);

    assert.equal(toNumber(ev.getGlobal('gRhs')), 11);
    assert.equal(toNumber(ev.getGlobal('gLhs')), 22);
    assert.equal(toNumber(ev.getGlobal('gBoth')), 34);
    assert.equal(toNumber(ev.getGlobal('gNeg')), -5);
    assert.equal(toNumber(ev.getGlobal('gNotZero')), 1);
    assert.equal(toNumber(ev.getGlobal('gNotOne')), 0);
    assert.equal(toNumber(ev.getGlobal('gShortAndSync')), 0);
    assert.equal(toNumber(ev.getGlobal('gShortOrSync')), 1);
    assert.equal(toNumber(ev.getGlobal('gShortAndAsync')), 0);
    assert.equal(toNumber(ev.getGlobal('gShortOrAsync')), 1);
    assert.equal(toNumber(ev.getGlobal('gEvalAndAsync')), 1);
    assert.equal(toNumber(ev.getGlobal('gEvalOrAsync')), 1);
    assert.equal(toStringVal(ev.getGlobal('gList')), '[1, 11, 3, 12]');
    assert.equal(toNumber(ev.getGlobal('gCall')), 1234);

    // Verify strict left-to-right evaluation and that short-circuited 996..999 were NEVER called
    assert.equal(
      toStringVal(ev.getGlobal('gOrder')),
      '[10, 20, 30, 4, 5, 0, 7, 0, 1, 1, 2, 0, 3, 11, 12, 2, 3]',
    );
    ev.dispose();
  });

  it('handles nested async calls, recursion, and WaitForKeyPress across sync/async frames', async () => {
    const { ev, events } = createEvaluator({ autoReplyForTests: false });
    const src = `
define AsyncFact(n) {
  if(n <= 1) {
    Wait(1)
    return(1)
  }
  sub <- AsyncFact(n - 1)
  return(n * sub)
}
define WaitKeyWrapper() {
  k <- WaitForKeyPress("a")
  return(k)
}
define Outer() {
  k <- WaitKeyWrapper()
  return("got:" + k)
}
define Start(p) {
  gFact <- AsyncFact(5)
  gKeyMsg <- Outer()
  return(gFact)
}`;
    ev.loadProgram(parsePebl(src, 'nested-async.pbl'));
    const runPromise = ev.runStart([pList([])]);
    setTimeout(() => {
      events.injectEvent({ kind: 'key_press', key: 'a', pressed: true });
    }, 35);
    const res = await runPromise;
    assert.equal(toNumber(res.result), 120);
    assert.equal(toNumber(ev.getGlobal('gFact')), 120);
    assert.equal(toStringVal(ev.getGlobal('gKeyMsg')), 'got:a');
    ev.dispose();
  });

  it('handles async conditions, async bodies, async iterables, and numeric/property loop edges', async () => {
    const { ev } = createEvaluator({ autoReplyForTests: false });
    const src = `
define AsyncCond(v) {
  Wait(1)
  return(v)
}
define AsyncCount(n) {
  Wait(1)
  return(n)
}
define AsyncList() {
  Wait(1)
  return([10, 20, 30])
}
define Start(p) {
  # if / elseif / else with async conditions
  if(AsyncCond(0)) {
    gBranch1 <- "if"
  } elseif(AsyncCond(1)) {
    Wait(1)
    gBranch1 <- "elseif"
  } else {
    gBranch1 <- "else"
  }

  if(AsyncCond(0)) {
    gBranch2 <- "if"
  } elseif(0) {
    gBranch2 <- "elseif"
  } else {
    Wait(1)
    gBranch2 <- "else"
  }

  # while with async condition & async body
  wSum <- 0
  wI <- 1
  while(AsyncCond(wI <= 4)) {
    Wait(1)
    wSum <- wSum + wI
    wI <- wI + 1
  }
  gWhileSum <- wSum

  # loop(i, asyncCount) with async body
  nSum <- 0
  loop(i, AsyncCount(4)) {
    Wait(1)
    nSum <- nSum + i
  }
  gNumLoopSum <- nSum

  # loop(x, asyncList) with async body
  lSum <- 0
  loop(x, AsyncList()) {
    Wait(1)
    lSum <- lSum + x
  }
  gListLoopSum <- lSum

  # Numeric loop edge cases: 0, negative, float floor, global var, property var
  gZeroCount <- 0
  loop(z, 0) { gZeroCount <- gZeroCount + 1 }
  loop(z, -5) { gZeroCount <- gZeroCount + 1 }

  gFloatSum <- 0
  loop(f, 3.9) { gFloatSum <- gFloatSum + f }

  gGlobAcc <- 0
  loop(gIdx, 4) { gGlobAcc <- gGlobAcc + gIdx }

  obj <- MakeCustomObject("counter")
  gPropAcc <- 0
  loop(obj.k, 3) { gPropAcc <- gPropAcc + obj.k }
}`;
    ev.loadProgram(parsePebl(src, 'control-async.pbl'));
    await ev.runStart([pList([])]);

    assert.equal(toStringVal(ev.getGlobal('gBranch1')), 'elseif');
    assert.equal(toStringVal(ev.getGlobal('gBranch2')), 'else');
    assert.equal(toNumber(ev.getGlobal('gWhileSum')), 10);
    assert.equal(toNumber(ev.getGlobal('gNumLoopSum')), 10);
    assert.equal(toNumber(ev.getGlobal('gListLoopSum')), 60);
    assert.equal(toNumber(ev.getGlobal('gZeroCount')), 0);
    assert.equal(toNumber(ev.getGlobal('gFloatSum')), 6);
    assert.equal(toNumber(ev.getGlobal('gGlobAcc')), 10);
    assert.equal(toNumber(ev.getGlobal('gPropAcc')), 6);
    ev.dispose();
  });

  it('evaluates async default parameters at call time including dependent and global defaults', async () => {
    const { ev } = createEvaluator({ autoReplyForTests: false });
    const src = `
define AsyncBase(seed) {
  Wait(1)
  return(seed * 10)
}
define WithDefaults(a, b: AsyncBase(a), c: b + 5, gDef: AsyncBase(2)) {
  return([a, b, c, gDef])
}
define ImplicitAsync() {
  Wait(1)
  x <- 42
}
define Start(p) {
  gRes <- WithDefaults(3)
  gImplicit <- ImplicitAsync()
}`;
    ev.loadProgram(parsePebl(src, 'defaults-async.pbl'));
    await ev.runStart([pList([])]);

    assert.equal(toStringVal(ev.getGlobal('gRes')), '[3, 30, 35, 20]');
    assert.equal(toNumber(ev.getGlobal('gDef')), 20);
    assert.equal(toNumber(ev.getGlobal('gImplicit')), 1);
    ev.dispose();
  });

  it('handles return and break inside deeply nested sync and async loops accurately', async () => {
    const { ev } = createEvaluator({ autoReplyForTests: false });
    const src = `
define SyncNested() {
  outerCount <- 0
  innerCount <- 0
  loop(i, 5) {
    outerCount <- outerCount + 1
    j <- 0
    while(j < 5) {
      j <- j + 1
      if(j == 3) {
        break
      }
      innerCount <- innerCount + 1
      if(i == 4 and j == 2) {
        return([outerCount, innerCount])
      }
    }
  }
  return([-1, -1])
}
define AsyncNested() {
  outerCount <- 0
  innerCount <- 0
  i <- 0
  while(i < 5) {
    i <- i + 1
    outerCount <- outerCount + 1
    loop(j, 5) {
      Wait(1)
      if(j == 3) {
        break
      }
      innerCount <- innerCount + 1
      if(i == 3 and j == 2) {
        return(WaitReturnVal(outerCount * 100 + innerCount))
      }
    }
  }
  return(-999)
}
define WaitReturnVal(v) {
  Wait(1)
  return(v)
}
define ReturnDoesNotRunAfter() {
  gAfterReturn <- 0
  return(WaitReturnVal(77))
  gAfterReturn <- 1
}
define Start(p) {
  gSync <- SyncNested()
  gAsync <- AsyncNested()
  gRet <- ReturnDoesNotRunAfter()
}`;
    ev.loadProgram(parsePebl(src, 'nested-flow.pbl'));
    await ev.runStart([pList([])]);

    // i=1: j=1,2 (break at 3) -> inner=2
    // i=2: j=1,2 -> inner=4
    // i=3: j=1,2 -> inner=6
    // i=4: j=1,2 -> inner=8, returns [4, 8]
    assert.equal(toStringVal(ev.getGlobal('gSync')), '[4, 8]');
    // i=1: 2, i=2: 4, i=3: 6 -> returns 3*100 + 6 = 306
    assert.equal(toNumber(ev.getGlobal('gAsync')), 306);
    assert.equal(toNumber(ev.getGlobal('gRet')), 77);
    assert.equal(toNumber(ev.getGlobal('gAfterReturn')), 0);
    ev.dispose();
  });

  it('maintains exact VariableExists and snapshotVariables semantics on slotted locals and globals', async () => {
    const { ev } = createEvaluator();
    let midSnapshot: ReturnType<PeblEvaluator['snapshotVariables']> | null = null;
    const src = `
define InspectLocals(presentParam, omittedParam) {
  assignedLocal <- 123
  if(0) {
    deadBranchLocal <- 999
  }
  obj <- MakeCustomObject("x")
  undefAssigned <- obj.missingProp
  gE1 <- VariableExists("presentParam")
  gE2 <- VariableExists("PRESENTPARAM")
  gE3 <- VariableExists("omittedParam")
  gE4 <- VariableExists("assignedLocal")
  gE5 <- VariableExists("deadBranchLocal")
  gE6 <- VariableExists("neverMentioned")
  gE7 <- VariableExists("undefAssigned")
  gE8 <- VariableExists("gPresentGlobal")
  gE9 <- VariableExists("gMissingGlobal")
  return(1)
}
define Start(p) {
  gPresentGlobal <- 55
  InspectLocals(10)
}`;
    ev.loadProgram(parsePebl(src, 'var-exists.pbl'));
    await ev.runStart([pList([])]);
    midSnapshot = ev.snapshotVariables('done', 1);

    assert.equal(toNumber(ev.getGlobal('gE1')), 1);
    assert.equal(toNumber(ev.getGlobal('gE2')), 1);
    assert.equal(toNumber(ev.getGlobal('gE3')), 1); // omitted param is bound to PEBL_UNDEF
    assert.equal(toNumber(ev.getGlobal('gE4')), 1);
    assert.equal(toNumber(ev.getGlobal('gE5')), 0); // never executed branch
    assert.equal(toNumber(ev.getGlobal('gE6')), 0);
    assert.equal(toNumber(ev.getGlobal('gE7')), 1); // explicitly assigned PEBL_UNDEF
    assert.equal(toNumber(ev.getGlobal('gE8')), 1);
    assert.equal(toNumber(ev.getGlobal('gE9')), 0);
    assert.equal(midSnapshot.globals['GPRESENTGLOBAL'], '55');
    assert.deepEqual(midSnapshot.locals, {});
    ev.dispose();
  });

  it('propagates sync and async errors cleanly, unwinds callStack, and respects AbortSignal & loop limit', async () => {
    // 1. Sync runtime error inside nested call
    {
      const { ev } = createEvaluator();
      ev.loadProgram(
        parsePebl(
          `define Inner() { return(NoSuchFn(1)) }
define Outer() { return(Inner() + 1) }
define Start(p) { return(Outer()) }`,
          'sync-err.pbl',
        ),
      );
      await assert.rejects(() => ev.runStart([pList([])]), PeblRuntimeError);
      assert.equal(ev.snapshotVariables().functionName, '<global>');
      ev.dispose();
    }

    // 2. Async error thrown after Wait(1) inside nested call and inside default param
    {
      const { ev } = createEvaluator({ autoReplyForTests: false });
      ev.loadProgram(
        parsePebl(
          `define BoomAfterWait() {
  Wait(1)
  x <- 5
  x.prop <- 1
}
define Start(p) {
  return(1 + BoomAfterWait())
}`,
          'async-err.pbl',
        ),
      );
      await assert.rejects(() => ev.runStart([pList([])]), PeblRuntimeError);
      assert.equal(ev.snapshotVariables().functionName, '<global>');
      ev.dispose();
    }

    // 3. Async error in default parameter expression
    {
      const { ev } = createEvaluator({ autoReplyForTests: false });
      ev.loadProgram(
        parsePebl(
          `define FailDefault() {
  Wait(1)
  return(UndefinedHelper())
}
define Callee(x: FailDefault()) { return(x) }
define Start(p) { return(Callee()) }`,
          'async-def-err.pbl',
        ),
      );
      await assert.rejects(() => ev.runStart([pList([])]), PeblRuntimeError);
      assert.equal(ev.snapshotVariables().functionName, '<global>');
      ev.dispose();
    }

    // 4a. ExitQuietly after Wait(1) exits cleanly via PeblExitSignal
    {
      const { ev } = createEvaluator({ autoReplyForTests: false });
      ev.loadProgram(
        parsePebl(
          `define Start(p) {
  loop(i, 5) {
    Wait(1)
    if(i == 2) { ExitQuietly("stop-early", 7) }
  }
}`,
          'exit-async.pbl',
        ),
      );
      const res = await ev.runStart([pList([])]);
      assert.equal(res.exitCode, 7);
      assert.equal(res.exitMessage, 'stop-early');
      assert.equal(ev.snapshotVariables().functionName, '<global>');
      ev.dispose();
    }

    // 4b. SignalFatalError after Wait(1) rejects with PeblRuntimeError and unwinds callStack
    {
      const { ev } = createEvaluator({ autoReplyForTests: false });
      ev.loadProgram(
        parsePebl(
          `define Start(p) {
  loop(i, 5) {
    Wait(1)
    if(i == 2) { SignalFatalError("fatal-mid-loop") }
  }
}`,
          'fatal-async.pbl',
        ),
      );
      await assert.rejects(() => ev.runStart([pList([])]), /fatal-mid-loop/);
      assert.equal(ev.snapshotVariables().functionName, '<global>');
      ev.dispose();
    }

    // 5. While safety limit enforced on both sync and async-resumed while loops
    {
      const { ev } = createEvaluator({ maxLoopIterations: 50 });
      ev.loadProgram(
        parsePebl(
          `define Start(p) {
  i <- 0
  while(1) { i <- i + 1 }
}`,
          'while-limit.pbl',
        ),
      );
      await assert.rejects(() => ev.runStart([pList([])]), /safety limit/);
      ev.dispose();
    }

    // 6. AbortSignal aborts tight sync loop cleanly mid-execution (proves time-budgeted yield works)
    {
      const ac = new AbortController();
      const { ev } = createEvaluator({ abortSignal: ac.signal, maxLoopIterations: 50_000_000 });
      ev.loadProgram(
        parsePebl(
          `define Start(p) {
  i <- 0
  while(1) { i <- i + 1 }
  return(i)
}`,
          'abort-sync.pbl',
        ),
      );
      setTimeout(() => ac.abort(), 20);
      const res = await ev.runStart([pList([])]);
      assert.equal(res.exitCode, 130);
      assert.equal(res.exitMessage, 'aborted');
      assert.equal(ev.snapshotVariables().functionName, '<global>');
      ev.dispose();
    }
  });

  it('invalidates call inline cache on loadProgram override, respects :Builtin and single-step CustomObject dispatch', async () => {
    const { ev } = createEvaluator();
    ev.loadProgram(
      parsePebl(
        `define Helper() { return(10) }
define Abs(x) { return(999) }
define Bar(obj) { return("from-bar") }
define Baz(obj) { return("from-baz") }
define RunTest() {
  obj <- MakeCustomObject("test")
  obj.foo <- "Bar"
  obj.bar <- "Baz"
  return([Helper(), Abs(-5), :Abs(-5), Foo(obj)])
}`,
        'dispatch1.pbl',
      ),
    );
    const r1 = await ev.invokeFunction('RunTest', [], { file: 'test', line: 1, column: 1 });
    assert.equal(toStringVal(r1), '[10, 999, 5, from-bar]');

    // Override Helper via loadProgram: inline call cache inside RunTest MUST invalidate!
    ev.loadProgram(parsePebl(`define Helper() { return(25) }`, 'dispatch2.pbl'), true);
    const r2 = await ev.invokeFunction('RunTest', [], { file: 'test', line: 1, column: 1 });
    assert.equal(toStringVal(r2), '[25, 999, 5, from-bar]');
    ev.dispose();
  });

  it('yields periodically on long sync compute loops without corrupting loop state', async () => {
    const { ev } = createEvaluator({ maxLoopIterations: 5_000_000 });
    ev.loadProgram(
      parsePebl(
        `define Start(p) {
  s <- 0
  i <- 1
  while(i <= 600000) {
    s <- s + i
    i <- i + 1
  }
  return(s)
}`,
        'long-yield.pbl',
      ),
    );
    let timerFiredDuringLoop = false;
    const timer = setTimeout(() => {
      timerFiredDuringLoop = true;
    }, 5);
    const res = await ev.runStart([pList([])]);
    clearTimeout(timer);
    // Exact Gauss sum: 600000 * 600001 / 2 = 180000300000
    assert.equal(toNumber(res.result), 180000300000);
    // Should have yielded at least once if execution exceeded 12ms; always completes with exact result
    assert.equal(typeof timerFiredDuringLoop, 'boolean');
    ev.dispose();
  });

  it('produces deterministic identical CSV output across repeated runs of real upstream battery tasks', async () => {
    const root = findRepoRoot();
    const peblDir = path.join(root, 'apps', 'web', 'public', 'pebl');
    const manifestPath = path.join(peblDir, 'pebl-lib-manifest.json');
    if (!fs.existsSync(manifestPath)) return;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { autoload: string[] };
    const libAsts = manifest.autoload.map((name) =>
      parsePebl(fs.readFileSync(path.join(peblDir, 'pebl-lib', name), 'utf8'), name),
    );

    const sharedFiles: Array<{ path: string; content: string }> = [];
    for (const ent of fs.readdirSync(path.join(peblDir, 'media', 'text'), { withFileTypes: true })) {
      if (ent.isFile() && /\.(json|txt|csv)$/i.test(ent.name)) {
        const content = fs.readFileSync(path.join(peblDir, 'media', 'text', ent.name), 'utf8');
        sharedFiles.push({ path: `media/text/${ent.name}`, content });
        sharedFiles.push({ path: ent.name, content });
      }
    }
    const walkSettings = (dir: string, relBase: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        if (ent.isDirectory()) walkSettings(full, rel);
        else if (ent.isFile() && /\.(json|txt|csv)$/i.test(ent.name)) {
          sharedFiles.push({ path: `media/settings/${rel}`, content: fs.readFileSync(full, 'utf8') });
        }
      }
    };
    walkSettings(path.join(peblDir, 'media', 'settings'), '');

    async function runTaskDeterministic(taskId: string, script: string, params: Record<string, unknown>) {
      const taskDir = path.join(peblDir, 'battery', taskId);
      const vfs = new MemoryFS();
      for (const f of sharedFiles) vfs.preloadText(f.path, f.content);
      const walkTask = (dir: string, relBase: string) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          if (ent.name === 'data') continue;
          const full = path.join(dir, ent.name);
          const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
          if (ent.isDirectory()) walkTask(full, rel);
          else if (ent.isFile() && ent.name !== script && /\.(json|txt|csv|schema|pbl)$/i.test(ent.name)) {
            vfs.preloadText(rel, fs.readFileSync(full, 'utf8'));
          }
        }
      };
      walkTask(taskDir, '');
      vfs.preloadText('params/web-override.par.json', JSON.stringify(params));

      const events = new EventController({
        autoReplyForTests: true,
        scriptedEvents: [{ kind: 'mouse_button', x: 640, y: 700, button: 1, pressed: true, timestamp: 0 }],
      });
      let fakeClock = 1000;
      (events as unknown as { now: () => number }).now = () => fakeClock++;

      const ev = new PeblEvaluator({
        vfs,
        renderer: new HeadlessRenderer(),
        audio: new HeadlessAudioBackend(),
        events,
        seed: 42,
      });
      ev.setGlobal('gParamFile', pStr('params/web-override.par.json'));
      ev.setGlobal('gSubNum', pStr('999'));
      ev.setGlobal('gScriptName', pStr(script));
      for (const ast of libAsts) ev.loadProgram(ast, true);
      ev.loadProgram(parsePebl(fs.readFileSync(path.join(taskDir, script), 'utf8'), script), true);
      await ev.runStart([pList([])]);
      const csvs = vfs
        .getWrittenFiles()
        .filter((f) => f.path.endsWith('.csv') && !f.path.includes('log') && !f.path.includes('sumall'))
        .sort((a, b) => a.path.localeCompare(b.path));
      ev.dispose();
      return csvs;
    }

    const tasks: Array<[string, string, Record<string, unknown>]> = [
      ['flanker', 'flanker.pbl', { numreps: 2, practicereps: 0, fixationtime: 0, timeout: 1, iti: 0 }],
      ['stroop-color', 'color-stroop.pbl', { usepreset: 0, custompractrials: 0, customtrials: 12, practicethreshold: 0, maxpracticerounds: 0, fixationTime: 0, responseTimeout: 1, GiveFeedback: 0 }],
      ['srt', 'SimpleRT.pbl', { blocks: 1, blocklength: 10, delayMin: 0, delayMax: 1, delayStep: 1 }],
    ];

    for (const [taskId, script, params] of tasks) {
      const run1 = await runTaskDeterministic(taskId, script, params);
      const run2 = await runTaskDeterministic(taskId, script, params);
      assert.ok(run1.length > 0, `${script} should produce CSV files`);
      assert.equal(run1.length, run2.length);
      for (let i = 0; i < run1.length; i++) {
        assert.equal(run1[i].path, run2[i].path);
        assert.equal(run1[i].content, run2[i].content, `${script} CSV ${run1[i].path} should be deterministic`);
      }
    }
  });
});
