import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  BUILTIN_MAP,
  BUILTIN_REGISTRY,
  EventController,
  HeadlessAudioBackend,
  HeadlessRenderer,
  MemoryFS,
  PCanvas,
  PEBL_UNDEF,
  PeblEvaluator,
  STDLIB_INTRINSICS,
  STDLIB_INTRINSIC_MAP,
  TsPeblRuntime,
  makeCustomObject,
  pFloat,
  pInt,
  pList,
  pObj,
  pStr,
  parsePebl,
  peblEquals,
  type PeblValue,
  type VirtualFS,
  type WrittenFile,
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

function loadAutoloadLibraries() {
  const root = findRepoRoot();
  const manifestPath = path.join(root, 'apps/web/public/pebl/pebl-lib-manifest.json');
  const libDir = path.join(root, 'apps/web/public/pebl/pebl-lib');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { autoload: string[] };
  return manifest.autoload.map((name) => {
    const source = fs.readFileSync(path.join(libDir, name), 'utf8');
    return { name, source, ast: parsePebl(source, name) };
  });
}

const AUTOLOAD_LIBS = loadAutoloadLibraries();

function makeEvaluator(isStdLib: boolean, seed = 12345, vfs: VirtualFS = new MemoryFS()): PeblEvaluator {
  const ev = new PeblEvaluator({
    vfs,
    renderer: new HeadlessRenderer(),
    audio: new HeadlessAudioBackend(),
    events: new EventController({ autoReplyForTests: true }),
    seed,
  });
  for (const lib of AUTOLOAD_LIBS) {
    ev.loadProgram(lib.ast, true, isStdLib);
  }
  return ev;
}

function naiveRemoveDuplicates(items: PeblValue[]): PeblValue[] {
  const out: PeblValue[] = [];
  for (const item of items) {
    if (!out.some((x) => peblEquals(x, item))) out.push(item);
  }
  return out;
}

function assertStrictPeblValueEqual(actual: PeblValue, expected: PeblValue, context: string): void {
  assert.equal(actual.kind, expected.kind, `${context}: kind mismatch (${actual.kind} vs ${expected.kind})`);
  switch (actual.kind) {
    case 'int':
      assert.equal(actual.value, (expected as { kind: 'int'; value: number }).value, `${context}: int mismatch`);
      break;
    case 'float': {
      const exp = (expected as { kind: 'float'; value: number }).value;
      if (Number.isNaN(exp)) {
        assert.ok(Number.isNaN(actual.value), `${context}: expected NaN`);
      } else {
        assert.ok(
          Math.abs(actual.value - exp) <= 1e-12 || Object.is(actual.value, exp),
          `${context}: float mismatch (${actual.value} vs ${exp})`,
        );
      }
      break;
    }
    case 'string':
      assert.equal(actual.value, (expected as { kind: 'string'; value: string }).value, `${context}: string mismatch`);
      break;
    case 'undef':
      break;
    case 'object':
      assert.equal(actual.obj.id, (expected as { kind: 'object'; obj: { id: number } }).obj.id, `${context}: obj id mismatch`);
      break;
    case 'list': {
      const expItems = (expected as { kind: 'list'; items: PeblValue[] }).items;
      assert.equal(actual.items.length, expItems.length, `${context}: list length mismatch`);
      for (let i = 0; i < actual.items.length; i++) {
        assertStrictPeblValueEqual(actual.items[i], expItems[i], `${context}[${i}]`);
      }
      break;
    }
  }
}

async function assertIntrinsicParity(
  fnName: string,
  args: PeblValue[],
  label: string,
  seed = 12345,
): Promise<{ interp: PeblValue; native: PeblValue }> {
  const evInterp = makeEvaluator(false, seed);
  const evNative = makeEvaluator(true, seed);
  const loc = { file: '<parity>', line: 1, column: 1 };
  try {
    const interp = await evInterp.invokeFunction(fnName, args, loc);
    const native = await evNative.invokeFunction(fnName, args, loc);
    assertStrictPeblValueEqual(native, interp, `${fnName}(${label})`);
    // Verify post-call RNG state is also identical
    const rngInterp = await evInterp.invokeFunction('Random', [], loc);
    const rngNative = await evNative.invokeFunction('Random', [], loc);
    assertStrictPeblValueEqual(rngNative, rngInterp, `${fnName}(${label}) post-RNG`);
    return { interp, native };
  } finally {
    evInterp.dispose();
    evNative.dispose();
  }
}

async function assertBothThrow(fnName: string, args: PeblValue[], label: string): Promise<void> {
  const evInterp = makeEvaluator(false);
  const evNative = makeEvaluator(true);
  const loc = { file: '<parity-err>', line: 1, column: 1 };
  let interpErr: Error | null = null;
  let nativeErr: Error | null = null;
  try {
    await evInterp.invokeFunction(fnName, args, loc);
  } catch (e) {
    interpErr = e as Error;
  }
  try {
    await evNative.invokeFunction(fnName, args, loc);
  } catch (e) {
    nativeErr = e as Error;
  } finally {
    evInterp.dispose();
    evNative.dispose();
  }
  assert.ok(interpErr, `${fnName}(${label}): expected interpreted version to throw`);
  assert.ok(nativeErr, `${fnName}(${label}): expected native intrinsic to throw`);
}

describe('Engine Builtins: RemoveDuplicates O(N) & RepeatList Stack-Safe', () => {
  it('RemoveDuplicates matches naive peblEquals across ints, floats near 1e-11, large floats, strings, objects, undef, and nested lists', () => {
    const rd = BUILTIN_MAP.get('REMOVEDUPLICATES')!.fn;
    const dummyCtx = {} as never;
    const objA = pObj(makeCustomObject('A'));
    const objB = pObj(makeCustomObject('B'));

    const cases: Array<[string, PeblValue[]]> = [
      ['empty', []],
      ['single', [pInt(42)]],
      ['duplicate ints', [pInt(3), pInt(1), pInt(2), pInt(1), pInt(3), pInt(0), pInt(-5), pInt(0)]],
      ['int then near-eps float', [pInt(1), pFloat(1 + 5e-12), pFloat(1 + 2e-11), pInt(1)]],
      ['near-eps float then int', [pFloat(1 + 5e-12), pInt(1), pFloat(1 - 6e-12), pInt(1)]],
      ['two floats straddling int within 6e-12 each', [pFloat(1 + 6e-12), pFloat(1 - 6e-12), pInt(1)]],
      ['boundary around 65536', [pInt(65536), pFloat(65536 - 7.275957614183426e-12), pFloat(65536 + 1.4551915228366852e-11)]],
      ['boundary reversed around 65536', [pFloat(65536 - 7.275957614183426e-12), pInt(65536)]],
      ['large numbers > 65538', [pInt(100000), pFloat(100000.0), pFloat(100000.5), pFloat(100000.5), pInt(-200000), pFloat(-200000)]],
      ['non-finite floats', [pFloat(Number.NaN), pFloat(Number.NaN), { kind: 'float', value: Number.POSITIVE_INFINITY }, { kind: 'float', value: Number.POSITIVE_INFINITY }]],
      ['strings', [pStr('a'), pStr('b'), pStr('a'), pStr('A'), pStr(''), pStr('')]],
      ['objects & undef', [objA, objB, objA, PEBL_UNDEF, PEBL_UNDEF, objB]],
      ['nested lists with float eps', [
        pList([pInt(1), pStr('x')]),
        pList([pFloat(1 + 5e-12), pStr('x')]),
        pList([pInt(1), pStr('y')]),
        pList([]),
        pList([]),
      ]],
      ['heterogeneous mix', [
        pInt(1),
        pStr('1'),
        pFloat(1.0),
        pList([pInt(1)]),
        objA,
        PEBL_UNDEF,
        pStr('1'),
        pFloat(1 + 3e-12),
        pList([pFloat(1.0)]),
        objA,
        PEBL_UNDEF,
      ]],
    ];

    for (const [label, items] of cases) {
      const actual = rd([pList(items)], dummyCtx) as PeblValue;
      const expected = pList(naiveRemoveDuplicates(items));
      assertStrictPeblValueEqual(actual, expected, `RemoveDuplicates[${label}]`);
    }

    // Non-list scalar input
    const scalarRes = rd([pInt(7)], dummyCtx) as PeblValue;
    assertStrictPeblValueEqual(scalarRes, pList([pInt(7)]), 'RemoveDuplicates[scalar]');

    // Large scale correctness (10k ints with 50% duplicates)
    const big = Array.from({ length: 10000 }, (_, i) => pInt(i % 5000));
    const bigRes = rd([pList(big)], dummyCtx) as PeblValue;
    assert.equal(bigRes.kind, 'list');
    assert.equal(bigRes.items.length, 5000);
    assert.deepEqual((bigRes.items[0] as { value: number }).value, 0);
    assert.deepEqual((bigRes.items[4999] as { value: number }).value, 4999);
  });

  it('RepeatList handles 150,000+ element source lists without stack overflow', () => {
    const rl = BUILTIN_MAP.get('REPEATLIST')!.fn;
    const dummyCtx = {} as never;

    assertStrictPeblValueEqual(
      rl([pList([pInt(1), pInt(2)]), pInt(3)], dummyCtx) as PeblValue,
      pList([pInt(1), pInt(2), pInt(1), pInt(2), pInt(1), pInt(2)]),
      'RepeatList normal',
    );
    assertStrictPeblValueEqual(rl([pList([pInt(1)]), pInt(0)], dummyCtx) as PeblValue, pList([]), 'RepeatList count=0');
    assertStrictPeblValueEqual(rl([pList([]), pInt(5)], dummyCtx) as PeblValue, pList([]), 'RepeatList empty');

    // Previously crashed with RangeError: Maximum call stack size exceeded!
    const huge = pList(Array.from({ length: 150000 }, (_, i) => pInt(i + 1)));
    const repeated = rl([huge, pInt(2)], dummyCtx) as PeblValue;
    assert.equal(repeated.kind, 'list');
    assert.equal(repeated.items.length, 300000);
    assert.equal((repeated.items[0] as { value: number }).value, 1);
    assert.equal((repeated.items[149999] as { value: number }).value, 150000);
    assert.equal((repeated.items[150000] as { value: number }).value, 1);
    assert.equal((repeated.items[299999] as { value: number }).value, 150000);
  });
});

describe('Native Stdlib Intrinsics: Exact Parity & User Override Semantics', () => {
  it('keeps STDLIB_INTRINSICS separate from BUILTIN_REGISTRY to preserve upstream builtin parity', () => {
    const builtinNames = new Set(BUILTIN_REGISTRY.map((b) => b.name.toUpperCase()));
    assert.equal(STDLIB_INTRINSICS.length, 12);
    for (const entry of STDLIB_INTRINSICS) {
      assert.equal(builtinNames.has(entry.name.toUpperCase()), false, `${entry.name} must not pollute BUILTIN_REGISTRY`);
      assert.ok(STDLIB_INTRINSIC_MAP.has(entry.name.toUpperCase()));
    }
  });

  it('verifies 100% parity for SampleN and SampleNWithReplacement including exact SeedRNG determinism', async () => {
    const list10 = pList(Array.from({ length: 10 }, (_, i) => pStr(`item_${i}`)));
    for (const seed of [1, 42, 99999]) {
      await assertIntrinsicParity('SampleN', [list10, pInt(5)], `n=5,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleN', [list10, pInt(0)], `n=0,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleN', [list10, pInt(-3)], `n=-3,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleN', [list10, pInt(20)], `n=20,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleN', [list10, pFloat(3.7)], `n=3.7,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleN', [pList([]), pInt(3)], `empty,seed=${seed}`, seed);

      await assertIntrinsicParity('SampleNWithReplacement', [list10, pInt(15)], `n=15,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleNWithReplacement', [list10, pInt(0)], `n=0,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleNWithReplacement', [list10, pInt(-2)], `n=-2,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleNWithReplacement', [list10, pFloat(4.8)], `n=4.8,seed=${seed}`, seed);
      await assertIntrinsicParity('SampleNWithReplacement', [pList([]), pInt(0)], `empty-0,seed=${seed}`, seed);
    }
    await assertBothThrow('SampleN', [pInt(1), pInt(2)], 'non-list');
    await assertBothThrow('SampleN', [list10, pStr('x')], 'non-number');
    await assertBothThrow('SampleNWithReplacement', [pStr('nope'), pInt(2)], 'non-list');
    await assertBothThrow('SampleNWithReplacement', [list10, pStr('x')], 'non-number');
    await assertBothThrow('SampleNWithReplacement', [pList([]), pInt(1)], 'empty-nonzero');
  });

  it('verifies 100% parity for ExtractListItems, Match, Filter, Flatten, Lookup', async () => {
    const src = pList([pStr('a'), pInt(2), pFloat(3.5), pList([pInt(9)]), pStr('a')]);
    await assertIntrinsicParity('ExtractListItems', [src, pList([pInt(5), pInt(1), pInt(1), pFloat(2.9)])], 'mixed');
    await assertIntrinsicParity('ExtractListItems', [src, pList([])], 'empty-idx');
    await assertBothThrow('ExtractListItems', [pInt(1), pList([pInt(1)])], 'bad-list');
    await assertBothThrow('ExtractListItems', [src, pInt(1)], 'bad-idx-list');
    await assertBothThrow('ExtractListItems', [src, pList([pInt(0)])], 'oob-low');
    await assertBothThrow('ExtractListItems', [src, pList([pInt(6)])], 'oob-high');
    await assertBothThrow('ExtractListItems', [src, pList([pStr('1')])], 'non-num-idx');

    await assertIntrinsicParity('Match', [src, pStr('a')], 'string');
    await assertIntrinsicParity('Match', [pList([pInt(1), pFloat(1 + 5e-12), pFloat(1.1), pStr('1')]), pInt(1)], 'int-eps');
    await assertIntrinsicParity('Match', [src, pList([pInt(9)])], 'nested-list');
    await assertIntrinsicParity('Match', [pList([]), pInt(1)], 'empty');
    await assertBothThrow('Match', [pStr('notalist'), pInt(1)], 'non-list');

    await assertIntrinsicParity('Filter', [src, pList([pInt(1), pInt(0), pStr('true'), pStr('F'), pStr('')])], 'mixed-mask');
    await assertIntrinsicParity('Filter', [pList([]), pList([])], 'empty');
    await assertBothThrow('Filter', [pInt(1), pList([])], 'bad-list');
    await assertBothThrow('Filter', [pList([]), pInt(1)], 'bad-mask');
    await assertBothThrow('Filter', [pList([pInt(1)]), pList([])], 'length-mismatch');

    const nested = pList([pInt(1), pList([pInt(2), pList([pInt(3), pList([])])]), pList([]), pStr('z')]);
    await assertIntrinsicParity('Flatten', [nested], 'nested');
    await assertIntrinsicParity('Flatten', [pList([])], 'empty');
    await assertIntrinsicParity('Flatten', [pList([pInt(1), pInt(2)])], 'flat');
    await assertBothThrow('Flatten', [pInt(42)], 'non-list');

    // Deeply nested list (600 levels) must not stack overflow in native Flatten
    let deep: PeblValue = pInt(99);
    for (let i = 0; i < 600; i++) deep = pList([deep]);
    const evN = makeEvaluator(true);
    const flatDeep = await evN.invokeFunction('Flatten', [deep], { file: '<t>', line: 1, column: 1 });
    assertStrictPeblValueEqual(flatDeep, pList([pInt(99)]), 'Flatten deep 600');
    evN.dispose();

    const keys = pList([pStr('k1'), pInt(2), pStr('k1'), pList([pInt(7)])]);
    const vals = pList([pStr('first'), pStr('two'), pStr('second'), pStr('nested')]);
    await assertIntrinsicParity('Lookup', [pStr('k1'), keys, vals], 'first-match');
    await assertIntrinsicParity('Lookup', [pFloat(2 + 5e-12), keys, vals], 'float-eps');
    await assertIntrinsicParity('Lookup', [pList([pInt(7)]), keys, vals], 'list-key');
    await assertIntrinsicParity('Lookup', [pStr('missing'), keys, vals], 'not-found');
    await assertIntrinsicParity('Lookup', [pStr('a'), pStr('a'), pStr('b')], 'non-list-equal-len-0');
    await assertBothThrow('Lookup', [pStr('k1'), keys, pList([pInt(1)])], 'len-mismatch');
  });

  it('verifies 100% parity for Sum, Mean, StdDev, and ReplaceChar', async () => {
    const intList = pList([pInt(1), pInt(2), pInt(3), pInt(4), pInt(5)]);
    const floatList = pList([pFloat(1.5), pFloat(2.25), pFloat(-0.75), pInt(4)]);
    const constFloatList = pList([pFloat(0.3), pFloat(0.3), pFloat(0.3)]);
    const mixedStrList = pList([pInt(1), pStr('a'), pInt(2)]);

    for (const fn of ['Sum', 'Mean', 'StdDev']) {
      await assertIntrinsicParity(fn, [pList([])], 'empty');
      await assertIntrinsicParity(fn, [pList([pInt(7)])], 'single');
      await assertIntrinsicParity(fn, [intList], 'ints');
      await assertIntrinsicParity(fn, [floatList], 'floats');
      await assertIntrinsicParity(fn, [constFloatList], 'const-floats');
      await assertIntrinsicParity(fn, [mixedStrList], 'mixed-str');
      await assertBothThrow(fn, [pInt(5)], 'non-list');
    }

    // ReplaceChar comprehensive parity
    await assertIntrinsicParity('ReplaceChar', [pStr('a,b,c,'), pStr(','), pStr(';')], 'single-char');
    await assertIntrinsicParity('ReplaceChar', [pStr('ab_cd_ab_ab'), pStr('ab'), pStr('xy')], 'multi-char');
    await assertIntrinsicParity('ReplaceChar', [pStr('aaa'), pStr('aa'), pStr('X')], 'overlap');
    await assertIntrinsicParity('ReplaceChar', [pStr('hello'), pStr('zz'), pStr('Y')], 'no-match');
    await assertIntrinsicParity('ReplaceChar', [pStr(''), pStr(','), pStr(';')], 'empty-word');
    await assertIntrinsicParity('ReplaceChar', [pStr('abc'), pStr(''), pStr('-')], 'empty-needle');
    await assertIntrinsicParity('ReplaceChar', [pStr('a,b;c:d'), pList([pStr(','), pStr(';'), pStr(':')]), pStr('_')], 'char-list');
    await assertIntrinsicParity('ReplaceChar', [pStr('a,b;c'), pList([pList([pStr(',')]), pStr(';')]), pStr('_')], 'nested-list');
    await assertIntrinsicParity('ReplaceChar', [pStr('a-b'), pStr('-'), pStr('$&$$$1')], 'dollar-literal');
    await assertIntrinsicParity('ReplaceChar', [pStr('a-b'), pStr('-'), pInt(0)], 'non-string-repl');
    await assertBothThrow('ReplaceChar', [pInt(123), pStr('1'), pStr('2')], 'non-string-word');
    await assertBothThrow('ReplaceChar', [pStr('123'), pInt(1), pStr('2')], 'non-string-char');
  });

  it('verifies byte-for-byte pixel parity for MakeGabor against Graphics.pbl', async () => {
    const configs: Array<[number, number, number, number, number, number]> = [
      [32, 4, 8, 0.5, 0, 128],
      [48, 6, 12, 1.23, 1.57, 0],
      [40, 2.5, 10, -0.7, 3.14, 255],
      [24, 3, 0, 0.2, 0.1, 64],
      [0, 4, 8, 0, 0, 128],
    ];

    for (const [size, freq, sd, angle, phase, bglev] of configs) {
      const code = `
        define Start(p) {
          gWin <- MakeWindow("black")
          gPatch <- MakeGabor(${size}, gWin, ${freq}, ${sd}, ${angle}, ${phase}, ${bglev})
          return 1
        }
      `;
      const ast = parsePebl(code, 'gabor_test.pbl');
      const evInterp = makeEvaluator(false);
      const evNative = makeEvaluator(true);
      evInterp.loadProgram(ast, true, false);
      evNative.loadProgram(ast, true, false);

      await evInterp.runStart([pList([])]);
      await evNative.runStart([pList([])]);

      const patchInterp = evInterp.getGlobal('gPatch');
      const patchNative = evNative.getGlobal('gPatch');
      assert.equal(patchInterp.kind, 'object');
      assert.equal(patchNative.kind, 'object');
      assert.ok(patchInterp.obj instanceof PCanvas);
      assert.ok(patchNative.obj instanceof PCanvas);

      assert.equal(patchNative.obj.width, patchInterp.obj.width, `size=${size} width`);
      assert.equal(patchNative.obj.height, patchInterp.obj.height, `size=${size} height`);
      assert.equal(patchNative.obj.x, patchInterp.obj.x, `size=${size} x`);
      assert.equal(patchNative.obj.y, patchInterp.obj.y, `size=${size} y`);
      assert.equal(patchNative.obj.parentWidget !== null, patchInterp.obj.parentWidget !== null, `size=${size} attached`);
      assert.equal(
        Buffer.compare(Buffer.from(patchNative.obj.pixels), Buffer.from(patchInterp.obj.pixels)),
        0,
        `size=${size},freq=${freq},sd=${sd},angle=${angle},phase=${phase},bg=${bglev}: pixel mismatch!`,
      );

      evInterp.dispose();
      evNative.dispose();
    }

    // Error validation parity
    const evWin = makeEvaluator(true);
    const win = await evWin.invokeFunction('MakeWindow', [pStr('black')], { file: '<t>', line: 1, column: 1 });
    evWin.dispose();
    await assertBothThrow('MakeGabor', [pFloat(32.5), win, pInt(4), pInt(8), pInt(0), pInt(0), pInt(128)], 'non-int-size');
    await assertBothThrow('MakeGabor', [pInt(32), win, pStr('f'), pInt(8), pInt(0), pInt(0), pInt(128)], 'non-num-freq');
    await assertBothThrow('MakeGabor', [pInt(32), win, pInt(4), pInt(8), pInt(0), pInt(0), pInt(256)], 'bglev-high');
    await assertBothThrow('MakeGabor', [pInt(32), win, pInt(4), pInt(8), pInt(0), pInt(0), pInt(-1)], 'bglev-low');
  });

  it('allows user scripts to override stdlib intrinsics and does not expose intrinsics when pebl-lib is not loaded', async () => {
    // 1. User override via TsPeblRuntime
    const rt = new TsPeblRuntime();
    const res = await rt.run({
      entryScript: 'override.pbl',
      entrySource: `
        define Sum(x) {
          return 9999
        }
        define Match(lst, item) {
          return ["custom-match"]
        }
        define Start(p) {
          Print(Sum([1, 2, 3]))
          Print(Mean([10, 20, 30]))
          Print(First(Match([1, 2], 1)))
        }
      `,
      libraries: AUTOLOAD_LIBS.map((l) => ({ name: l.name, source: l.source })),
      headless: true,
    });
    assert.equal(res.exitCode, 0);
    assert.deepEqual(res.output.trim().split('\n'), ['9999', '20', 'custom-match']);

    // 2. Without pebl-lib loaded, Sum must remain undefined
    const evNoLib = new PeblEvaluator({
      vfs: new MemoryFS(),
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    evNoLib.loadProgram(parsePebl('define Start(p) { return Sum([1, 2]) }', 'nolib.pbl'), true, false);
    await assert.rejects(() => evNoLib.runStart([pList([])]), /Function \[Sum\] is not defined/);
    evNoLib.dispose();
  });
});

describe('VirtualFS: Buffered FilePrint Auto-Flush & Fast Stream Readers', () => {
  it('buffers FilePrint/FilePrint_ with automatic flush on read, exists, listing, copy, append, and getWrittenFiles without FileClose', async () => {
    let onWriteCount = 0;
    let lastWrittenContent = '';
    const vfs = new MemoryFS({
      onWrite: (_p, content) => {
        onWriteCount++;
        lastWrittenContent = content;
      },
    });
    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });

    const code = `
      define Start(p) {
        s <- FileOpenOverwrite("data/log.csv")
        FilePrint(s, "header")
        FilePrint_(s, "row1,")
        FilePrint(s, "ok")
        # Immediate mid-run read WITHOUT FileClose!
        gRead1 <- FileReadText("data/log.csv")
        # Open for reading WITHOUT FileClose!
        r <- FileOpenRead("data/log.csv")
        gLine1 <- FileReadLine(r)
        gLine2 <- FileReadLine(r)
        # Continue writing to the same unclosed stream!
        FilePrint(s, "row2,done")
        gExists <- FileExists("data/log.csv")
        gListing <- GetDirectoryListing("data")
        CopyFile("data/log.csv", "data/copy.csv")
        gCopy <- FileReadText("data/copy.csv")
        # Write one more line and intentionally NEVER call FileClose(s)!
        FilePrint(s, "row3,unclosed")
      }
    `;
    ev.loadProgram(parsePebl(code, 'vfs_flush.pbl'), true, false);
    await ev.runStart([pList([])]);

    assert.equal((ev.getGlobal('gRead1') as { value: string }).value, 'header\nrow1,ok\n');
    assert.equal((ev.getGlobal('gLine1') as { value: string }).value, 'header');
    assert.equal((ev.getGlobal('gLine2') as { value: string }).value, 'row1,ok');
    assert.equal((ev.getGlobal('gExists') as { value: number }).value, 1);
    assert.equal((ev.getGlobal('gCopy') as { value: string }).value, 'header\nrow1,ok\nrow2,done\n');

    // Crash-recovery / getWrittenFiles must flush row3 even without FileClose!
    const written = vfs.getWrittenFiles();
    const logFile = written.find((f) => f.path === 'data/log.csv');
    assert.ok(logFile);
    assert.equal(logFile.content, 'header\nrow1,ok\nrow2,done\nrow3,unclosed\n');
    assert.equal(lastWrittenContent, 'header\nrow1,ok\nrow2,done\nrow3,unclosed\n');
    assert.ok(onWriteCount <= 6, `Expected batched onWrite calls, got ${onWriteCount}`);
    ev.dispose();
  });

  it('invokes onWrite only on open + close across 1,000 FilePrint lines and handles DeleteFile / overwrite cleanly', async () => {
    let onWriteCount = 0;
    const vfs = new MemoryFS({
      onWrite: () => {
        onWriteCount++;
      },
    });
    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    ev.loadProgram(
      parsePebl(
        `
        define Start(p) {
          s <- FileOpenWrite("data/bulk.csv")
          i <- 1
          while (i <= 1000) {
            FilePrint(s, "row_" + i)
            i <- i + 1
          }
          FileClose(s)
        }
      `,
        'bulk.pbl',
      ),
      true,
      false,
    );
    await ev.runStart([pList([])]);
    assert.equal(onWriteCount, 2, `Expected exactly 2 onWrite calls (open + close), got ${onWriteCount}`);
    const lines = vfs.readText('data/bulk.csv').trim().split('\n');
    assert.equal(lines.length, 1000);
    assert.equal(lines[0], 'row_1');
    assert.equal(lines[999], 'row_1000');

    // DeleteFile on dirty unclosed stream must NOT resurrect file on getWrittenFiles()
    const ev2 = new PeblEvaluator({
      vfs: new MemoryFS(),
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    ev2.loadProgram(
      parsePebl(
        `
        define Start(p) {
          s <- FileOpenOverwrite("tmp.txt")
          FilePrint(s, "ghost")
          DeleteFile("tmp.txt")
          # Overwrite test: open s1, write, then overwrite with s2
          s1 <- FileOpenOverwrite("ov.txt")
          FilePrint(s1, "old_content")
          s2 <- FileOpenOverwrite("ov.txt")
          FilePrint(s2, "new_content")
        }
      `,
        'del_ov.pbl',
      ),
      true,
      false,
    );
    await ev2.runStart([pList([])]);
    const written2 = (ev2 as any).ctx.vfs.getWrittenFiles() as WrittenFile[];
    assert.equal(written2.find((f) => f.path === 'tmp.txt'), undefined);
    assert.equal(written2.find((f) => f.path === 'ov.txt')?.content, 'new_content\n');
    ev.dispose();
    ev2.dispose();
  });

  it('flushes unclosed streams when TsPeblRuntime exits via ExitQuietly or SignalFatalError', async () => {
    const rt1 = new TsPeblRuntime();
    const r1 = await rt1.run({
      entryScript: 'exit_quietly.pbl',
      entrySource: `
        define Start(p) {
          s <- FileOpenWrite("data/partial.csv")
          FilePrint(s, "a,b")
          FilePrint(s, "1,2")
          ExitQuietly("early")
        }
      `,
      headless: true,
    });
    assert.equal(r1.writtenFiles.find((f) => f.path === 'data/partial.csv')?.content, 'a,b\n1,2\n');

    const rt2 = new TsPeblRuntime();
    const r2 = await rt2.run({
      entryScript: 'fatal_flush.pbl',
      entrySource: `
        define Start(p) {
          s <- FileOpenWrite("data/crash.csv")
          FilePrint(s, "saved_before_crash")
          SignalFatalError("boom")
        }
      `,
      headless: true,
    });
    assert.equal(r2.exitCode, 1);
    assert.equal(r2.writtenFiles.find((f) => f.path === 'data/crash.csv')?.content, 'saved_before_crash\n');
  });

  it('falls back cleanly on a custom VirtualFS without optional pending-flush hooks', async () => {
    const files = new Map<string, string>();
    const minimalVfs: VirtualFS = {
      exists: (p) => files.has(p),
      isDirectory: () => false,
      readText: (p) => files.get(p) ?? '',
      readBinary: () => null,
      writeText: (p, c) => { files.set(p, c); },
      appendText: (p, c) => { files.set(p, (files.get(p) ?? '') + c); },
      deleteFile: (p) => files.delete(p),
      copyFile: () => false,
      mkdir: () => {},
      listDirectory: () => [],
      getWrittenFiles: () => Array.from(files.entries()).map(([p, content]) => ({ path: p, content, updatedAt: 0 })),
    };
    const ev = new PeblEvaluator({
      vfs: minimalVfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    ev.loadProgram(
      parsePebl(
        `
        define Start(p) {
          s <- FileOpenOverwrite("x.txt")
          FilePrint(s, "hello")
          FilePrint_(s, "world")
        }
      `,
        'min_vfs.pbl',
      ),
      true,
      false,
    );
    await ev.runStart([pList([])]);
    assert.equal(files.get('x.txt'), 'hello\nworld');
    ev.dispose();
  });

  it('FileReadLine and FileReadWord handle LF, CRLF, CR, empty lines, EOF, and Unicode whitespace identically', async () => {
    const vfs = new MemoryFS();
    vfs.preloadText('lf.txt', 'alpha\nbeta\n\ngamma');
    vfs.preloadText('crlf.txt', 'one\r\ntwo\r\n\r\nthree\r\n');
    vfs.preloadText('mixed.txt', 'a\r\nb\nc\rd\r\re');
    vfs.preloadText('words.txt', '  hello\t\nworld\r\n\u00a0foo\u3000bar   ');
    vfs.preloadText('interleave.txt', 'first second\r\nthird line\nZ');

    const ev = new PeblEvaluator({
      vfs,
      renderer: new HeadlessRenderer(),
      audio: new HeadlessAudioBackend(),
      events: new EventController({ autoReplyForTests: true }),
    });
    const code = `
      define ReadAllLines(path) {
        s <- FileOpenRead(path)
        out <- []
        while (not EndOfFile(s)) {
          PushOnEnd(out, FileReadLine(s))
        }
        PushOnEnd(out, FileReadLine(s))
        return out
      }
      define ReadAllWords(path) {
        s <- FileOpenRead(path)
        out <- []
        while (not EndOfFile(s)) {
          w <- FileReadWord(s)
          if (StringLength(w) > 0) {
            PushOnEnd(out, w)
          }
        }
        return out
      }
      define Start(p) {
        gLf <- ReadAllLines("lf.txt")
        gCrlf <- ReadAllLines("crlf.txt")
        gMixed <- ReadAllLines("mixed.txt")
        gWords <- ReadAllWords("words.txt")

        s <- FileOpenRead("interleave.txt")
        gW1 <- FileReadWord(s)
        gRest1 <- FileReadLine(s)
        gLine2 <- FileReadLine(s)
        gChar <- FileReadCharacter(s)
        gEof <- EndOfFile(s)
      }
    `;
    ev.loadProgram(parsePebl(code, 'readers.pbl'), true, false);
    await ev.runStart([pList([])]);

    const toStrArr = (v: PeblValue) => (v.kind === 'list' ? v.items.map((x) => (x as { value: string }).value) : []);
    assert.deepEqual(toStrArr(ev.getGlobal('gLf')), ['alpha', 'beta', '', 'gamma', '']);
    assert.deepEqual(toStrArr(ev.getGlobal('gCrlf')), ['one', 'two', '', 'three', '']);
    assert.deepEqual(toStrArr(ev.getGlobal('gMixed')), ['a', 'b', 'c', 'd', '', 'e', '']);
    assert.deepEqual(toStrArr(ev.getGlobal('gWords')), ['hello', 'world', 'foo', 'bar']);
    assert.equal((ev.getGlobal('gW1') as { value: string }).value, 'first');
    assert.equal((ev.getGlobal('gRest1') as { value: string }).value, ' second');
    assert.equal((ev.getGlobal('gLine2') as { value: string }).value, 'third line');
    assert.equal((ev.getGlobal('gChar') as { value: string }).value, 'Z');
    assert.equal((ev.getGlobal('gEof') as { value: number }).value, 1);
    ev.dispose();
  });
});
