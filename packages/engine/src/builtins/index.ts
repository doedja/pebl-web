import { ENV_BUILTINS } from './environment.js';
import { LIST_BUILTINS } from './list.js';
import { MATH_BUILTINS } from './math.js';
import { OBJECT_BUILTINS } from './objects.js';
import { STREAM_BUILTINS } from './stream.js';
import { STRING_BUILTINS } from './string.js';
import type { BuiltinMeta } from './types.js';

export const BUILTIN_REGISTRY: BuiltinMeta[] = [
  ...MATH_BUILTINS,
  ...STREAM_BUILTINS,
  ...OBJECT_BUILTINS,
  ...ENV_BUILTINS,
  ...LIST_BUILTINS,
  ...STRING_BUILTINS,
];

export const BUILTIN_MAP = new Map<string, BuiltinMeta>(
  BUILTIN_REGISTRY.map((entry) => [entry.name.toUpperCase(), entry]),
);

export { STDLIB_INTRINSICS, STDLIB_INTRINSIC_MAP } from './stdlibIntrinsics.js';
export type { BuiltinContext, BuiltinFn, BuiltinMeta, BuiltinStatus, RngState } from './types.js';
export { createSeededRng } from './types.js';
