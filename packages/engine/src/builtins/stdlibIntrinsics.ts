import { PCanvas, PWidget, resolveColorByName } from '../objects/peblObjects.js';
import {
  PEBL_UNDEF,
  PeblRuntimeError,
  isNumber,
  pFloat,
  pInt,
  pList,
  pNum,
  pObj,
  pStr,
  peblAdd,
  peblDiv,
  peblEquals,
  peblMul,
  toBool,
  toStringVal,
  type PeblValue,
} from '../runtime/value.js';
import type { BuiltinMeta } from './types.js';

const P_ZERO: PeblValue = pInt(0);
const P_ONE: PeblValue = pInt(1);
const PEBL_NORMAL_DENOM = Math.sqrt(2 * 3.1415967);
const PEBL_NORMAL_MAX_SQ = Math.pow(1 / PEBL_NORMAL_DENOM, 2);

function stdlib(
  name: string,
  minArgs: number,
  maxArgs: number,
  signature: string,
  doc: string,
  fn: BuiltinMeta['fn'],
): BuiltinMeta {
  return {
    name,
    namespace: 'PEBLStdlib',
    category: 'Stdlib Intrinsics',
    minArgs,
    maxArgs,
    status: 'implemented',
    signature,
    doc,
    fn,
  };
}

function flattenInto(items: PeblValue[], out: PeblValue[], depth = 0): void {
  if (depth < 512) {
    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      if (el.kind === 'list') {
        flattenInto(el.items, out, depth + 1);
      } else {
        out.push(el);
      }
    }
    return;
  }
  // Iterative fallback for deeply nested lists to avoid call stack overflow
  const stack: Array<{ items: PeblValue[]; idx: number }> = [{ items, idx: 0 }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.idx >= top.items.length) {
      stack.pop();
      continue;
    }
    const el = top.items[top.idx++];
    if (el.kind === 'list') {
      stack.push({ items: el.items, idx: 0 });
    } else {
      out.push(el);
    }
  }
}

function replaceCharValue(word: PeblValue, charVal: PeblValue, replVal: PeblValue): PeblValue {
  if (charVal.kind === 'list') {
    let out = word;
    const chars = charVal.items;
    for (let i = 0; i < chars.length; i++) {
      out = replaceCharValue(out, chars[i], replVal);
    }
    return out;
  }
  if (word.kind !== 'string') {
    throw new PeblRuntimeError('First argument of function[SplitString(<string>,<string>)] is not a string');
  }
  if (charVal.kind !== 'string') {
    throw new PeblRuntimeError('Second argument of function[SplitString(<string>,<string>)] is not a string');
  }
  const src = word.value;
  if (src.length === 0) return word;
  const needle = charVal.value;
  const repl = toStringVal(replVal);
  if (needle.length === 0) {
    return pStr(Array.from(src).join(repl));
  }
  if (src.indexOf(needle) === -1) return word;
  return pStr(src.split(needle).join(repl));
}

export const STDLIB_INTRINSICS: BuiltinMeta[] = [
  stdlib(
    'SAMPLEN',
    2,
    2,
    'SampleN(list, number)',
    'Native O(N) equivalent of Design.pbl SampleN preserving exact SeedRNG Fisher-Yates draws.',
    (args, ctx) => {
      const list = args[0] ?? PEBL_UNDEF;
      const numVal = args[1] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('First argument of function [SampleN(<list>,<number>)] is not a list.');
      }
      if (!isNumber(numVal)) {
        throw new PeblRuntimeError(
          `Second argument of function [SampleN(<list>,<number>)] is not an number:${toStringVal(numVal)}`,
        );
      }
      const src = list.items;
      const len = src.length;
      if (len === 0) return pList([]);

      const returnNum = Number.isFinite(numVal.value)
        ? Math.floor(Math.min(Math.max(0, numVal.value), len))
        : 0;

      // Match Design.pbl ChooseN: Shuffle(Sequence(1, len, 1))
      const idx = new Int32Array(len);
      for (let i = 0; i < len; i++) idx[i] = i;
      for (let i = len - 1; i > 0; i--) {
        const j = Math.floor(ctx.rng.next() * (i + 1));
        const tmp = idx[i];
        idx[i] = idx[j];
        idx[j] = tmp;
      }

      if (returnNum <= 0) return pList([]);

      // Match Design.pbl SubSet(list, indexes): keep chosen items in original list order in O(N)
      const chosen = new Uint8Array(len);
      for (let i = 0; i < returnNum; i++) {
        chosen[idx[i]] = 1;
      }
      const out = new Array<PeblValue>(returnNum);
      let k = 0;
      for (let i = 0; i < len; i++) {
        if (chosen[i]) out[k++] = src[i];
      }

      // Match Design.pbl SampleN: final Shuffle on chosen items
      for (let i = returnNum - 1; i > 0; i--) {
        const j = Math.floor(ctx.rng.next() * (i + 1));
        const tmp = out[i];
        out[i] = out[j];
        out[j] = tmp;
      }
      return pList(out);
    },
  ),

  stdlib(
    'SAMPLENWITHREPLACEMENT',
    2,
    2,
    'SampleNWithReplacement(list, number)',
    'Native O(N) equivalent of Design.pbl SampleNWithReplacement preserving exact SeedRNG draws.',
    (args, ctx) => {
      const list = args[0] ?? PEBL_UNDEF;
      const numVal = args[1] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('First argument of function [SampleN(<list>,<number>)] is not a list.');
      }
      if (!isNumber(numVal)) {
        throw new PeblRuntimeError('First argument of function [SampleN(<list>,<number>)] is not an number.');
      }
      const count =
        Number.isFinite(numVal.value) && numVal.value >= 1 - 1e-11
          ? Math.floor(numVal.value + 1e-11)
          : 0;
      if (count <= 0) return pList([]);

      const src = list.items;
      const srcLen = src.length;
      if (srcLen === 0) {
        throw new PeblRuntimeError('Element 1 of second argument in ExtractListItems is out of bounds.');
      }
      const out = new Array<PeblValue>(count);
      for (let i = 0; i < count; i++) {
        out[i] = src[Math.floor(ctx.rng.next() * srcLen)];
      }
      return pList(out);
    },
  ),

  stdlib(
    'EXTRACTLISTITEMS',
    2,
    2,
    'ExtractListItems(list, items)',
    'Native O(M) equivalent of Design.pbl ExtractListItems.',
    (args) => {
      const list = args[0] ?? PEBL_UNDEF;
      const items = args[1] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('First argument of function [ExtractListItems(<list>,<list>)] is not a list.');
      }
      if (items.kind !== 'list') {
        throw new PeblRuntimeError('Second argument of function [ExtractListItems(<list>,<list>)] is not a list.');
      }
      const src = list.items;
      const srcLen = src.length;
      const idxItems = items.items;
      const outLen = idxItems.length;
      const out = new Array<PeblValue>(outLen);
      for (let i = 0; i < outLen; i++) {
        const idxVal = idxItems[i];
        if (idxVal.kind === 'int') {
          const v = idxVal.value;
          if (v < 1 || v > srcLen) {
            throw new PeblRuntimeError(
              `Element ${i + 1} of second argument in ExtractListItems is out of bounds.`,
            );
          }
          out[i] = src[v - 1];
        } else if (idxVal.kind === 'float') {
          const v = idxVal.value;
          if (!Number.isFinite(v) || v < 1 - 1e-11 || v > srcLen + 1e-11) {
            throw new PeblRuntimeError(
              `Element ${i + 1} of second argument in ExtractListItems is out of bounds.`,
            );
          }
          const pos = Math.trunc(v) - 1;
          out[i] = pos >= 0 && pos < srcLen ? src[pos] : PEBL_UNDEF;
        } else {
          throw new PeblRuntimeError(
            `Element ${i + 1} of second argument in ExtractListItems is not a number.`,
          );
        }
      }
      return pList(out);
    },
  ),

  stdlib(
    'MATCH',
    2,
    2,
    'Match(list, item)',
    'Native O(N) equivalent of Math.pbl Match.',
    (args) => {
      const list = args[0] ?? PEBL_UNDEF;
      const item = args[1] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('First argument of [Match(list,item)] must be a list.');
      }
      const src = list.items;
      const len = src.length;
      const out = new Array<PeblValue>(len);
      if (item.kind === 'string') {
        const target = item.value;
        for (let i = 0; i < len; i++) {
          const el = src[i];
          out[i] = el.kind === 'string' && el.value === target ? P_ONE : P_ZERO;
        }
      } else if (item.kind === 'int') {
        const target = item.value;
        for (let i = 0; i < len; i++) {
          const el = src[i];
          if (el.kind === 'int') {
            out[i] = el.value === target ? P_ONE : P_ZERO;
          } else if (el.kind === 'float') {
            out[i] = Math.abs(el.value - target) < 1e-11 ? P_ONE : P_ZERO;
          } else {
            out[i] = P_ZERO;
          }
        }
      } else {
        for (let i = 0; i < len; i++) {
          out[i] = peblEquals(item, src[i]) ? P_ONE : P_ZERO;
        }
      }
      return pList(out);
    },
  ),

  stdlib(
    'FILTER',
    2,
    2,
    'Filter(list, match)',
    'Native O(N) equivalent of Math.pbl Filter.',
    (args) => {
      const list = args[0] ?? PEBL_UNDEF;
      const match = args[1] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('First argument of [Filter(list,match)] must be a list.');
      }
      if (match.kind !== 'list') {
        throw new PeblRuntimeError('Second argument of [Filter(list,match)] must be a list.');
      }
      const src = list.items;
      const mask = match.items;
      const len = src.length;
      if (len !== mask.length) {
        throw new PeblRuntimeError('List and match list much be of equal length in Filter(<list>,<match>)');
      }
      const out: PeblValue[] = [];
      for (let i = 0; i < len; i++) {
        if (toBool(mask[i])) {
          out.push(src[i]);
        }
      }
      return pList(out);
    },
  ),

  stdlib(
    'FLATTEN',
    1,
    1,
    'Flatten(list)',
    'Native O(N) equivalent of Design.pbl Flatten.',
    (args) => {
      const list = args[0] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('First Argument of Flatten(<list>) must be a list.');
      }
      const out: PeblValue[] = [];
      flattenInto(list.items, out);
      return pList(out);
    },
  ),

  stdlib(
    'SUM',
    1,
    1,
    'Sum(list)',
    'Native O(N) equivalent of Math.pbl Sum.',
    (args) => {
      const list = args[0] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('Argument of function [Sum(<list>)] is not a list');
      }
      const src = list.items;
      const len = src.length;
      let sum = 0;
      let isFloatSum = false;
      for (let i = 0; i < len; i++) {
        const el = src[i];
        if (el.kind === 'int') {
          sum += el.value;
        } else if (el.kind === 'float') {
          sum += el.value;
          isFloatSum = true;
        } else {
          let acc: PeblValue = isFloatSum ? pFloat(sum) : pInt(sum);
          for (let j = i; j < len; j++) {
            acc = peblAdd(acc, src[j]);
          }
          return acc;
        }
      }
      return isFloatSum ? pFloat(sum) : pInt(sum);
    },
  ),

  stdlib(
    'MEAN',
    1,
    1,
    'Mean(list)',
    'Native O(N) equivalent of Math.pbl Mean.',
    (args) => {
      const list = args[0] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('Argument of function [Mean(<list>)] is not a list');
      }
      const src = list.items;
      const len = src.length;
      if (len === 0) return pFloat(0);
      let sum = 0;
      let isFloatSum = false;
      for (let i = 0; i < len; i++) {
        const el = src[i];
        if (el.kind === 'int') {
          sum += el.value;
        } else if (el.kind === 'float') {
          sum += el.value;
          isFloatSum = true;
        } else {
          let acc: PeblValue = isFloatSum ? pFloat(sum) : pInt(sum);
          for (let j = i; j < len; j++) {
            acc = peblAdd(acc, src[j]);
          }
          return peblDiv(acc, pInt(len));
        }
      }
      return pFloat(sum / len);
    },
  ),

  stdlib(
    'STDDEV',
    1,
    1,
    'StdDev(list)',
    'Native O(N) equivalent of Math.pbl StdDev (population standard deviation).',
    (args) => {
      const list = args[0] ?? PEBL_UNDEF;
      if (list.kind !== 'list') {
        throw new PeblRuntimeError('Argument of function [StdDev(<list>)] is not a list');
      }
      const src = list.items;
      const n = src.length;
      if (n === 0) return pFloat(0);
      let sumX = 0.0;
      let sumXX = 0.0;
      for (let i = 0; i < n; i++) {
        const el = src[i];
        if (el.kind === 'int' || el.kind === 'float') {
          const v = el.value;
          sumX += v;
          sumXX += v * v;
        } else {
          let accX: PeblValue = pFloat(sumX);
          let accXX: PeblValue = pFloat(sumXX);
          const oneFloat = pFloat(1.0);
          for (let j = i; j < n; j++) {
            const x = src[j];
            accX = peblAdd(accX, x);
            accXX = peblAdd(accXX, peblMul(peblMul(oneFloat, x), x));
          }
          const diff =
            (accXX.kind === 'int' || accXX.kind === 'float' ? n * accXX.value : 0) -
            (accX.kind === 'int' || accX.kind === 'float' ? accX.value * accX.value : 0);
          const sq = Math.sqrt(diff);
          return pFloat((Number.isFinite(sq) ? sq : 0) / n);
        }
      }
      const sq = Math.sqrt(n * sumXX - sumX * sumX);
      return pFloat((Number.isFinite(sq) ? sq : 0) / n);
    },
  ),

  stdlib(
    'REPLACECHAR',
    3,
    3,
    'ReplaceChar(word, char, char2)',
    'Native O(N) equivalent of Utility.pbl ReplaceChar (supports string or list of match strings).',
    (args) => {
      const word = args[0] ?? PEBL_UNDEF;
      const charVal = args[1] ?? PEBL_UNDEF;
      const replVal = args[2] ?? PEBL_UNDEF;
      return replaceCharValue(word, charVal, replVal);
    },
  ),

  stdlib(
    'LOOKUP',
    3,
    3,
    'Lookup(key, keylist, database)',
    'Native O(N) zero-Transpose equivalent of Utility.pbl Lookup.',
    (args) => {
      const key = args[0] ?? PEBL_UNDEF;
      const keylist = args[1] ?? PEBL_UNDEF;
      const database = args[2] ?? PEBL_UNDEF;
      const kLen = keylist.kind === 'list' ? keylist.items.length : 0;
      const dLen = database.kind === 'list' ? database.items.length : 0;
      if (kLen !== dLen) {
        throw new PeblRuntimeError('In Function Lookup, keylist and database must be the same length');
      }
      const ks = keylist.kind === 'list' ? keylist.items : [keylist];
      const ds = database.kind === 'list' ? database.items : [database];
      const len = ks.length;
      if (key.kind === 'string') {
        const target = key.value;
        for (let i = 0; i < len; i++) {
          const el = ks[i];
          if (el.kind === 'string' && el.value === target) {
            return ds[i] ?? PEBL_UNDEF;
          }
        }
      } else if (key.kind === 'int') {
        const target = key.value;
        for (let i = 0; i < len; i++) {
          const el = ks[i];
          if (
            (el.kind === 'int' && el.value === target) ||
            (el.kind === 'float' && Math.abs(el.value - target) < 1e-11)
          ) {
            return ds[i] ?? PEBL_UNDEF;
          }
        }
      } else {
        for (let i = 0; i < len; i++) {
          if (peblEquals(key, ks[i])) {
            return ds[i] ?? PEBL_UNDEF;
          }
        }
      }
      return pList([]);
    },
  ),

  stdlib(
    'MAKEGABOR',
    7,
    7,
    'MakeGabor(size, win, freq, sd, angle, phase, bglev)',
    'Native pixel-exact equivalent of Graphics.pbl MakeGabor.',
    (args) => {
      const sizeVal = args[0] ?? PEBL_UNDEF;
      const winVal = args[1] ?? PEBL_UNDEF;
      const freqVal = args[2] ?? PEBL_UNDEF;
      const sdVal = args[3] ?? PEBL_UNDEF;
      const angleVal = args[4] ?? PEBL_UNDEF;
      const phaseVal = args[5] ?? PEBL_UNDEF;
      const bglevVal = args[6] ?? PEBL_UNDEF;

      if (sizeVal.kind !== 'int') {
        throw new PeblRuntimeError(
          'In MakeGabor(<size>,<freq>,<sd>,<angle>,<phase>,<bglev>); <size>  must be an integer',
        );
      }
      if (!isNumber(freqVal)) {
        throw new PeblRuntimeError(
          'In MakeGabor(<size>,<freq>,<sd>,<angle>,<phase>,<bglev>); <freq>  must be an number',
        );
      }
      if (!isNumber(sdVal)) {
        throw new PeblRuntimeError(
          'In MakeGabor(<size>,<freq>,<sd>,<angle>,<phase>,<bglev>); <sd>  must be an number',
        );
      }
      if (!isNumber(angleVal)) {
        throw new PeblRuntimeError(
          'In MakeGabor(<size>,<freq>,<sd>,<angle>,<phase>,<bglev>); <angle>  must be an number',
        );
      }
      if (!isNumber(phaseVal)) {
        throw new PeblRuntimeError(
          'In MakeGabor(<size>,<freq>,<sd>,<angle>,<phase>,<bglev>); <phase>  must be an number',
        );
      }
      if (bglevVal.kind !== 'int' || bglevVal.value > 255 || bglevVal.value < 0) {
        throw new PeblRuntimeError(
          'In MakeGabor(<size>,<freq>,<sd>,<angle>,<phase>,<bglev>); <bglev>  must be an integer between 0 and 255.',
        );
      }

      const sz = sizeVal.value;
      const freq = freqVal.value;
      const sd = sdVal.value;
      const angle = angleVal.value;
      const phase = phaseVal.value;
      const bglev = bglevVal.value;

      const bgCol = resolveColorByName('grey50');
      const canvas = new PCanvas(sz, sz, bgCol);
      const center = sz / 2;
      if (winVal.kind === 'object' && winVal.obj instanceof PWidget) {
        winVal.obj.addChild(canvas);
      }
      canvas.setProperty('X', pNum(center));
      canvas.setProperty('Y', pNum(center));

      if (sz > 0) {
        const ctheta = Math.cos(-angle);
        const stheta = Math.sin(-angle);
        const gauss = new Float64Array(sz);
        const yTerm = new Float64Array(sz);
        for (let k = 0; k < sz; k++) {
          const z = sd === 0 ? 0 : (k - center) / sd;
          gauss[k] = Math.exp(-(z * z) / 2) / PEBL_NORMAL_DENOM;
          yTerm[k] = ((k / sz) * freq - center) * ctheta;
        }
        const pixels = canvas.pixels;
        const w = Math.round(canvas.width);
        const h = Math.round(canvas.height);
        for (let i = 0; i < sz && i < w; i++) {
          const x = (i / sz) * freq - center;
          const negXStheta = -x * stheta;
          const gi = gauss[i];
          for (let j = 0; j < sz && j < h; j++) {
            const newy = negXStheta + yTerm[j];
            const leva = (Math.cos(newy * 6.283185 + phase) + 1) / 2;
            let levb = (gi * gauss[j]) / PEBL_NORMAL_MAX_SQ;
            if (levb < 0.01 + 1e-11) levb = 0;
            const lev = Math.max(0, Math.min(255, Math.round(leva * levb * 255 + (1 - levb) * bglev)));
            const idx = (j * w + i) * 4;
            pixels[idx] = lev;
            pixels[idx + 1] = lev;
            pixels[idx + 2] = lev;
            pixels[idx + 3] = 255;
          }
        }
        canvas.dirty = true;
      }

      return pObj(canvas);
    },
  ),
];

export const STDLIB_INTRINSIC_MAP = new Map<string, BuiltinMeta>(
  STDLIB_INTRINSICS.map((entry) => [entry.name.toUpperCase(), entry]),
);
