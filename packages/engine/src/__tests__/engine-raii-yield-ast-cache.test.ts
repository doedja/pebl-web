import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  EventController,
  HeadlessAudioBackend,
  HeadlessRenderer,
  MemoryFS,
  PCanvas,
  PeblEvaluator,
  TsPeblRuntime,
  clearParsedAstCache,
  getParsedAstCacheSize,
  parsePebl,
  parsePeblCached,
  pList,
  toNumber,
  toStringVal,
} from '../index.js';

async function runPebl(
  code: string,
  opts?: { yieldBudgetMs?: number; abortSignal?: AbortSignal; renderer?: HeadlessRenderer },
) {
  const vfs = new MemoryFS();
  const renderer = opts?.renderer ?? new HeadlessRenderer();
  const audio = new HeadlessAudioBackend();
  const events = new EventController({ autoReplyForTests: true, abortSignal: opts?.abortSignal });
  const ev = new PeblEvaluator({
    vfs,
    renderer,
    audio,
    events,
    seed: 123,
    yieldBudgetMs: opts?.yieldBudgetMs,
    abortSignal: opts?.abortSignal,
  });
  ev.loadProgram(parsePebl(code, 'test.pbl'));
  const res = await ev.runStart([pList([])]);
  return { ev, res, win: ev.getMainWindow(), output: ev.getCapturedOutput() };
}

describe('RAII Widget Detachment (O(1) Tracking & Edge Cases)', () => {
  it('detaches unreturned helper widgets and keeps returned or global-saved widgets', async () => {
    const { win } = await runPebl(`
define TransientHelper(win, font) {
  a <- MakeLabel("TransientA", font)
  b <- Rectangle(10, 10, 20, 20, MakeColor("red"), 1)
  AddObject(a, win)
  AddObject(b, win)
  return(1)
}
define ReturningHelper(win, font) {
  kept <- MakeLabel("Returned", font)
  AddObject(kept, win)
  return(kept)
}
define GlobalSavingHelper(win, font) {
  lbl <- MakeLabel("SavedGlobal", font)
  AddObject(lbl, win)
  gSaved <- lbl
  return(1)
}
define Start(p) {
  gWin <- MakeWindow("black")
  gFont <- MakeFont("DejaVuSans.ttf", 0, 18, MakeColor("white"), MakeColor("black"), 1)
  TransientHelper(gWin, gFont)
  gRet <- ReturningHelper(gWin, gFont)
  GlobalSavingHelper(gWin, gFont)
}
`);
    assert.ok(win);
    const texts = win.children.map((c) => toStringVal(c.getProperty('TEXT'))).sort();
    assert.deepStrictEqual(texts, ['Returned', 'SavedGlobal']);
  });

  it('keeps widgets stored in list, nested list, and custom object alive until container is overwritten', async () => {
    const { ev, win } = await runPebl(`
define MakeInList(win, font) {
  w <- MakeLabel("InList", font)
  AddObject(w, win)
  return([w])
}
define MakeInNestedList(win, font) {
  w <- MakeLabel("InNested", font)
  AddObject(w, win)
  return([[w]])
}
define MakeInCustomObj(win, font) {
  o <- MakeCustomObject("holder")
  w <- MakeLabel("InObj", font)
  AddObject(w, win)
  o.child <- w
  return(o)
}
define MakeInObjNestedList(win, font) {
  o <- MakeCustomObject("holder2")
  w <- MakeLabel("InObjList", font)
  AddObject(w, win)
  o.items <- [w]
  return(o)
}
define Start(p) {
  gWin <- MakeWindow("black")
  gFont <- MakeFont("DejaVuSans.ttf", 0, 18, MakeColor("white"), MakeColor("black"), 1)
  gL <- MakeInList(gWin, gFont)
  gN <- MakeInNestedList(gWin, gFont)
  gO <- MakeInCustomObj(gWin, gFont)
  gO2 <- MakeInObjNestedList(gWin, gFont)

  # Shared reference: overwriting gDrop must NOT detach widget still held in gKeep
  wShared <- MakeLabel("Shared", gFont)
  AddObject(wShared, gWin)
  gKeep <- [wShared]
  gDrop <- [wShared]
  gDrop <- 0

  # Verify all 5 are attached before overwriting containers
  gAliveBefore <- 1
  if(GetParent(First(gL)) == 0) { gAliveBefore <- 0 }
  if(GetParent(First(First(gN))) == 0) { gAliveBefore <- 0 }
  if(GetParent(gO.child) == 0) { gAliveBefore <- 0 }
  if(GetParent(First(gO2.items)) == 0) { gAliveBefore <- 0 }
  if(GetParent(First(gKeep)) == 0) { gAliveBefore <- 0 }

  # Overwrite containers -> each unreachable widget must detach!
  gL <- 0
  gN <- 0
  gO.child <- 0
  gO2 <- 0
}
`);
    assert.strictEqual(toNumber(ev.getGlobal('gAliveBefore')), 1);
    assert.ok(win);
    const texts = win.children.map((c) => toStringVal(c.getProperty('TEXT')));
    assert.deepStrictEqual(texts, ['Shared']);
  });

  it('tracks widgets added via PushOnEnd and SetElement into pre-existing empty/nested lists', async () => {
    const { ev, win } = await runPebl(`
define PushIntoSublist(sub, win, font) {
  w <- MakeLabel("PushedNested", font)
  AddObject(w, win)
  PushOnEnd(sub, w)
  return(1)
}
define SetIntoSublist(sub, win, font) {
  w <- MakeLabel("SetElemNested", font)
  AddObject(w, win)
  SetElement(sub, 2, w)
  return(1)
}
define PushIntoLocalListOnly() {
  localItems <- []
  w <- MakeLabel("LocalLeaked", gFont)
  AddObject(w, gWin)
  PushOnEnd(localItems, w)
  return(1)
}
define Start(p) {
  gWin <- MakeWindow("black")
  gFont <- MakeFont("DejaVuSans.ttf", 0, 18, MakeColor("white"), MakeColor("black"), 1)

  # 3-level deep pre-existing empty nested list mutated later via PushOnEnd
  leaf <- []
  mid <- [leaf]
  gTop <- [mid]
  PushIntoSublist(leaf, gWin, gFont)

  # Pre-existing scalar nested list mutated later via SetElement
  row <- [10, 20]
  gTable <- [row]
  SetIntoSublist(row, gWin, gFont)

  # Local-only list mutated inside 0-arg helper MUST detach on helper exit
  PushIntoLocalListOnly()

  # Test superset invalidation: Append snapshots gArr, then PushOnEnd mutates gArr, then gArr <- snap
  w1 <- MakeLabel("Keep1", gFont)
  w2 <- MakeLabel("Keep2", gFont)
  w3 <- MakeLabel("Drop3", gFont)
  AddObject(w1, gWin)
  AddObject(w2, gWin)
  AddObject(w3, gWin)
  gArr <- [w1]
  snap <- Append(gArr, w2)
  PushOnEnd(gArr, w3)
  # Clear local w3 so gArr is its sole owner before replacing gArr with snap
  w3 <- 0
  gArr <- snap
  w1 <- 0
  w2 <- 0
  snap <- 0

  # Verify PushedNested and SetElemNested are still attached
  gCheck1 <- GetParent(First(First(First(gTop)))) != 0
  gCheck2 <- GetParent(Second(First(gTable))) != 0
}
`);
    assert.strictEqual(toNumber(ev.getGlobal('gCheck1')), 1);
    assert.strictEqual(toNumber(ev.getGlobal('gCheck2')), 1);
    assert.ok(win);
    const texts = win.children.map((c) => toStringVal(c.getProperty('TEXT'))).sort();
    assert.deepStrictEqual(texts, ['Keep1', 'Keep2', 'PushedNested', 'SetElemNested']);
  });

  it('handles cyclic custom objects and cyclic lists without infinite recursion', async () => {
    const { ev, win } = await runPebl(`
define MakeTransientCyclicObj(win, font) {
  a <- MakeCustomObject("A")
  b <- MakeCustomObject("B")
  a.other <- b
  b.other <- a
  w <- MakeLabel("TransientCycleObj", font)
  AddObject(w, win)
  a.w <- w
  return(1)
}
define MakeEscapedCyclicObj(win, font) {
  a <- MakeCustomObject("EA")
  a.self <- a
  w <- MakeLabel("EscapedCycleObj", font)
  AddObject(w, win)
  a.w <- w
  return(a)
}
define MakeTransientCyclicList(win, font) {
  xs <- []
  PushOnEnd(xs, xs)
  w <- MakeLabel("TransientCycleList", font)
  AddObject(w, win)
  PushOnEnd(xs, w)
  return(1)
}
define MakeEscapedCyclicList(win, font) {
  xs <- []
  PushOnEnd(xs, xs)
  w <- MakeLabel("EscapedCycleList", font)
  AddObject(w, win)
  PushOnEnd(xs, w)
  return(xs)
}
define Start(p) {
  gWin <- MakeWindow("black")
  gFont <- MakeFont("DejaVuSans.ttf", 0, 18, MakeColor("white"), MakeColor("black"), 1)
  MakeTransientCyclicObj(gWin, gFont)
  MakeTransientCyclicList(gWin, gFont)
  gCycObj <- MakeEscapedCyclicObj(gWin, gFont)
  gCycList <- MakeEscapedCyclicList(gWin, gFont)
  gBeforeOverwrite <- GetParent(gCycObj.w) != 0 and GetParent(Second(gCycList)) != 0
  # Trigger another transient cycle while escaped cycles exist in globals
  MakeTransientCyclicObj(gWin, gFont)
  # Now overwrite escaped cyclic object -> its widget must detach cleanly!
  gCycObj <- 0
}
`);
    assert.strictEqual(toNumber(ev.getGlobal('gBeforeOverwrite')), 1);
    assert.ok(win);
    const texts = win.children.map((c) => toStringVal(c.getProperty('TEXT')));
    assert.deepStrictEqual(texts, ['EscapedCycleList']);
  });

  it('preserves unbaked canvas children (including via sibling escape) and detaches baked canvas locals', async () => {
    class BakingHeadlessRenderer extends HeadlessRenderer {
      drawToCanvas(widget: import('../index.js').PWidget): void {
        const target = widget instanceof PCanvas ? widget : widget.parentWidget;
        if (target instanceof PCanvas) target.baked = true;
      }
    }
    const { ev, win } = await runPebl(`
define MakeSiblingEscapedUnbakedCanvas(win) {
  canv <- MakeCanvas(100, 100, MakeColor("black"))
  c1 <- Circle(20, 20, 10, MakeColor("red"), 1)
  c2 <- Circle(60, 60, 10, MakeColor("blue"), 1)
  AddObject(c1, canv)
  AddObject(c2, canv)
  AddObject(canv, win)
  # Returning c1 protects ancestor canv, which being unbaked also protects sibling c2!
  return(c1)
}
define MakeBakedCanvas(win) {
  canv <- MakeCanvas(100, 100, MakeColor("black"))
  c <- Circle(50, 50, 10, MakeColor("green"), 1)
  AddObject(c, canv)
  AddObject(canv, win)
  Draw(canv)
  return(canv)
}
define Start(p) {
  gWin <- MakeWindow("black")
  gC1 <- MakeSiblingEscapedUnbakedCanvas(gWin)
  gBaked <- MakeBakedCanvas(gWin)
}
`,
      { renderer: new BakingHeadlessRenderer() },
    );
    assert.ok(win);
    assert.strictEqual(win.children.length, 2);
    const unbakedCanvas = win.children[0];
    const bakedCanvas = win.children[1];
    assert.ok(unbakedCanvas instanceof PCanvas);
    assert.ok(bakedCanvas instanceof PCanvas);
    assert.strictEqual(unbakedCanvas.children.length, 2);
    assert.strictEqual(bakedCanvas.baked, true);
    assert.strictEqual(bakedCanvas.children.length, 0);
    assert.notStrictEqual(ev.getGlobal('gC1').kind, 'undef');
  });

  it('tracks custom widget properties attached even on non-container objects like PColor', async () => {
    const { win } = await runPebl(`
define AttachSecretToColor(col, win, font) {
  w <- MakeLabel("OnColor", font)
  AddObject(w, win)
  col.secret <- w
  return(1)
}
define Start(p) {
  gWin <- MakeWindow("black")
  gFont <- MakeFont("DejaVuSans.ttf", 0, 18, MakeColor("white"), MakeColor("black"), 1)
  col <- MakeColor("red")
  gBox <- Rectangle(50, 50, 40, 40, col, 1)
  AddObject(gBox, gWin)
  col <- 0
  AttachSecretToColor(gBox.color, gWin, gFont)
}
`);
    assert.ok(win);
    const labels = win.children.filter((c) => c.objectType === 'label');
    assert.strictEqual(labels.length, 1);
    assert.strictEqual(toStringVal(labels[0].getProperty('TEXT')), 'OnColor');
  });

  it('propagates list object metadata through Shuffle, Sort, Merge, SubList, Repeat, Rotate, Transpose', async () => {
    const { win } = await runPebl(`
define BuildTransformed(win, font) {
  w1 <- MakeLabel("W1", font)
  w2 <- MakeLabel("W2", font)
  AddObject(w1, win)
  AddObject(w2, win)
  a <- Shuffle([w1])
  b <- Rotate([w2], 1)
  m <- Merge(a, b)
  s <- SubList(m, 1, 2)
  t <- Transpose([s])
  return(t)
}
define Start(p) {
  gWin <- MakeWindow("black")
  gFont <- MakeFont("DejaVuSans.ttf", 0, 18, MakeColor("white"), MakeColor("black"), 1)
  gTrans <- BuildTransformed(gWin, gFont)
}
`);
    assert.ok(win);
    const texts = win.children.map((c) => toStringVal(c.getProperty('TEXT'))).sort();
    assert.deepStrictEqual(texts, ['W1', 'W2']);
  });
});

describe('Time-Budgeted MessageChannel Yielding', () => {
  it('yields during short loops executing heavy builtins so timers/events are never starved', async () => {
    let ticks = 0;
    const timer = setInterval(() => {
      ticks++;
    }, 4);
    try {
      const { ev } = await runPebl(
        `
define Start(p) {
  base <- Sequence(1, 500, 1)
  acc <- 0
  loop(i, 600) {
    a <- Sort(Shuffle(base))
    acc <- acc + First(a)
  }
  gAcc <- acc
}
`,
        { yieldBudgetMs: 4 },
      );
      assert.strictEqual(toNumber(ev.getGlobal('gAcc')), 600);
      assert.ok(ticks >= 2, `Expected event-loop timer ticks during heavy builtin loop, got ${ticks}`);
    } finally {
      clearInterval(timer);
    }
  });

  it('executes the browser MessageChannel yield path cleanly and closes ports without hanging', async () => {
    const origSetImmediate = (globalThis as { setImmediate?: unknown }).setImmediate;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks++;
    }, 3);
    try {
      // Force MessageChannel codepath (as in Chrome/Safari/Firefox where setImmediate is undefined)
      (globalThis as { setImmediate?: unknown }).setImmediate = undefined;
      const { ev, res } = await runPebl(
        `
define Start(p) {
  base <- Sequence(1, 300, 1)
  s <- 0
  loop(i, 400) {
    a <- Sort(Shuffle(base))
    s <- s + First(a)
  }
  gSum <- s
}
`,
        { yieldBudgetMs: 3 },
      );
      assert.strictEqual(res.exitCode, 0);
      assert.strictEqual(toNumber(ev.getGlobal('gSum')), 400);
      assert.ok(ticks >= 1, `Expected timer ticks during MessageChannel yields, got ${ticks}`);
      ev.dispose();
    } finally {
      (globalThis as { setImmediate?: unknown }).setImmediate = origSetImmediate;
      clearInterval(timer);
    }
  });

  it('does not keep the Node event loop alive after MessageChannel yielding even without dispose()', () => {
    const repoRoot = path.resolve(process.cwd());
    const loaderPath = path.join(repoRoot, 'scripts', 'ts-loader.mjs');
    const engineEntry = path.join(repoRoot, 'packages', 'engine', 'src', 'index.ts');
    const script = `
      globalThis.setImmediate = undefined;
      const { PeblEvaluator, MemoryFS, HeadlessRenderer, HeadlessAudioBackend, EventController, parsePebl, pList } = await import(${JSON.stringify(engineEntry)});
      const ev = new PeblEvaluator({
        vfs: new MemoryFS(),
        renderer: new HeadlessRenderer(),
        audio: new HeadlessAudioBackend(),
        events: new EventController({ autoReplyForTests: true }),
        yieldBudgetMs: 2,
      });
      ev.loadProgram(parsePebl('define Start(p) { b <- Sequence(1, 300, 1)\\n loop(i, 120) { a <- Sort(Shuffle(b)) } }', 'mc.pbl'));
      await ev.runStart([pList([])]);
      // Intentionally do NOT call ev.dispose() or process.exit()!
      console.log('EXITED_CLEANLY');
    `;
    const out = execFileSync(process.execPath, ['--import', loaderPath, '--input-type=module', '-e', script], {
      timeout: 5000,
      encoding: 'utf8',
    });
    assert.ok(out.includes('EXITED_CLEANLY'));
  });

  it('aborts promptly mid-loop when AbortSignal fires', async () => {
    const ac = new AbortController();
    const t0 = performance.now();
    const timer = setTimeout(() => ac.abort(), 15);
    try {
      const { res } = await runPebl(
        `
define Start(p) {
  i <- 0
  while(i < 2000000) {
    i <- i + 1
  }
}
`,
        { yieldBudgetMs: 4, abortSignal: ac.signal },
      );
      const elapsed = performance.now() - t0;
      assert.strictEqual(res.exitCode, 130);
      assert.strictEqual(res.exitMessage, 'aborted');
      assert.ok(elapsed < 1000, `Expected prompt abort, took ${elapsed.toFixed(1)}ms`);
    } finally {
      clearTimeout(timer);
    }
  });
});

describe('Cached pebl-lib ASTs (Bounded LRU & Invalidation)', () => {
  it('reuses identical ProgramNode AST when source is unchanged and invalidates when source changes', async () => {
    clearParsedAstCache();
    assert.strictEqual(getParsedAstCacheSize(), 0);

    const libV1 = `define LibVal() { return(111) }`;
    const libV2 = `define LibVal() { return(222) }`;

    const ast1 = parsePeblCached(libV1, 'CustomLib.pbl');
    const ast2 = parsePeblCached(libV1, 'CustomLib.pbl');
    assert.strictEqual(ast1, ast2);
    assert.strictEqual(getParsedAstCacheSize(), 1);

    const ast3 = parsePeblCached(libV2, 'CustomLib.pbl');
    assert.notStrictEqual(ast3, ast1);
    assert.strictEqual(getParsedAstCacheSize(), 1);

    // Verify TsPeblRuntime executes updated library source immediately without stale cache
    const rt = new TsPeblRuntime();
    const entry = `define Start(p) { Print(LibVal()) }`;
    const r1 = await rt.run({
      entryScript: 'app.pbl',
      entrySource: entry,
      libraries: [{ name: 'CustomLib.pbl', source: libV1 }],
      headless: true,
      autoReplyForTests: true,
    });
    assert.strictEqual(r1.output.trim(), '111');

    const r2 = await rt.run({
      entryScript: 'app.pbl',
      entrySource: entry,
      libraries: [{ name: 'CustomLib.pbl', source: libV2 }],
      headless: true,
      autoReplyForTests: true,
    });
    assert.strictEqual(r2.output.trim(), '222');
  });

  it('enforces bounded LRU size (max 64) while keeping hot libraries cached', () => {
    clearParsedAstCache();
    const hotLibs = Array.from({ length: 8 }, (_, i) => ({
      name: `hot-${i}.pbl`,
      source: `define Hot${i}() { return(${i}) }`,
    }));
    const origHotAsts = hotLibs.map((l) => parsePeblCached(l.source, l.name));

    for (let i = 0; i < 80; i++) {
      parsePeblCached(`define Cold${i}() { return(${i}) }`, `cold-${i}.pbl`);
      // Periodically touch hot libraries (like TsPeblRuntime.run does on every launch)
      if (i % 10 === 0) {
        for (const l of hotLibs) {
          parsePeblCached(l.source, l.name);
        }
      }
    }

    assert.ok(getParsedAstCacheSize() <= 64, `Cache size ${getParsedAstCacheSize()} exceeded 64`);
    // All 8 hot libraries must still be exact cached hits!
    for (let i = 0; i < hotLibs.length; i++) {
      assert.strictEqual(parsePeblCached(hotLibs[i].source, hotLibs[i].name), origHotAsts[i]);
    }
  });

  it('never caches syntax errors and separates library vs entry keys with identical filenames', async () => {
    clearParsedAstCache();
    assert.throws(() => parsePeblCached('define Broken( { ', 'broken.pbl'));
    assert.strictEqual(getParsedAstCacheSize(), 0);

    const rt = new TsPeblRuntime();
    const res = await rt.run({
      entryScript: 'shared.pbl',
      entrySource: `define Start(p) { Print(HelperFn()) }`,
      libraries: [{ name: 'shared.pbl', source: `define HelperFn() { return("from-lib") }` }],
      headless: true,
      autoReplyForTests: true,
    });
    assert.strictEqual(res.error, undefined);
    assert.strictEqual(res.output.trim(), 'from-lib');
  });
});
