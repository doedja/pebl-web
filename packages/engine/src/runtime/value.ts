export interface PeblObjectBase {
  readonly objectType: PeblObjectKind;
  readonly id: number;
  readonly props: Map<string, PeblValue>;
  readonly mayHaveWidgetProps?: boolean;
  getProperty(name: string): PeblValue;
  setProperty(name: string, value: PeblValue): void;
  hasProperty(name: string): boolean;
  getPropertyList(): string[];
  toString(): string;
}

export type PeblObjectKind =
  | 'color'
  | 'font'
  | 'window'
  | 'label'
  | 'textbox'
  | 'canvas'
  | 'image'
  | 'shape'
  | 'audio'
  | 'audioin'
  | 'filestream'
  | 'movie'
  | 'custom'
  | 'joystick'
  | 'eyetracker'
  | 'network'
  | 'comport';

export const LIST_HAS_SUBLIST = 1;
export const LIST_MAY_CONTAIN_OBJ = 2;
export const LIST_IS_NESTED = 4;

let listNestedObjEpoch = 0;
let listAnyObjMutationEpoch = 0;
let nextListId = 1;

export function getListNestedObjEpoch(): number {
  return listNestedObjEpoch;
}

export function getListAnyObjMutationEpoch(): number {
  return listAnyObjMutationEpoch;
}

export interface PeblListValue {
  kind: 'list';
  items: PeblValue[];
  /** Internal RAII metadata bitmask: LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ | LIST_IS_NESTED. */
  flags?: number;
  /** Value of listNestedObjEpoch when nested sublists were verified object-free. */
  cleanEpoch?: number;
  /** Monotonic snapshot id updated on in-place mutation for O(1) superset detection. */
  listId?: number;
  /** Optional listId of a source list whose elements are all preserved in this list. */
  supersetOfId?: number;
}

export type PeblValue =
  | { kind: 'int'; value: number }
  | { kind: 'float'; value: number }
  | { kind: 'string'; value: string }
  | PeblListValue
  | { kind: 'object'; obj: PeblObjectBase }
  | { kind: 'undef' };

export const PEBL_UNDEF: PeblValue = { kind: 'undef' };

const SMALL_INT_MIN = -16;
const SMALL_INT_MAX = 1024;
const SMALL_INT_CACHE: PeblValue[] = [];
for (let i = SMALL_INT_MIN; i <= SMALL_INT_MAX; i++) {
  SMALL_INT_CACHE.push({ kind: 'int', value: i });
}

export const PEBL_ZERO: PeblValue = SMALL_INT_CACHE[0 - SMALL_INT_MIN];
export const PEBL_ONE: PeblValue = SMALL_INT_CACHE[1 - SMALL_INT_MIN];
export const PEBL_EMPTY_STR: PeblValue = { kind: 'string', value: '' };

export function pInt(n: number): PeblValue {
  const v = Number.isFinite(n) ? Math.trunc(n) : 0;
  if (v >= SMALL_INT_MIN && v <= SMALL_INT_MAX) {
    return SMALL_INT_CACHE[v - SMALL_INT_MIN];
  }
  return { kind: 'int', value: v };
}

export function pFloat(n: number): PeblValue {
  return { kind: 'float', value: Number.isFinite(n) ? n : 0 };
}

export function pNum(n: number): PeblValue {
  if (!Number.isFinite(n)) return { kind: 'float', value: n };
  if (Number.isInteger(n) && Math.abs(n) <= 9007199254740991) {
    if (n >= SMALL_INT_MIN && n <= SMALL_INT_MAX) {
      return SMALL_INT_CACHE[n - SMALL_INT_MIN];
    }
    return { kind: 'int', value: n === 0 ? 0 : n };
  }
  return { kind: 'float', value: n };
}

export function pBool(b: boolean): PeblValue {
  return b ? PEBL_ONE : PEBL_ZERO;
}

export function pStr(s: string): PeblValue {
  return s.length === 0 ? PEBL_EMPTY_STR : { kind: 'string', value: s };
}

export function listMayContainObjFast(v: PeblListValue): boolean {
  const flags = v.flags;
  if (flags === undefined) return true;
  if ((flags & LIST_MAY_CONTAIN_OBJ) !== 0) return true;
  if ((flags & LIST_HAS_SUBLIST) === 0) return false;
  return v.cleanEpoch !== listNestedObjEpoch;
}

export function pListScalar(items: PeblValue[]): PeblListValue {
  return {
    kind: 'list',
    items,
    flags: 0,
    cleanEpoch: listNestedObjEpoch,
    listId: ++nextListId,
    supersetOfId: 0,
  };
}

export function pList(items: PeblValue[]): PeblListValue {
  let flags = 0;
  let cleanEpoch = listNestedObjEpoch;
  let hasCleanEpoch = false;
  for (let i = 0; i < items.length; i++) {
    const el = items[i];
    if (el.kind === 'object') {
      flags |= LIST_MAY_CONTAIN_OBJ;
    } else if (el.kind === 'list') {
      flags |= LIST_HAS_SUBLIST;
      if (el.flags !== undefined) {
        el.flags |= LIST_IS_NESTED;
      }
      if (el.flags === undefined || (el.flags & LIST_MAY_CONTAIN_OBJ) !== 0) {
        flags |= LIST_MAY_CONTAIN_OBJ;
      } else if ((el.flags & LIST_HAS_SUBLIST) !== 0) {
        const elEpoch = el.cleanEpoch ?? -1;
        cleanEpoch = hasCleanEpoch ? (elEpoch < cleanEpoch ? elEpoch : cleanEpoch) : elEpoch;
        hasCleanEpoch = true;
      } else if (!hasCleanEpoch) {
        cleanEpoch = listNestedObjEpoch;
        hasCleanEpoch = true;
      }
    }
  }
  return {
    kind: 'list',
    items,
    flags,
    cleanEpoch,
    listId: ++nextListId,
    supersetOfId: 0,
  };
}

export function pListPreserveMeta(
  items: PeblValue[],
  source: PeblValue | undefined,
  isSuperset: boolean,
): PeblListValue {
  if (!source || items.length === 0) {
    return pListScalar(items);
  }
  if (source.kind !== 'list') {
    return pList(items);
  }
  const srcFlags = source.flags;
  if (srcFlags === undefined) {
    return {
      kind: 'list',
      items,
      flags: LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ,
      cleanEpoch: -1,
      listId: ++nextListId,
      supersetOfId: isSuperset ? (source.listId ?? 0) : 0,
    };
  }
  return {
    kind: 'list',
    items,
    flags: srcFlags & (LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ),
    cleanEpoch: source.cleanEpoch ?? -1,
    listId: ++nextListId,
    supersetOfId: isSuperset ? (source.listId ?? 0) : 0,
  };
}

export function pListAppend(source: PeblValue | undefined, item: PeblValue): PeblListValue {
  if (!source || source.kind !== 'list') {
    return pList(source ? [source, item] : [item]);
  }
  const items = [...source.items, item];
  const srcFlags = source.flags;
  let flags =
    srcFlags === undefined
      ? LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ
      : srcFlags & (LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ);
  const srcHadSub = (flags & LIST_HAS_SUBLIST) !== 0;
  let cleanEpoch = srcHadSub ? (source.cleanEpoch ?? -1) : listNestedObjEpoch;

  if (item.kind === 'object') {
    flags |= LIST_MAY_CONTAIN_OBJ;
  } else if (item.kind === 'list') {
    flags |= LIST_HAS_SUBLIST;
    if (item.flags !== undefined) {
      item.flags |= LIST_IS_NESTED;
    }
    if (item.flags === undefined || (item.flags & LIST_MAY_CONTAIN_OBJ) !== 0) {
      flags |= LIST_MAY_CONTAIN_OBJ;
    } else if ((item.flags & LIST_HAS_SUBLIST) !== 0) {
      const itemEpoch = item.cleanEpoch ?? -1;
      cleanEpoch = srcHadSub ? (itemEpoch < cleanEpoch ? itemEpoch : cleanEpoch) : itemEpoch;
    } else if (!srcHadSub) {
      cleanEpoch = listNestedObjEpoch;
    }
  }

  return {
    kind: 'list',
    items,
    flags,
    cleanEpoch,
    listId: ++nextListId,
    supersetOfId: source.listId ?? 0,
  };
}

export function pListMerge(a: PeblValue | undefined, b: PeblValue | undefined): PeblListValue {
  const itemsA = a ? (a.kind === 'list' ? a.items : [a]) : [];
  const itemsB = b ? (b.kind === 'list' ? b.items : [b]) : [];
  const items = [...itemsA, ...itemsB];
  if (!a || a.kind !== 'list' || !b || b.kind !== 'list') {
    return pList(items);
  }
  const fa =
    a.flags === undefined
      ? LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ
      : a.flags & (LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ);
  const fb =
    b.flags === undefined
      ? LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ
      : b.flags & (LIST_HAS_SUBLIST | LIST_MAY_CONTAIN_OBJ);
  const flags = fa | fb;
  const aHasSub = (fa & LIST_HAS_SUBLIST) !== 0;
  const bHasSub = (fb & LIST_HAS_SUBLIST) !== 0;
  let cleanEpoch = listNestedObjEpoch;
  if (aHasSub && bHasSub) {
    const ea = a.cleanEpoch ?? -1;
    const eb = b.cleanEpoch ?? -1;
    cleanEpoch = ea < eb ? ea : eb;
  } else if (aHasSub) {
    cleanEpoch = a.cleanEpoch ?? -1;
  } else if (bHasSub) {
    cleanEpoch = b.cleanEpoch ?? -1;
  }
  return {
    kind: 'list',
    items,
    flags,
    cleanEpoch,
    listId: ++nextListId,
    supersetOfId: a.listId ?? 0,
  };
}

export function pListRepeat(val: PeblValue, count: number): PeblListValue {
  const n = Math.max(0, count);
  if (n === 0) return pListScalar([]);
  const items = Array.from({ length: n }, () => val);
  let flags = 0;
  let cleanEpoch = listNestedObjEpoch;
  if (val.kind === 'object') {
    flags = LIST_MAY_CONTAIN_OBJ;
  } else if (val.kind === 'list') {
    flags = LIST_HAS_SUBLIST;
    if (val.flags !== undefined) val.flags |= LIST_IS_NESTED;
    if (val.flags === undefined || (val.flags & LIST_MAY_CONTAIN_OBJ) !== 0) {
      flags |= LIST_MAY_CONTAIN_OBJ;
    } else if ((val.flags & LIST_HAS_SUBLIST) !== 0) {
      cleanEpoch = val.cleanEpoch ?? -1;
    }
  }
  return {
    kind: 'list',
    items,
    flags,
    cleanEpoch,
    listId: ++nextListId,
    supersetOfId: 0,
  };
}

function taintListWithItem(list: PeblListValue, item: PeblValue): void {
  list.listId = ++nextListId;
  if (list.flags === undefined) {
    if (item.kind === 'object' || (item.kind === 'list' && listMayContainObjFast(item))) {
      listAnyObjMutationEpoch++;
      listNestedObjEpoch++;
    }
    if (item.kind === 'list' && item.flags !== undefined) {
      item.flags |= LIST_IS_NESTED;
    }
    return;
  }

  if (item.kind === 'object') {
    if ((list.flags & LIST_MAY_CONTAIN_OBJ) === 0) {
      list.flags |= LIST_MAY_CONTAIN_OBJ;
      listAnyObjMutationEpoch++;
      if ((list.flags & LIST_IS_NESTED) !== 0) {
        listNestedObjEpoch++;
      }
    }
    return;
  }

  if (item.kind === 'list') {
    if (item.flags !== undefined) {
      item.flags |= LIST_IS_NESTED;
    }
    const hadSub = (list.flags & LIST_HAS_SUBLIST) !== 0;
    list.flags |= LIST_HAS_SUBLIST;
    const itemFlags = item.flags;
    if (itemFlags === undefined || (itemFlags & LIST_MAY_CONTAIN_OBJ) !== 0) {
      if ((list.flags & LIST_MAY_CONTAIN_OBJ) === 0) {
        list.flags |= LIST_MAY_CONTAIN_OBJ;
        listAnyObjMutationEpoch++;
        if ((list.flags & LIST_IS_NESTED) !== 0) {
          listNestedObjEpoch++;
        }
      }
    } else if ((list.flags & LIST_MAY_CONTAIN_OBJ) === 0) {
      const itemHasSub = (itemFlags & LIST_HAS_SUBLIST) !== 0;
      const itemEpoch = itemHasSub ? (item.cleanEpoch ?? -1) : listNestedObjEpoch;
      if (!hadSub) {
        list.cleanEpoch = itemEpoch;
      } else {
        const cur = list.cleanEpoch ?? -1;
        list.cleanEpoch = itemEpoch < cur ? itemEpoch : cur;
      }
      if (itemEpoch !== listNestedObjEpoch) {
        listAnyObjMutationEpoch++;
        if ((list.flags & LIST_IS_NESTED) !== 0) {
          listNestedObjEpoch++;
        }
      }
    }
  }
}

export function pListPush(v: PeblValue, item: PeblValue): PeblListValue {
  if (v.kind === 'list') {
    v.items.push(item);
    taintListWithItem(v, item);
    return v;
  }
  return pList([v, item]);
}

export function pListSetElement(v: PeblValue, idx1Based: number, val: PeblValue): PeblListValue {
  const i = idx1Based - 1;
  if (v.kind === 'list') {
    if (i >= 0 && i < v.items.length) {
      v.items[i] = val;
      taintListWithItem(v, val);
    }
    return v;
  }
  const items: PeblValue[] = [v];
  if (i === 0) items[0] = val;
  return pList(items);
}

export function pObj(obj: PeblObjectBase): PeblValue {
  return { kind: 'object', obj };
}

export function isNumber(v: PeblValue): v is { kind: 'int' | 'float'; value: number } {
  return v.kind === 'int' || v.kind === 'float';
}

export function isInt(v: PeblValue): v is { kind: 'int'; value: number } {
  return v.kind === 'int';
}

export function isFloat(v: PeblValue): v is { kind: 'float'; value: number } {
  return v.kind === 'float';
}

export function isString(v: PeblValue): v is { kind: 'string'; value: string } {
  return v.kind === 'string';
}

export function isList(v: PeblValue): v is PeblListValue {
  return v.kind === 'list';
}

export function isObject(v: PeblValue): v is { kind: 'object'; obj: PeblObjectBase } {
  return v.kind === 'object';
}

export function toNumber(v: PeblValue): number {
  if (v.kind === 'int' || v.kind === 'float') return v.value;
  if (v.kind === 'string') {
    const parsed = Number(v.value.trim());
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (v.kind === 'object') return 1;
  if (v.kind === 'list') return v.items.length;
  return 0;
}

export function toInt(v: PeblValue): number {
  return Math.trunc(toNumber(v));
}

export function toStringVal(v: PeblValue): string {
  switch (v.kind) {
    case 'int':
      return String(v.value);
    case 'float': {
      // Match C++ stream formatting: trim trailing zeros cleanly while keeping decimal point clarity
      if (!Number.isFinite(v.value)) return String(v.value);
      if (Math.abs(v.value) < 1e-12) return '0';
      return Number(v.value.toPrecision(12)).toString();
    }
    case 'string':
      return v.value;
    case 'list':
      return '[' + v.items.map(toStringVal).join(', ') + ']';
    case 'object':
      return v.obj.toString();
    case 'undef':
      return '';
  }
}

export function toBool(v: PeblValue): boolean {
  // Matches upstream Variant::operator bool() (src/base/Variant.cpp)
  switch (v.kind) {
    case 'int':
      return v.value !== 0;
    case 'float':
      return v.value !== 0 && !Number.isNaN(v.value);
    case 'string':
      return !(v.value === '' || v.value === 'F' || v.value === 'FALSE');
    case 'list':
      return v.items.length > 0;
    case 'object':
      return true;
    case 'undef':
      return false;
  }
}

export function peblEquals(a: PeblValue, b: PeblValue): boolean {
  if (a.kind === 'int' && b.kind === 'int') return a.value === b.value;
  if (isNumber(a) && isNumber(b)) return Math.abs(a.value - b.value) < 1e-11;
  if (a.kind === 'string' && b.kind === 'string') return a.value === b.value;
  if (a.kind === 'object' && b.kind === 'object') return a.obj.id === b.obj.id;
  if (a.kind === 'list' && b.kind === 'list') {
    if (a.items.length !== b.items.length) return false;
    for (let i = 0; i < a.items.length; i++) {
      if (!peblEquals(a.items[i], b.items[i])) return false;
    }
    return true;
  }
  if (a.kind === 'undef' && b.kind === 'undef') return true;
  return false;
}

export function peblCompare(a: PeblValue, b: PeblValue): number {
  if (isNumber(a) && isNumber(b)) {
    if (Math.abs(a.value - b.value) < 1e-11) return 0;
    return a.value < b.value ? -1 : 1;
  }
  const sa = toStringVal(a);
  const sb = toStringVal(b);
  if (sa === sb) return 0;
  return sa < sb ? -1 : 1;
}

export function peblAdd(a: PeblValue, b: PeblValue): PeblValue {
  if (a.kind === 'int' && b.kind === 'int') return pInt(a.value + b.value);
  if (isNumber(a) && isNumber(b)) return pFloat(a.value + b.value);
  if (a.kind === 'string' || b.kind === 'string') {
    return pStr(toStringVal(a) + toStringVal(b));
  }
  return pInt(0);
}

export function peblSub(a: PeblValue, b: PeblValue): PeblValue {
  if (a.kind === 'int' && b.kind === 'int') return pInt(a.value - b.value);
  if (isNumber(a) && isNumber(b)) return pFloat(a.value - b.value);
  return pInt(0);
}

export function peblMul(a: PeblValue, b: PeblValue): PeblValue {
  if (a.kind === 'int' && b.kind === 'int') return pInt(a.value * b.value);
  if (isNumber(a) && isNumber(b)) return pFloat(a.value * b.value);
  return pInt(0);
}

export function peblDiv(a: PeblValue, b: PeblValue): PeblValue {
  if (!isNumber(a) || !isNumber(b)) return pInt(0);
  const nb = b.value;
  if (nb === 0) return pFloat(0);
  return pFloat(a.value / nb);
}

export function peblPow(a: PeblValue, b: PeblValue): PeblValue {
  const res = Math.pow(toNumber(a), toNumber(b));
  if (a.kind === 'int' && b.kind === 'int' && b.value >= 0 && Number.isInteger(res)) {
    return pInt(res);
  }
  return pFloat(res);
}

export function peblClone(v: PeblValue): PeblValue {
  if (v.kind === 'list') {
    return pList(v.items.map(peblClone));
  }
  return v;
}

export function fromJsValue(
  raw: unknown,
  makeCustomObject: (name?: string) => PeblObjectBase,
): PeblValue {
  if (raw === null || raw === undefined) return pInt(0);
  if (typeof raw === 'boolean') return pBool(raw);
  if (typeof raw === 'number') return pNum(raw);
  if (typeof raw === 'string') return pStr(raw);
  if (Array.isArray(raw)) {
    return pList(raw.map((item) => fromJsValue(item, makeCustomObject)));
  }
  if (typeof raw === 'object') {
    const obj = makeCustomObject('JSONOBJECT');
    for (const [k, val] of Object.entries(raw as Record<string, unknown>)) {
      obj.setProperty(k, fromJsValue(val, makeCustomObject));
    }
    return pObj(obj);
  }
  return pStr(String(raw));
}

export function toJsValue(v: PeblValue, seen = new Set<number>()): unknown {
  switch (v.kind) {
    case 'int':
    case 'float':
    case 'string':
      return v.value;
    case 'list':
      return v.items.map((x) => toJsValue(x, seen));
    case 'object': {
      if (seen.has(v.obj.id)) return `<circular:${v.obj.objectType}>`;
      seen.add(v.obj.id);
      const out: Record<string, unknown> = {};
      for (const key of v.obj.getPropertyList()) {
        if (key === 'PARENT' || key === 'CHILDREN') continue;
        out[key.toLowerCase()] = toJsValue(v.obj.getProperty(key), seen);
      }
      seen.delete(v.obj.id);
      return out;
    }
    case 'undef':
      return null;
  }
}

export class PeblRuntimeError extends Error {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  constructor(message: string, file = '<unknown>', line = 0, column = 0) {
    super(line > 0 ? `[${file}:${line}] ${message}` : message);
    this.name = 'PeblRuntimeError';
    this.file = file;
    this.line = line;
    this.column = column;
  }
}

export class PeblExitSignal {
  readonly code: number;
  readonly message: string;
  constructor(message = '', code = 0) {
    this.message = message;
    this.code = code;
  }
}

export class PeblBreakSignal {}

export class PeblReturnSignal {
  readonly value: PeblValue;
  constructor(value: PeblValue) {
    this.value = value;
  }
}
