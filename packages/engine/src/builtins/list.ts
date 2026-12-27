import {
  PEBL_UNDEF,
  pBool,
  pInt,
  pList,
  pListAppend,
  pListMerge,
  pListPreserveMeta,
  pListPush,
  pListRepeat,
  pListScalar,
  pListSetElement,
  pNum,
  pStr,
  peblCompare,
  peblEquals,
  toInt,
  toNumber,
  toStringVal,
  type PeblValue,
} from '../runtime/value.js';
import type { BuiltinMeta } from './types.js';

function listItems(v: PeblValue | undefined): PeblValue[] {
  if (!v) return [];
  return v.kind === 'list' ? v.items : [v];
}

function l(
  name: string,
  minArgs: number,
  maxArgs: number,
  signature: string,
  doc: string,
  fn: BuiltinMeta['fn'],
): BuiltinMeta {
  return { name, namespace: 'PEBLList', category: 'Lists', minArgs, maxArgs, status: 'implemented', signature, doc, fn };
}

export const LIST_BUILTINS: BuiltinMeta[] = [
  l('SHUFFLE', 1, 1, 'Shuffle(list)', 'Returns a randomly shuffled copy of list (Fisher-Yates).', ([v], ctx) => {
    const arr = [...listItems(v)];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(ctx.rng.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return pListPreserveMeta(arr, v, true);
  }),
  l('REPEAT', 2, 2, 'Repeat(val, n)', 'Returns a list containing val repeated n times.', ([val, n]) =>
    pListRepeat(val, toInt(n)),
  ),
  l('REPEATLIST', 2, 2, 'RepeatList(list, n)', 'Repeats elements of list n times in sequence.', ([v, n]) => {
    const src = listItems(v);
    const count = Math.max(0, toInt(n));
    const srcLen = src.length;
    if (srcLen === 0 || count === 0) return pList([]);
    const out = new Array<PeblValue>(srcLen * count);
    let offset = 0;
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < srcLen; j++) {
        out[offset++] = src[j];
      }
    }
    return pListPreserveMeta(out, v, count >= 1);
  }),
  l('SEQUENCE', 3, 3, 'Sequence(start, end, step)', 'Generates numeric sequence from start to end by step.', ([s, e, st]) => {
    const start = toNumber(s);
    const end = toNumber(e);
    const step = toNumber(st);
    const out: PeblValue[] = [];
    if (step === 0) return pListScalar([pNum(start)]);
    const isAllInt = s.kind === 'int' && e.kind === 'int' && st.kind === 'int';
    if (step > 0) {
      for (let x = start; x <= end + 1e-10; x += step) {
        out.push(isAllInt ? pInt(Math.round(x)) : pNum(Math.round(x * 1e10) / 1e10));
      }
    } else {
      for (let x = start; x >= end - 1e-10; x += step) {
        out.push(isAllInt ? pInt(Math.round(x)) : pNum(Math.round(x * 1e10) / 1e10));
      }
    }
    return pListScalar(out);
  }),
  l('DESIGNFULLCOUNTERBALANCE', 2, 2, 'DesignFullCounterbalance(list1, list2)', 'Cartesian product preserving nested pairs [a, b] matching upstream PEBL.', ([a, b]) => {
    const la = listItems(a);
    const lb = listItems(b);
    const out: PeblValue[] = [];
    for (const ia of la) {
      for (const ib of lb) {
        out.push(pList([ia, ib]));
      }
    }
    return pList(out);
  }),
  l('CROSSFACTORWITHOUTDUPLICATES', 1, 1, 'CrossFactorWithoutDuplicates(list)', 'Ordered pairs [a, b] where a != b.', ([v]) => {
    const src = listItems(v);
    const out: PeblValue[] = [];
    for (let i = 0; i < src.length; i++) {
      for (let j = 0; j < src.length; j++) {
        if (i !== j) out.push(pList([src[i], src[j]]));
      }
    }
    return pList(out);
  }),
  l('ROTATE', 2, 2, 'Rotate(list, n)', 'Rotates list left by n positions.', ([v, n]) => {
    const src = listItems(v);
    if (src.length === 0) return pListScalar([]);
    const shift = ((toInt(n) % src.length) + src.length) % src.length;
    return pListPreserveMeta([...src.slice(shift), ...src.slice(0, shift)], v, true);
  }),
  l('LENGTH', 1, 1, 'Length(list)', 'Number of items in list.', ([v]) =>
    pInt(v.kind === 'list' ? v.items.length : 0),
  ),
  l('FIRST', 1, 1, 'First(list)', 'First element (index 1).', ([v]) => listItems(v)[0] ?? PEBL_UNDEF),
  l('SECOND', 1, 1, 'Second(list)', 'Second element (index 2).', ([v]) => listItems(v)[1] ?? PEBL_UNDEF),
  l('THIRD', 1, 1, 'Third(list)', 'Third element (index 3).', ([v]) => listItems(v)[2] ?? PEBL_UNDEF),
  l('FOURTH', 1, 1, 'Fourth(list)', 'Fourth element (index 4).', ([v]) => listItems(v)[3] ?? PEBL_UNDEF),
  l('FIFTH', 1, 1, 'Fifth(list)', 'Fifth element (index 5).', ([v]) => listItems(v)[4] ?? PEBL_UNDEF),
  l('LAST', 1, 1, 'Last(list)', 'Last element in list.', ([v]) => {
    const items = listItems(v);
    return items.length > 0 ? items[items.length - 1] : PEBL_UNDEF;
  }),
  l('NTH', 2, 2, 'Nth(list, idx)', 'Returns 1-indexed element at idx.', ([v, idx]) => {
    const items = listItems(v);
    const i = toInt(idx) - 1;
    return i >= 0 && i < items.length ? items[i] : PEBL_UNDEF;
  }),
  l('MERGE', 2, 2, 'Merge(list1, list2)', 'Concatenates two lists.', ([a, b]) =>
    pListMerge(a, b),
  ),
  l('LIST', 1, 1000, 'List(a, b, ...)', 'Creates a list from arguments.', (args) => pList([...args])),
  l('APPEND', 2, 2, 'Append(list, item)', 'Returns new list with item appended.', ([v, item]) =>
    pListAppend(v, item),
  ),
  l('PUSHONEND', 2, 2, 'PushOnEnd(list, item)', 'Mutates list by appending item and returns it.', ([v, item]) =>
    pListPush(v, item),
  ),
  l('SETELEMENT', 3, 3, 'SetElement(list, idx, val)', 'Sets 1-indexed element in list and returns list.', ([v, idx, val]) =>
    pListSetElement(v, toInt(idx), val),
  ),
  l('SORT', 1, 1, 'Sort(list)', 'Returns a sorted copy of list.', ([v]) => {
    const items = [...listItems(v)];
    items.sort((a, b) => peblCompare(a, b));
    return pListPreserveMeta(items, v, true);
  }),
  l('SORTBY', 2, 2, 'SortBy(list, keys)', 'Sorts list ascending according to parallel keys list.', ([v, k]) => {
    const items = listItems(v);
    const keys = listItems(k);
    const paired = items.map((item, i) => ({ item, key: keys[i] ?? pInt(0) }));
    paired.sort((a, b) => peblCompare(a.key, b.key));
    return pListPreserveMeta(paired.map((p) => p.item), v, true);
  }),
  l('ISMEMBER', 2, 2, 'IsMember(item, list)', 'Returns 1 if item is found in list, else 0.', ([item, v]) => {
    const items = listItems(v);
    return pBool(items.some((el) => peblEquals(el, item)));
  }),
  l('REMOVEDUPLICATES', 1, 1, 'RemoveDuplicates(list)', 'Returns unique elements preserving first occurrence.', ([v]) => {
    const items = listItems(v);
    const len = items.length;
    if (len <= 1) return pList(len === 1 ? [items[0]] : []);

    const out: PeblValue[] = [];
    let seenExactNums: Set<number> | null = null;
    let seenNearIntFromFloat: Set<number> | null = null;
    let smallFloatBuckets: Map<number, number | number[]> | null = null;
    let seenStrings: Set<string> | null = null;
    let seenObjIds: Set<number> | null = null;
    let seenLists: PeblValue[] | null = null;
    let seenUndef = false;

    for (let i = 0; i < len; i++) {
      const item = items[i];
      switch (item.kind) {
        case 'int': {
          const val = item.value;
          if (seenExactNums === null) {
            if (seenNearIntFromFloat !== null && seenNearIntFromFloat.has(val)) continue;
            seenExactNums = new Set<number>();
            seenExactNums.add(val);
            out.push(item);
          } else {
            if (seenExactNums.has(val)) continue;
            if (seenNearIntFromFloat !== null && seenNearIntFromFloat.has(val)) continue;
            seenExactNums.add(val);
            out.push(item);
          }
          break;
        }
        case 'float': {
          const val = item.value;
          if (!Number.isFinite(val)) {
            // peblEquals(NaN/Inf, anything) is always false (|a - b| < 1e-11 is false)
            out.push(item);
            break;
          }
          // For |val| > 65538, IEEE-754 double ULP >= 2^-36 (~1.455e-11) > 1e-11,
          // so |a - b| < 1e-11 holds iff a === b.
          if (val > 65538 || val < -65538) {
            if (seenExactNums === null) {
              seenExactNums = new Set<number>();
              seenExactNums.add(val);
              out.push(item);
            } else if (!seenExactNums.has(val)) {
              seenExactNums.add(val);
              out.push(item);
            }
            break;
          }
          const nearest = Math.round(val);
          const nearInt = Math.abs(val - nearest) < 1e-11;
          if (nearInt && seenExactNums !== null && seenExactNums.has(nearest)) {
            continue;
          }
          const bucket = Math.floor(val * 1e10);
          if (smallFloatBuckets !== null) {
            let dup = false;
            for (let b = bucket - 1; b <= bucket + 1; b++) {
              const entry = smallFloatBuckets.get(b);
              if (entry === undefined) continue;
              if (typeof entry === 'number') {
                if (Math.abs(entry - val) < 1e-11) {
                  dup = true;
                  break;
                }
              } else {
                for (let j = 0; j < entry.length; j++) {
                  if (Math.abs(entry[j] - val) < 1e-11) {
                    dup = true;
                    break;
                  }
                }
                if (dup) break;
              }
            }
            if (dup) continue;
          } else {
            smallFloatBuckets = new Map();
          }
          const existing = smallFloatBuckets.get(bucket);
          if (existing === undefined) {
            smallFloatBuckets.set(bucket, val);
          } else if (typeof existing === 'number') {
            smallFloatBuckets.set(bucket, [existing, val]);
          } else {
            existing.push(val);
          }
          if (nearInt) {
            if (seenNearIntFromFloat === null) seenNearIntFromFloat = new Set();
            seenNearIntFromFloat.add(nearest);
          }
          out.push(item);
          break;
        }
        case 'string': {
          if (seenStrings === null) {
            seenStrings = new Set<string>();
            seenStrings.add(item.value);
            out.push(item);
          } else if (!seenStrings.has(item.value)) {
            seenStrings.add(item.value);
            out.push(item);
          }
          break;
        }
        case 'object': {
          const id = item.obj.id;
          if (seenObjIds === null) {
            seenObjIds = new Set<number>();
            seenObjIds.add(id);
            out.push(item);
          } else if (!seenObjIds.has(id)) {
            seenObjIds.add(id);
            out.push(item);
          }
          break;
        }
        case 'undef': {
          if (!seenUndef) {
            seenUndef = true;
            out.push(item);
          }
          break;
        }
        case 'list': {
          if (seenLists === null) {
            seenLists = [item];
            out.push(item);
          } else {
            let dup = false;
            for (let j = 0; j < seenLists.length; j++) {
              if (peblEquals(seenLists[j], item)) {
                dup = true;
                break;
              }
            }
            if (!dup) {
              seenLists.push(item);
              out.push(item);
            }
          }
          break;
        }
      }
    }
    return pListPreserveMeta(out, v, false);
  }),
  l('MAKEMAP', 2, 2, 'MakeMap(keys, vals)', 'Creates a 2-column mapping table [[k, v], ...].', ([k, v]) => {
    const ks = listItems(k);
    const vs = listItems(v);
    const len = Math.min(ks.length, vs.length);
    return pList(Array.from({ length: len }, (_, i) => pList([ks[i], vs[i]])));
  }),
  l('TRANSPOSE', 1, 1, 'Transpose(matrix)', 'Transposes a list of equal-length lists.', ([v]) => {
    const rows = listItems(v).map((r) => listItems(r));
    if (rows.length === 0) return pListScalar([]);
    const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
    const out: PeblValue[] = [];
    for (let c = 0; c < cols; c++) {
      out.push(pList(rows.map((r) => r[c] ?? PEBL_UNDEF)));
    }
    return pList(out);
  }),
  l('SUBLIST', 3, 3, 'SubList(list, start, end)', 'Extracts inclusive 1-indexed slice [start..end].', ([v, s, e]) => {
    const items = listItems(v);
    const start = Math.max(1, toInt(s));
    const end = Math.min(items.length, toInt(e));
    if (start > end) return pListScalar([]);
    return pListPreserveMeta(items.slice(start - 1, end), v, false);
  }),
  l('REMOVE', 2, 2, 'Remove(item, list)', 'Returns list with all occurrences of item removed.', ([item, v]) =>
    pListPreserveMeta(listItems(v).filter((el) => !peblEquals(el, item)), v, false),
  ),
  l('LISTTOSTRING', 1, 4, 'ListToString(list, sep:"", pre:"", post:"")', 'Joins list items with optional separator, prefix, and suffix per item.', (args) => {
    const items = listItems(args[0]);
    const sep = args.length >= 2 ? toStringVal(args[1]) : '';
    const pre = args.length >= 3 ? toStringVal(args[2]) : '';
    const post = args.length >= 4 ? toStringVal(args[3]) : '';
    return pStr(items.map((x) => pre + toStringVal(x) + post).join(sep));
  }),
  l('MODLIST', 1, 3, 'ModList(list, pre:"", post:"")', 'Returns a new list with prefix and suffix concatenated to each item.', (args) => {
    const items = listItems(args[0]);
    const pre = args.length >= 2 ? toStringVal(args[1]) : '';
    const post = args.length >= 3 ? toStringVal(args[2]) : '';
    return pListScalar(items.map((x) => pStr(pre + toStringVal(x) + post)));
  }),
];
