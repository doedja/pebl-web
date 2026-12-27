import type { IAudioBackend } from '../audio/audioBackend.js';
import {
  BUILTIN_MAP,
  STDLIB_INTRINSIC_MAP,
  createSeededRng,
  type BuiltinContext,
  type BuiltinMeta,
  type RngState,
} from '../builtins/index.js';
import type { EventController } from '../events/eventController.js';
import type {
  BinaryOp,
  ExprNode,
  FunctionDefNode,
  ProgramNode,
  SourceLoc,
  StmtNode,
  UnaryOp,
  VarRefNode,
} from '../lang/ast.js';
import {
  PCanvas,
  PCustomObject,
  PWidget,
  getAttachedWidgetCount,
  isNonContainerPropTainted,
  type PWindow,
} from '../objects/peblObjects.js';
import type { IRenderer } from '../renderer/renderer.js';
import type { VirtualFS } from '../vfs/virtualFs.js';
import {
  LIST_HAS_SUBLIST,
  LIST_MAY_CONTAIN_OBJ,
  PEBL_ONE,
  PEBL_UNDEF,
  PEBL_ZERO,
  PeblExitSignal,
  PeblRuntimeError,
  getListAnyObjMutationEpoch,
  getListNestedObjEpoch,
  listMayContainObjFast,
  pFloat,
  pInt,
  pList,
  pStr,
  peblAdd,
  peblCompare,
  peblDiv,
  peblEquals,
  peblMul,
  peblPow,
  peblSub,
  toBool,
  toNumber,
  toStringVal,
  type PeblObjectBase,
  type PeblValue,
} from './value.js';

export interface DebuggerSnapshot {
  file: string;
  line: number;
  functionName: string;
  globals: Record<string, string>;
  locals: Record<string, string>;
}

export interface EvaluatorOptions {
  vfs: VirtualFS;
  renderer: IRenderer;
  audio: IAudioBackend;
  events: EventController;
  abortSignal?: AbortSignal;
  seed?: number;
  allowNetwork?: boolean;
  onPrint?: (text: string, newline: boolean) => void;
  onError?: (err: PeblRuntimeError) => void;
  onLslMarker?: (marker: string, timestampMs: number) => void;
  onWindowCreated?: (win: PWindow) => void;
  onAudioWarning?: (msg: string) => void;
  onFileLaunched?: (path: string, mimeType: string) => void;
  onVariableSnapshot?: (snapshot: DebuggerSnapshot) => void;
  maxLoopIterations?: number;
  /** Wall-clock slice budget in ms before yielding to the event loop (default 8ms). */
  yieldBudgetMs?: number;
}

// Frame control-flow flags (replaces throw PeblReturnSignal / PeblBreakSignal)
const FLOW_NONE = 0;
const FLOW_RETURN = 1;
const FLOW_BREAK = 2;

// Integer opcodes for dense V8 jump-table dispatch in evaluator hot loops
const EXPR_LIT = 0;
const EXPR_LOCAL = 1;
const EXPR_GLOBAL = 2;
const EXPR_VAR = 3;
const EXPR_UNARY_NEG = 4;
const EXPR_UNARY_NOT = 5;
const EXPR_BINARY = 6;
const EXPR_LIST = 7;
const EXPR_CALL = 8;

const OP_ADD = 0;
const OP_SUB = 1;
const OP_MUL = 2;
const OP_DIV = 3;
const OP_POW = 4;
const OP_EQ = 5;
const OP_NE = 6;
const OP_LT = 7;
const OP_LE = 8;
const OP_GT = 9;
const OP_GE = 10;
const OP_AND = 11;
const OP_OR = 12;

const STMT_ASSIGN_LOCAL = 0;
const STMT_ASSIGN = 1;
const STMT_EXPR = 2;
const STMT_RETURN = 3;
const STMT_BREAK = 4;
const STMT_IF = 5;
const STMT_WHILE = 6;
const STMT_LOOP = 7;

const YIELD_CHECK_MASK = 0xff; // Check wall clock every 256 statements
const DEFAULT_YIELD_BUDGET_MS = 8; // Yield once a synchronous slice reaches 8 ms

const EMPTY_ARGS: PeblValue[] = [];
const EMPTY_SLOTS: Array<PeblValue | undefined> = [];
const DEFAULT_LANG_VAL: PeblValue = pStr('en');

const nowMs: () => number =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now();

function isThenableVal(v: PeblValue | Promise<PeblValue>): v is Promise<PeblValue> {
  return (v as PeblValue).kind === undefined && v !== null && typeof (v as Promise<PeblValue>).then === 'function';
}

function allocSlots(n: number): Array<PeblValue | undefined> {
  switch (n) {
    case 0:
      return EMPTY_SLOTS;
    case 1:
      return [undefined];
    case 2:
      return [undefined, undefined];
    case 3:
      return [undefined, undefined, undefined];
    case 4:
      return [undefined, undefined, undefined, undefined];
    default:
      return new Array<PeblValue | undefined>(n).fill(undefined);
  }
}

function mapBinaryOp(op: BinaryOp): number {
  switch (op) {
    case '+': return OP_ADD;
    case '-': return OP_SUB;
    case '*': return OP_MUL;
    case '/': return OP_DIV;
    case '^': return OP_POW;
    case '==': return OP_EQ;
    case '!=': return OP_NE;
    case '<': return OP_LT;
    case '<=': return OP_LE;
    case '>': return OP_GT;
    case '>=': return OP_GE;
    case 'and': return OP_AND;
    case 'or': return OP_OR;
  }
}

interface CompiledVar {
  readonly isGlobal: boolean;
  readonly slot: number;
  readonly baseKey: string;
  readonly propKeys: readonly string[] | null;
  readonly raw: VarRefNode;
}

interface CompiledCallExpr {
  readonly tag: typeof EXPR_CALL;
  readonly pureSync: false;
  readonly rawName: string;
  readonly cleanUpper: string;
  readonly forceBuiltin: boolean;
  readonly args: readonly CompiledExpr[];
  readonly loc: SourceLoc;
  cachedVersion: number;
  cachedUserFn: CompiledFunction | undefined;
  cachedBuiltin: BuiltinMeta | undefined;
}

type CompiledExpr =
  | { readonly tag: typeof EXPR_LIT; readonly pureSync: true; readonly val: PeblValue }
  | { readonly tag: typeof EXPR_LOCAL; readonly pureSync: true; readonly slot: number }
  | { readonly tag: typeof EXPR_GLOBAL; readonly pureSync: true; readonly baseKey: string }
  | { readonly tag: typeof EXPR_VAR; readonly pureSync: true; readonly v: CompiledVar }
  | { readonly tag: typeof EXPR_UNARY_NEG; readonly pureSync: boolean; readonly operand: CompiledExpr }
  | { readonly tag: typeof EXPR_UNARY_NOT; readonly pureSync: boolean; readonly operand: CompiledExpr }
  | {
      readonly tag: typeof EXPR_BINARY;
      readonly pureSync: boolean;
      readonly op: number;
      readonly left: CompiledExpr;
      readonly right: CompiledExpr;
    }
  | { readonly tag: typeof EXPR_LIST; readonly pureSync: boolean; readonly items: readonly CompiledExpr[] }
  | CompiledCallExpr;

interface CompiledIfBranch {
  readonly condition: CompiledExpr;
  readonly condPure: boolean;
  readonly body: readonly CompiledStmt[];
}

interface CompiledIfStmt {
  readonly tag: typeof STMT_IF;
  readonly branches: readonly CompiledIfBranch[];
  readonly elseBody?: readonly CompiledStmt[];
}

interface CompiledWhileStmt {
  readonly tag: typeof STMT_WHILE;
  readonly condition: CompiledExpr;
  readonly condPure: boolean;
  readonly body: readonly CompiledStmt[];
  readonly loc: SourceLoc;
}

interface CompiledLoopStmt {
  readonly tag: typeof STMT_LOOP;
  readonly variable: CompiledVar;
  readonly simpleLocalSlot: number; // >= 0 when loop var is a plain local slot
  readonly iterable: CompiledExpr;
  readonly body: readonly CompiledStmt[];
  readonly loc: SourceLoc;
}

type CompiledStmt =
  | { readonly tag: typeof STMT_ASSIGN_LOCAL; readonly slot: number; readonly value: CompiledExpr; readonly valuePure: boolean }
  | { readonly tag: typeof STMT_ASSIGN; readonly target: CompiledVar; readonly value: CompiledExpr; readonly valuePure: boolean }
  | { readonly tag: typeof STMT_EXPR; readonly expr: CompiledExpr }
  | { readonly tag: typeof STMT_RETURN; readonly value: CompiledExpr; readonly valuePure: boolean }
  | { readonly tag: typeof STMT_BREAK }
  | CompiledIfStmt
  | CompiledWhileStmt
  | CompiledLoopStmt;

interface CompiledParam {
  readonly upperName: string;
  readonly isGlobal: boolean;
  readonly slot: number;
  readonly defaultExpr?: CompiledExpr;
}

interface CompiledFunction {
  readonly ast: FunctionDefNode;
  readonly name: string;
  readonly upperName: string;
  readonly slotCount: number;
  readonly slotNames: Map<string, number>;
  readonly params: readonly CompiledParam[];
  readonly body: readonly CompiledStmt[];
}

interface EvalFrame {
  readonly fn: CompiledFunction;
  readonly slots: Array<PeblValue | undefined>;
  flow: number;
  returnValue: PeblValue;
}

interface WhileAsyncState {
  iter: number;
  phase: 1 | 2; // 1 = awaiting condition, 2 = awaiting body
}

interface LoopAsyncState {
  index: number;
}

function compileFunction(fn: FunctionDefNode): CompiledFunction {
  const slotNames = new Map<string, number>();

  const getSlot = (upper: string): number => {
    let slot = slotNames.get(upper);
    if (slot === undefined) {
      slot = slotNames.size;
      slotNames.set(upper, slot);
    }
    return slot;
  };

  const compileVar = (ref: VarRefNode): CompiledVar => {
    const upperParts = ref.upperParts;
    const baseKey = upperParts[0];
    const propKeys = upperParts.length > 1 ? upperParts.slice(1) : null;
    return {
      isGlobal: ref.isGlobal,
      slot: ref.isGlobal ? -1 : getSlot(baseKey),
      baseKey,
      propKeys,
      raw: ref,
    };
  };

  const compileExpr = (expr: ExprNode): CompiledExpr => {
    switch (expr.kind) {
      case 'int':
      case 'float':
      case 'string':
        return { tag: EXPR_LIT, pureSync: true, val: expr.boxed };
      case 'var': {
        const v = compileVar(expr);
        if (v.propKeys === null) {
          if (v.isGlobal) {
            return { tag: EXPR_GLOBAL, pureSync: true, baseKey: v.baseKey };
          }
          return { tag: EXPR_LOCAL, pureSync: true, slot: v.slot };
        }
        return { tag: EXPR_VAR, pureSync: true, v };
      }
      case 'unary': {
        const operand = compileExpr(expr.operand);
        return {
          tag: expr.op === '-' ? EXPR_UNARY_NEG : EXPR_UNARY_NOT,
          pureSync: operand.pureSync,
          operand,
        };
      }
      case 'binary': {
        const left = compileExpr(expr.left);
        const right = compileExpr(expr.right);
        return {
          tag: EXPR_BINARY,
          pureSync: left.pureSync && right.pureSync,
          op: mapBinaryOp(expr.op),
          left,
          right,
        };
      }
      case 'list': {
        const items = expr.items.map(compileExpr);
        let pureSync = true;
        for (let i = 0; i < items.length; i++) {
          if (!items[i].pureSync) {
            pureSync = false;
            break;
          }
        }
        return { tag: EXPR_LIST, pureSync, items };
      }
      case 'call':
        return {
          tag: EXPR_CALL,
          pureSync: false,
          rawName: expr.name,
          cleanUpper: expr.cleanUpperName,
          forceBuiltin: expr.forceBuiltin,
          args: expr.args.map(compileExpr),
          loc: expr.loc,
          cachedVersion: -1,
          cachedUserFn: undefined,
          cachedBuiltin: undefined,
        };
    }
  };

  const compileStmt = (stmt: StmtNode): CompiledStmt => {
    switch (stmt.kind) {
      case 'assign': {
        const target = compileVar(stmt.target);
        const value = compileExpr(stmt.value);
        if (!target.isGlobal && target.propKeys === null) {
          return { tag: STMT_ASSIGN_LOCAL, slot: target.slot, value, valuePure: value.pureSync };
        }
        return { tag: STMT_ASSIGN, target, value, valuePure: value.pureSync };
      }
      case 'expr':
        return { tag: STMT_EXPR, expr: compileExpr(stmt.expr) };
      case 'return': {
        const value = compileExpr(stmt.value);
        return { tag: STMT_RETURN, value, valuePure: value.pureSync };
      }
      case 'break':
        return { tag: STMT_BREAK };
      case 'if':
        return {
          tag: STMT_IF,
          branches: stmt.branches.map((br) => {
            const condition = compileExpr(br.condition);
            return {
              condition,
              condPure: condition.pureSync,
              body: br.body.map(compileStmt),
            };
          }),
          elseBody: stmt.elseBody?.map(compileStmt),
        };
      case 'while': {
        const condition = compileExpr(stmt.condition);
        return {
          tag: STMT_WHILE,
          condition,
          condPure: condition.pureSync,
          body: stmt.body.map(compileStmt),
          loc: stmt.loc,
        };
      }
      case 'loop': {
        const variable = compileVar(stmt.variable);
        const simpleLocalSlot = !variable.isGlobal && variable.propKeys === null ? variable.slot : -1;
        return {
          tag: STMT_LOOP,
          variable,
          simpleLocalSlot,
          iterable: compileExpr(stmt.iterable),
          body: stmt.body.map(compileStmt),
          loc: stmt.loc,
        };
      }
    }
  };

  const params: CompiledParam[] = fn.params.map((p) => ({
    upperName: p.upperName,
    isGlobal: p.isGlobal,
    slot: p.isGlobal ? -1 : getSlot(p.upperName),
    defaultExpr: p.defaultExpr ? compileExpr(p.defaultExpr) : undefined,
  }));

  const body: CompiledStmt[] = fn.body.map(compileStmt);

  return {
    ast: fn,
    name: fn.name,
    upperName: fn.upperName,
    slotCount: slotNames.size,
    slotNames,
    params,
    body,
  };
}

export class PeblEvaluator {
  readonly globals = new Map<string, PeblValue>();
  readonly functions = new Map<string, FunctionDefNode>();
  private readonly compiledFunctions = new Map<string, CompiledFunction>();
  private readonly activeStdlibIntrinsics = new Map<string, BuiltinMeta>();
  private readonly callStack: EvalFrame[] = [];
  private readonly disposables: Array<() => void> = [];
  private mainWindow: PWindow | null = null;
  private startTime = 0;
  private readonly rng: RngState;
  private readonly opts: EvaluatorOptions;
  private readonly abortSignal?: AbortSignal;
  private readonly ctx: BuiltinContext;
  private printBuffer = '';
  private stepCount = 0;
  private sliceStart = nowMs();
  private readonly yieldBudgetMs: number;
  private programVersion = 0;
  private readonly maxLoopIterations: number;
  private yieldChannel: MessageChannel | null = null;
  private readonly yieldResolvers: Array<() => void> = [];

  constructor(opts: EvaluatorOptions) {
    this.opts = opts;
    this.abortSignal = opts.abortSignal;
    this.rng = createSeededRng(opts.seed);
    this.maxLoopIterations = opts.maxLoopIterations ?? 2_000_000;
    this.yieldBudgetMs = opts.yieldBudgetMs ?? DEFAULT_YIELD_BUDGET_MS;

    this.ctx = {
      vfs: opts.vfs,
      renderer: opts.renderer,
      audio: opts.audio,
      events: opts.events,
      rng: this.rng,
      cwd: '/',
      lslOutletName: null,
      clipboard: '',
      allowNetwork: opts.allowNetwork ?? false,
      onAudioWarning: (msg) => {
        opts.onAudioWarning?.(msg);
        if (this.opts.onPrint) this.opts.onPrint(`[AUDIO] ${msg}`, true);
        else this.printBuffer += `[AUDIO] ${msg}\n`;
      },
      onFileLaunched: opts.onFileLaunched,
      registerDisposable: (fn) => {
        this.disposables.push(fn);
      },
      abortSignal: opts.abortSignal,
      getGlobal: (n) => this.globals.get(n.toUpperCase()) ?? PEBL_UNDEF,
      setGlobal: (n, v) => {
        this.globals.set(n.toUpperCase(), v);
      },
      hasGlobal: (n) => this.globals.has(n.toUpperCase()),
      hasLocal: (n) => {
        const frame = this.callStack[this.callStack.length - 1];
        if (!frame) return false;
        const slot = frame.fn.slotNames.get(n.toUpperCase());
        return slot !== undefined && frame.slots[slot] !== undefined;
      },
      callFunction: (name, args) => this.invokeFunction(name, args, { file: '<callback>', line: 0, column: 0 }),
      getMainWindow: () => this.mainWindow,
      setMainWindow: (win) => {
        this.mainWindow = win;
      },
      getLanguage: () => toStringVal(this.globals.get('GLANGUAGE') ?? DEFAULT_LANG_VAL).toLowerCase() || 'en',
      getStartTime: () => this.startTime,
      print: (text, newline) => {
        if (this.opts.onPrint) {
          this.opts.onPrint(text, newline);
        } else {
          this.printBuffer += text + (newline ? '\n' : '');
        }
      },
      onLslMarker: opts.onLslMarker,
      onWindowCreated: opts.onWindowCreated,
    };

    // Wire experiment-relative clock & timer callback dispatcher into EventController
    this.opts.events.setTimerCallbackDispatcher(async (handlerName, extraArgs, eventArg) => {
      const converted: PeblValue[] = (extraArgs as PeblValue[]).slice();
      if (typeof eventArg === 'string') converted.push(pStr(eventArg));
      else converted.push(pList(eventArg.map((x) => (typeof x === 'number' ? pInt(x) : pStr(x)))));
      await this.invokeFunction(handlerName, converted, { file: '<timer>', line: 0, column: 0 });
    });

    this.initDefaultGlobals();
  }

  private initDefaultGlobals(): void {
    this.setGlobal('gVideoWidth', pInt(1280));
    this.setGlobal('gVideoHeight', pInt(800));
    this.setGlobal('gSubNum', pStr('0'));
    this.setGlobal('gLanguage', pStr('en'));
    this.setGlobal('gParamFile', pStr('default'));
    this.setGlobal('gScriptName', pStr('pebl-web'));
    this.setGlobal('gQuote', pStr('"'));
    this.setGlobal('gSleepEasy', PEBL_ONE);
    this.setGlobal('gPEBLBaseFont', pStr('DejaVuSans.ttf'));
    this.setGlobal('gPEBLBaseFontMono', pStr('DejaVuSansMono.ttf'));
    this.setGlobal('gPEBLBaseFontSerif', pStr('DejaVuSerif.ttf'));
    this.setGlobal('gPEBLBaseFontFallback', pStr('DejaVuSans.ttf'));
    this.setGlobal('gPEBLBaseFontMonoFallback', pStr('DejaVuSansMono.ttf'));
    this.setGlobal('gPEBLBaseFontSerifFallback', pStr('DejaVuSerif.ttf'));
    this.setGlobal('gPEBLResourcePath', pStr('/usr/local/share/pebl2/'));
    this.setGlobal('gPEBLBasePath', pStr('/'));
    this.setGlobal('gExecutableName', pStr('pebl-web'));
    this.setGlobal('gResponseType', pStr('auto'));
  }

  setGlobal(name: string, val: PeblValue): void {
    this.globals.set(name.toUpperCase(), val);
  }

  getGlobal(name: string): PeblValue {
    return this.globals.get(name.toUpperCase()) ?? PEBL_UNDEF;
  }

  getMainWindow(): PWindow | null {
    return this.mainWindow;
  }

  private closeYieldChannel(): void {
    const pending = this.yieldResolvers.splice(0, this.yieldResolvers.length);
    for (let i = 0; i < pending.length; i++) {
      pending[i]();
    }
    if (this.yieldChannel !== null) {
      try {
        this.yieldChannel.port1.onmessage = null;
        this.yieldChannel.port1.close();
        this.yieldChannel.port2.close();
      } catch {
        // Best-effort cleanup of MessageChannel ports
      }
      this.yieldChannel = null;
    }
  }

  dispose(): void {
    this.closeYieldChannel();
    const fns = this.disposables.splice(0, this.disposables.length);
    for (const fn of fns) {
      try {
        fn();
      } catch {
        // Best-effort cleanup of mic streams, movies, and serial ports
      }
    }
  }

  getCapturedOutput(): string {
    return this.printBuffer;
  }

  getAllKnownFunctionNames(): string[] {
    const set = new Set<string>();
    for (const k of BUILTIN_MAP.keys()) set.add(k);
    for (const k of this.functions.keys()) set.add(k);
    return Array.from(set);
  }

  loadProgram(ast: ProgramNode, overrideExisting = true, isStdLib = false): void {
    let changed = false;
    for (let i = 0; i < ast.functions.length; i++) {
      const fn = ast.functions[i];
      const key = fn.upperName;
      if (overrideExisting || !this.functions.has(key)) {
        this.functions.set(key, fn);
        this.compiledFunctions.set(key, compileFunction(fn));
        if (isStdLib) {
          const intrinsic = STDLIB_INTRINSIC_MAP.get(key);
          if (intrinsic !== undefined) {
            this.activeStdlibIntrinsics.set(key, intrinsic);
          }
        } else {
          this.activeStdlibIntrinsics.delete(key);
        }
        changed = true;
      }
    }
    if (changed) {
      this.programVersion++;
    }
  }

  snapshotVariables(file = '', line = 0): DebuggerSnapshot {
    const globalsObj: Record<string, string> = {};
    for (const [k, v] of this.globals.entries()) {
      globalsObj[k] = toStringVal(v).slice(0, 120);
    }
    const localsObj: Record<string, string> = {};
    const top = this.callStack[this.callStack.length - 1];
    if (top) {
      for (const [k, idx] of top.fn.slotNames.entries()) {
        const v = top.slots[idx];
        if (v !== undefined) {
          localsObj[k] = toStringVal(v).slice(0, 120);
        }
      }
    }
    return {
      file,
      line,
      functionName: top?.fn.name ?? '<global>',
      globals: globalsObj,
      locals: localsObj,
    };
  }

  async runStart(args: PeblValue[] = []): Promise<{ exitCode: number; exitMessage: string; result: PeblValue }> {
    this.startTime = this.opts.events.now();
    this.sliceStart = nowMs();
    this.opts.events.setStartTime(this.startTime);
    try {
      const res = await this.invokeFunction('START', args, { file: '<entry>', line: 1, column: 1 });
      this.opts.onVariableSnapshot?.(this.snapshotVariables('<done>', 0));
      return { exitCode: 0, exitMessage: 'completed', result: res };
    } catch (err) {
      if (err instanceof PeblExitSignal) {
        this.opts.onVariableSnapshot?.(this.snapshotVariables('<exit>', 0));
        return { exitCode: err.code, exitMessage: err.message, result: pInt(err.code) };
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { exitCode: 130, exitMessage: 'aborted', result: PEBL_ZERO };
      }
      if (err instanceof PeblRuntimeError) {
        this.opts.onError?.(err);
        throw err;
      }
      const wrapped = new PeblRuntimeError((err as Error)?.message ?? String(err));
      this.opts.onError?.(wrapped);
      throw wrapped;
    } finally {
      this.closeYieldChannel();
    }
  }

  private yieldToEventLoop(): Promise<void> {
    const scheduleImmediate = (globalThis as { setImmediate?: (cb: () => void) => unknown }).setImmediate;
    if (typeof scheduleImmediate === 'function') {
      return new Promise<void>((resolve) => {
        scheduleImmediate(resolve);
      });
    }
    if (typeof MessageChannel === 'function') {
      if (this.yieldChannel === null) {
        const ch = new MessageChannel();
        (ch.port1 as unknown as { unref?: () => void }).unref?.();
        (ch.port2 as unknown as { unref?: () => void }).unref?.();
        ch.port1.onmessage = () => {
          const resolve = this.yieldResolvers.shift();
          resolve?.();
        };
        this.yieldChannel = ch;
      }
      return new Promise<void>((resolve) => {
        this.yieldResolvers.push(resolve);
        this.yieldChannel!.port2.postMessage(0);
      });
    }
    return new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  private static addCandidateWidget(
    w: PWidget,
    state: {
      single: PWidget | null;
      multi: Set<PWidget> | null;
      visitedObjs: Set<object> | null;
      visitedLists: Set<PeblValue[]> | null;
    },
  ): void {
    if (state.multi !== null) {
      state.multi.add(w);
    } else if (state.single === null) {
      state.single = w;
    } else if (state.single !== w) {
      state.multi = new Set([state.single, w]);
      state.single = null;
    }
  }

  private collectCandidatesFromValue(
    val: PeblValue,
    state: {
      single: PWidget | null;
      multi: Set<PWidget> | null;
      visitedObjs: Set<object> | null;
      visitedLists: Set<PeblValue[]> | null;
    },
  ): void {
    if (val.kind === 'object') {
      const obj = val.obj;
      if (obj instanceof PWidget && obj.objectType !== 'window' && obj.parentWidget !== null) {
        PeblEvaluator.addCandidateWidget(obj, state);
      }
      if (obj.mayHaveWidgetProps === false && !isNonContainerPropTainted()) return;
      if (!state.visitedObjs) state.visitedObjs = new Set();
      if (state.visitedObjs.has(obj)) return;
      state.visitedObjs.add(obj);
      for (const [key, propVal] of obj.props.entries()) {
        if (key === 'PARENT') continue;
        if (propVal.kind === 'object' || propVal.kind === 'list') {
          this.collectCandidatesFromValue(propVal, state);
        }
      }
      return;
    }
    if (val.kind === 'list') {
      const flags = val.flags;
      const nestedEpoch = getListNestedObjEpoch();
      if (flags !== undefined && (flags & LIST_MAY_CONTAIN_OBJ) === 0) {
        if ((flags & LIST_HAS_SUBLIST) === 0 || val.cleanEpoch === nestedEpoch) return;
      }
      if (!state.visitedLists) state.visitedLists = new Set();
      if (state.visitedLists.has(val.items)) return;
      state.visitedLists.add(val.items);
      const items = val.items;
      const isStaleClean = flags !== undefined && (flags & LIST_MAY_CONTAIN_OBJ) === 0;
      let sawObj = false;
      let sawCycle = false;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'object') {
          sawObj = true;
          this.collectCandidatesFromValue(item, state);
        } else if (item.kind === 'list') {
          if (state.visitedLists.has(item.items)) {
            sawCycle = true;
            continue;
          }
          this.collectCandidatesFromValue(item, state);
          if (isStaleClean) {
            if (item.flags === undefined || (item.flags & LIST_MAY_CONTAIN_OBJ) !== 0) {
              sawObj = true;
            } else if ((item.flags & LIST_HAS_SUBLIST) !== 0 && item.cleanEpoch !== nestedEpoch) {
              sawCycle = true;
            }
          }
        }
      }
      if (isStaleClean) {
        if (sawObj) val.flags = flags! | LIST_MAY_CONTAIN_OBJ;
        else if (!sawCycle) val.cleanEpoch = nestedEpoch;
      }
    }
  }

  private isSingleWidgetReachableFrom(
    val: PeblValue,
    target: PWidget,
    unbakedParent: PCanvas | null,
    hasChildren: boolean,
    ctx: { visitedObjs: Set<object> | null; visitedLists: Set<PeblValue[]> | null },
  ): boolean {
    if (val.kind === 'object') {
      const obj = val.obj;
      if (obj === target || (unbakedParent !== null && obj === unbakedParent)) return true;
      if (hasChildren || unbakedParent !== null) {
        if (obj instanceof PWidget) {
          let p = obj.parentWidget;
          while (p) {
            if (p === target || (unbakedParent !== null && p === unbakedParent)) return true;
            p = p.parentWidget;
          }
        }
      }
      if (obj.mayHaveWidgetProps === false && !isNonContainerPropTainted()) return false;
      if (!ctx.visitedObjs) ctx.visitedObjs = new Set();
      if (ctx.visitedObjs.has(obj)) return false;
      ctx.visitedObjs.add(obj);
      for (const [key, propVal] of obj.props.entries()) {
        if (key === 'PARENT') continue;
        if (propVal.kind === 'object' || propVal.kind === 'list') {
          if (this.isSingleWidgetReachableFrom(propVal, target, unbakedParent, hasChildren, ctx)) return true;
        }
      }
      return false;
    }
    if (val.kind === 'list') {
      const flags = val.flags;
      const nestedEpoch = getListNestedObjEpoch();
      if (flags !== undefined && (flags & LIST_MAY_CONTAIN_OBJ) === 0) {
        if ((flags & LIST_HAS_SUBLIST) === 0 || val.cleanEpoch === nestedEpoch) return false;
      }
      if (!ctx.visitedLists) ctx.visitedLists = new Set();
      if (ctx.visitedLists.has(val.items)) return false;
      ctx.visitedLists.add(val.items);
      const items = val.items;
      const len = items.length;
      const isStaleClean = flags !== undefined && (flags & LIST_MAY_CONTAIN_OBJ) === 0;
      let sawObj = false;
      let sawCycle = false;
      for (let i = 0; i < len; i++) {
        const item = items[i];
        if (item.kind === 'object') {
          sawObj = true;
          if (this.isSingleWidgetReachableFrom(item, target, unbakedParent, hasChildren, ctx)) {
            if (isStaleClean) val.flags = flags! | LIST_MAY_CONTAIN_OBJ;
            return true;
          }
        } else if (item.kind === 'list') {
          if (ctx.visitedLists.has(item.items)) {
            sawCycle = true;
            continue;
          }
          if (this.isSingleWidgetReachableFrom(item, target, unbakedParent, hasChildren, ctx)) {
            if (isStaleClean && (item.flags === undefined || (item.flags & LIST_MAY_CONTAIN_OBJ) !== 0)) {
              val.flags = flags! | LIST_MAY_CONTAIN_OBJ;
            }
            return true;
          }
          if (isStaleClean) {
            if (item.flags === undefined || (item.flags & LIST_MAY_CONTAIN_OBJ) !== 0) {
              sawObj = true;
            } else if ((item.flags & LIST_HAS_SUBLIST) !== 0 && item.cleanEpoch !== nestedEpoch) {
              sawCycle = true;
            }
          }
        }
      }
      if (isStaleClean) {
        if (sawObj) val.flags = flags! | LIST_MAY_CONTAIN_OBJ;
        else if (!sawCycle) val.cleanEpoch = nestedEpoch;
      }
      return false;
    }
    return false;
  }

  private detachIfUnreachableSingle(target: PWidget, extraRoot?: PeblValue): void {
    if (target.parentWidget === null) return;
    if (extraRoot !== undefined && extraRoot.kind === 'object' && extraRoot.obj === target) return;

    const unbakedParent =
      target.parentWidget instanceof PCanvas && !target.parentWidget.baked ? target.parentWidget : null;
    if (unbakedParent !== null && extraRoot !== undefined && extraRoot.kind === 'object' && extraRoot.obj === unbakedParent) {
      return;
    }

    const hasChildren = target.children.length > 0;
    const ctx: { visitedObjs: Set<object> | null; visitedLists: Set<PeblValue[]> | null } = {
      visitedObjs: null,
      visitedLists: null,
    };

    if (extraRoot !== undefined && (extraRoot.kind === 'object' || extraRoot.kind === 'list')) {
      if (this.isSingleWidgetReachableFrom(extraRoot, target, unbakedParent, hasChildren, ctx)) return;
    }

    for (let fi = this.callStack.length - 1; fi >= 0; fi--) {
      const slots = this.callStack[fi].slots;
      for (let si = 0; si < slots.length; si++) {
        const val = slots[si];
        if (val !== undefined && (val.kind === 'object' || val.kind === 'list')) {
          if (this.isSingleWidgetReachableFrom(val, target, unbakedParent, hasChildren, ctx)) return;
        }
      }
    }

    for (const val of this.globals.values()) {
      if (val.kind === 'object' || val.kind === 'list') {
        if (this.isSingleWidgetReachableFrom(val, target, unbakedParent, hasChildren, ctx)) return;
      }
    }

    target.parentWidget?.removeChild(target);
  }

  private detachUnreachableWidgets(candidates: Set<PWidget>, extraRoot?: PeblValue): void {
    if (candidates.size === 0) return;
    if (candidates.size === 1) {
      const only = candidates.values().next().value;
      if (only) this.detachIfUnreachableSingle(only, extraRoot);
      return;
    }

    const remaining = new Set<PWidget>();
    let unbakedParents: Map<PCanvas, PWidget[]> | null = null;
    let anyCandidateHasChildren = false;

    for (const w of candidates) {
      if (w.parentWidget === null) continue;
      remaining.add(w);
      if (w.children.length > 0) anyCandidateHasChildren = true;
      if (w.parentWidget instanceof PCanvas && !w.parentWidget.baked) {
        if (!unbakedParents) unbakedParents = new Map();
        let children = unbakedParents.get(w.parentWidget);
        if (!children) {
          children = [];
          unbakedParents.set(w.parentWidget, children);
        }
        children.push(w);
      }
    }
    if (remaining.size === 0) return;

    const ctx: { visitedObjs: Set<object> | null; visitedLists: Set<PeblValue[]> | null } = {
      visitedObjs: null,
      visitedLists: null,
    };

    const markMatched = (obj: PeblObjectBase): boolean => {
      if (remaining.delete(obj as PWidget) && remaining.size === 0) return true;
      if (unbakedParents && obj instanceof PCanvas) {
        const children = unbakedParents.get(obj);
        if (children) {
          for (let i = 0; i < children.length; i++) remaining.delete(children[i]);
          unbakedParents.delete(obj);
          if (remaining.size === 0) return true;
        }
      }
      if ((anyCandidateHasChildren || unbakedParents !== null) && obj instanceof PWidget) {
        let p = obj.parentWidget;
        while (p) {
          if (remaining.delete(p) && remaining.size === 0) return true;
          if (unbakedParents && p instanceof PCanvas) {
            const children = unbakedParents.get(p);
            if (children) {
              for (let i = 0; i < children.length; i++) remaining.delete(children[i]);
              unbakedParents.delete(p);
              if (remaining.size === 0) return true;
            }
          }
          p = p.parentWidget;
        }
      }
      return false;
    };

    const visit = (val: PeblValue): boolean => {
      if (val.kind === 'object') {
        const obj = val.obj;
        if (markMatched(obj)) return true;
        if (obj.mayHaveWidgetProps === false && !isNonContainerPropTainted()) return false;
        if (!ctx.visitedObjs) ctx.visitedObjs = new Set();
        if (ctx.visitedObjs.has(obj)) return false;
        ctx.visitedObjs.add(obj);
        for (const [key, propVal] of obj.props.entries()) {
          if (key === 'PARENT') continue;
          if (propVal.kind === 'object' || propVal.kind === 'list') {
            if (visit(propVal)) return true;
          }
        }
        return false;
      }
      if (val.kind === 'list') {
        const flags = val.flags;
        const nestedEpoch = getListNestedObjEpoch();
        if (flags !== undefined && (flags & LIST_MAY_CONTAIN_OBJ) === 0) {
          if ((flags & LIST_HAS_SUBLIST) === 0 || val.cleanEpoch === nestedEpoch) return false;
        }
        if (!ctx.visitedLists) ctx.visitedLists = new Set();
        if (ctx.visitedLists.has(val.items)) return false;
        ctx.visitedLists.add(val.items);
        const items = val.items;
        const len = items.length;
        const isStaleClean = flags !== undefined && (flags & LIST_MAY_CONTAIN_OBJ) === 0;
        let sawObj = false;
        let sawCycle = false;
        for (let i = 0; i < len; i++) {
          const item = items[i];
          if (item.kind === 'object') {
            sawObj = true;
            if (visit(item)) {
              if (isStaleClean) val.flags = flags! | LIST_MAY_CONTAIN_OBJ;
              return true;
            }
          } else if (item.kind === 'list') {
            if (ctx.visitedLists.has(item.items)) {
              sawCycle = true;
              continue;
            }
            if (visit(item)) {
              if (isStaleClean && (item.flags === undefined || (item.flags & LIST_MAY_CONTAIN_OBJ) !== 0)) {
                val.flags = flags! | LIST_MAY_CONTAIN_OBJ;
              }
              return true;
            }
            if (isStaleClean) {
              if (item.flags === undefined || (item.flags & LIST_MAY_CONTAIN_OBJ) !== 0) {
                sawObj = true;
              } else if ((item.flags & LIST_HAS_SUBLIST) !== 0 && item.cleanEpoch !== nestedEpoch) {
                sawCycle = true;
              }
            }
          }
        }
        if (isStaleClean) {
          if (sawObj) val.flags = flags! | LIST_MAY_CONTAIN_OBJ;
          else if (!sawCycle) val.cleanEpoch = nestedEpoch;
        }
        return false;
      }
      return false;
    };

    if (extraRoot !== undefined && (extraRoot.kind === 'object' || extraRoot.kind === 'list')) {
      if (visit(extraRoot)) return;
    }

    for (let fi = this.callStack.length - 1; fi >= 0; fi--) {
      const slots = this.callStack[fi].slots;
      for (let si = 0; si < slots.length; si++) {
        const val = slots[si];
        if (val !== undefined && (val.kind === 'object' || val.kind === 'list')) {
          if (visit(val)) return;
        }
      }
    }

    for (const val of this.globals.values()) {
      if (val.kind === 'object' || val.kind === 'list') {
        if (visit(val)) return;
      }
    }

    for (const w of remaining) {
      w.parentWidget?.removeChild(w);
    }
  }

  private isDirectlyEscaped(val: PeblValue, retVal: PeblValue, callerFrame: EvalFrame | undefined): boolean {
    if (val.kind === 'object') {
      const obj = val.obj;
      if (retVal.kind === 'object' && retVal.obj === obj) return true;
      if (callerFrame !== undefined) {
        const cSlots = callerFrame.slots;
        for (let i = 0; i < cSlots.length; i++) {
          const cv = cSlots[i];
          if (cv !== undefined && cv.kind === 'object' && cv.obj === obj) return true;
        }
      }
      for (const gv of this.globals.values()) {
        if (gv.kind === 'object' && gv.obj === obj) return true;
      }
      return false;
    }
    if (val.kind === 'list') {
      const items = val.items;
      if (retVal.kind === 'list' && retVal.items === items) return true;
      if (callerFrame !== undefined) {
        const cSlots = callerFrame.slots;
        for (let i = 0; i < cSlots.length; i++) {
          const cv = cSlots[i];
          if (cv !== undefined && cv.kind === 'list' && cv.items === items) return true;
        }
      }
      for (const gv of this.globals.values()) {
        if (gv.kind === 'list' && gv.items === items) return true;
      }
    }
    return false;
  }

  private detachUnreachableFrameWidgets(slots: Array<PeblValue | undefined>, retVal: PeblValue): void {
    const callerFrame = this.callStack[this.callStack.length - 1];
    const collector: {
      single: PWidget | null;
      multi: Set<PWidget> | null;
      visitedObjs: Set<object> | null;
      visitedLists: Set<PeblValue[]> | null;
    } = {
      single: null,
      multi: null,
      visitedObjs: null,
      visitedLists: null,
    };
    for (let i = 0; i < slots.length; i++) {
      const val = slots[i];
      if (val === undefined) continue;
      if (val.kind === 'object') {
        if (
          val.obj.objectType === 'window' &&
          val.obj.mayHaveWidgetProps === false &&
          !isNonContainerPropTainted()
        ) {
          continue;
        }
        if (this.isDirectlyEscaped(val, retVal, callerFrame)) continue;
        this.collectCandidatesFromValue(val, collector);
      } else if (val.kind === 'list') {
        if (!listMayContainObjFast(val)) continue;
        if (this.isDirectlyEscaped(val, retVal, callerFrame)) continue;
        this.collectCandidatesFromValue(val, collector);
      }
    }
    if (collector.single !== null) {
      this.detachIfUnreachableSingle(collector.single, retVal);
    } else if (collector.multi !== null) {
      this.detachUnreachableWidgets(collector.multi, retVal);
    }
  }

  private maybeDetachReplacedValue(prev: PeblValue, next: PeblValue): void {
    if (getAttachedWidgetCount() === 0) return;
    if (prev.kind === 'object') {
      const prevObj = prev.obj;
      if (next.kind === 'object' && next.obj === prevObj) return;
      if (prevObj.mayHaveWidgetProps === false && !isNonContainerPropTainted()) {
        if (prevObj instanceof PWidget && prevObj.objectType !== 'window' && prevObj.parentWidget !== null) {
          this.detachIfUnreachableSingle(prevObj);
        }
        return;
      }
      const collector: {
        single: PWidget | null;
        multi: Set<PWidget> | null;
        visitedObjs: Set<object> | null;
        visitedLists: Set<PeblValue[]> | null;
      } = {
        single: null,
        multi: null,
        visitedObjs: null,
        visitedLists: null,
      };
      this.collectCandidatesFromValue(prev, collector);
      if (collector.single !== null) {
        this.detachIfUnreachableSingle(collector.single);
      } else if (collector.multi !== null) {
        this.detachUnreachableWidgets(collector.multi);
      }
      return;
    }
    if (prev.kind === 'list') {
      if (
        next.kind === 'list' &&
        (next.items === prev.items ||
          (next.supersetOfId !== undefined && next.supersetOfId !== 0 && next.supersetOfId === prev.listId))
      ) {
        return;
      }
      if (!listMayContainObjFast(prev)) return;
      const collector: {
        single: PWidget | null;
        multi: Set<PWidget> | null;
        visitedObjs: Set<object> | null;
        visitedLists: Set<PeblValue[]> | null;
      } = {
        single: null,
        multi: null,
        visitedObjs: null,
        visitedLists: null,
      };
      this.collectCandidatesFromValue(prev, collector);
      if (collector.single !== null) {
        this.detachIfUnreachableSingle(collector.single);
      } else if (collector.multi !== null) {
        this.detachUnreachableWidgets(collector.multi);
      }
    }
  }

  private readDottedVar(v: CompiledVar, frame: EvalFrame): PeblValue {
    let val: PeblValue = v.isGlobal
      ? (this.globals.get(v.baseKey) ?? PEBL_UNDEF)
      : (frame.slots[v.slot] ?? PEBL_UNDEF);
    const props = v.propKeys!;
    for (let i = 0; i < props.length; i++) {
      if (val.kind !== 'object') return PEBL_UNDEF;
      val = val.obj.props.get(props[i]) ?? PEBL_UNDEF;
    }
    return val;
  }

  private writeVar(v: CompiledVar, value: PeblValue, frame: EvalFrame): void {
    const props = v.propKeys;
    if (props === null) {
      let prev: PeblValue | undefined;
      if (v.isGlobal) {
        prev = this.globals.get(v.baseKey);
        this.globals.set(v.baseKey, value);
      } else {
        prev = frame.slots[v.slot];
        frame.slots[v.slot] = value;
      }
      if (prev !== undefined && (prev.kind === 'object' || prev.kind === 'list')) {
        this.maybeDetachReplacedValue(prev, value);
      }
      return;
    }

    const cur: PeblValue | undefined = v.isGlobal
      ? this.globals.get(v.baseKey)
      : frame.slots[v.slot];
    if (cur === undefined || cur.kind !== 'object') {
      throw new PeblRuntimeError(
        `Cannot set property "${v.raw.parts.slice(1).join('.')}" on non-object "${v.raw.parts[0]}"`,
        v.raw.loc.file,
        v.raw.loc.line,
        v.raw.loc.column,
      );
    }
    let targetObj = cur.obj;
    for (let i = 0; i < props.length - 1; i++) {
      const next: PeblValue = targetObj.props.get(props[i]) ?? PEBL_UNDEF;
      if (next.kind !== 'object') {
        throw new PeblRuntimeError(
          `Cannot traverse property "${v.raw.parts[i + 1]}" on non-object in "${v.raw.name}"`,
          v.raw.loc.file,
          v.raw.loc.line,
          v.raw.loc.column,
        );
      }
      targetObj = next.obj;
    }
    const lastKey = props[props.length - 1];
    const prevProp = targetObj.getProperty(lastKey);
    targetObj.setProperty(lastKey, value);
    if (prevProp.kind === 'object' || prevProp.kind === 'list') {
      this.maybeDetachReplacedValue(prevProp, value);
    }
  }

  private throwBuiltinArityError(builtin: BuiltinMeta, argCount: number, loc: SourceLoc): never {
    throw new PeblRuntimeError(
      `Built-in function [${builtin.name}] expects ${builtin.minArgs === builtin.maxArgs ? builtin.minArgs : `${builtin.minArgs}–${builtin.maxArgs}`} argument(s), got ${argCount}`,
      loc.file,
      loc.line,
      loc.column,
    );
  }

  private throwWhileLimitError(stmt: CompiledWhileStmt): never {
    throw new PeblRuntimeError(
      `While loop exceeded safety limit (${this.maxLoopIterations} iterations)`,
      stmt.loc.file,
      stmt.loc.line,
      stmt.loc.column,
    );
  }

  private resolveCallCache(expr: CompiledCallExpr): void {
    const clean = expr.cleanUpper;
    if (expr.forceBuiltin) {
      const b = BUILTIN_MAP.get(clean);
      if (b !== undefined) {
        expr.cachedUserFn = undefined;
        expr.cachedBuiltin = b;
        expr.cachedVersion = this.programVersion;
        return;
      }
    }
    const stdlibIntrinsic = this.activeStdlibIntrinsics.get(clean);
    if (stdlibIntrinsic !== undefined) {
      expr.cachedUserFn = undefined;
      expr.cachedBuiltin = stdlibIntrinsic;
      expr.cachedVersion = this.programVersion;
      return;
    }
    const userFn = this.compiledFunctions.get(clean);
    if (userFn !== undefined) {
      expr.cachedUserFn = userFn;
      expr.cachedBuiltin = undefined;
      expr.cachedVersion = this.programVersion;
      return;
    }
    expr.cachedUserFn = undefined;
    expr.cachedBuiltin = BUILTIN_MAP.get(clean);
    expr.cachedVersion = this.programVersion;
  }

  async invokeFunction(
    rawName: string,
    args: PeblValue[],
    loc: { file: string; line: number; column: number },
  ): Promise<PeblValue> {
    const forceBuiltin = rawName.charCodeAt(0) === 58;
    const clean = (forceBuiltin ? rawName.slice(1) : rawName).toUpperCase();
    const res = this.invokeByCleanNameSync(rawName, clean, forceBuiltin, args, loc);
    return isThenableVal(res) ? await res : res;
  }

  private invokeCallExprSync(expr: CompiledCallExpr, args: PeblValue[]): PeblValue | Promise<PeblValue> {
    if (this.abortSignal !== undefined && this.abortSignal.aborted) {
      throw new DOMException('Experiment aborted', 'AbortError');
    }

    // Upstream Evaluator.cpp:1381-1405: CustomObject string method override on first arg
    if (!expr.forceBuiltin && args.length > 0 && args[0].kind === 'object' && args[0].obj instanceof PCustomObject) {
      const override = args[0].obj.props.get(expr.cleanUpper);
      if (override !== undefined && override.kind === 'string' && override.value.trim().length > 0) {
        const targetName = override.value.trim().toUpperCase();
        if (targetName !== expr.cleanUpper) {
          return this.invokeResolvedSync(expr.rawName, targetName, false, args, expr.loc);
        }
      }
    }

    if (expr.cachedVersion !== this.programVersion) {
      this.resolveCallCache(expr);
    }

    const userFn = expr.cachedUserFn;
    if (userFn !== undefined) {
      return this.invokeUserFunctionSync(userFn, args);
    }

    const builtin = expr.cachedBuiltin;
    if (builtin !== undefined) {
      if (!expr.forceBuiltin && (args.length < builtin.minArgs || args.length > builtin.maxArgs)) {
        this.throwBuiltinArityError(builtin, args.length, expr.loc);
      }
      return builtin.fn(args, this.ctx);
    }

    throw new PeblRuntimeError(`Function [${expr.rawName}] is not defined`, expr.loc.file, expr.loc.line, expr.loc.column);
  }

  private invokeByCleanNameSync(
    rawName: string,
    clean: string,
    forceBuiltin: boolean,
    args: PeblValue[],
    loc: SourceLoc,
  ): PeblValue | Promise<PeblValue> {
    if (this.abortSignal !== undefined && this.abortSignal.aborted) {
      throw new DOMException('Experiment aborted', 'AbortError');
    }

    if (!forceBuiltin && args.length > 0 && args[0].kind === 'object' && args[0].obj instanceof PCustomObject) {
      const override = args[0].obj.props.get(clean);
      if (override !== undefined && override.kind === 'string' && override.value.trim().length > 0) {
        const targetName = override.value.trim().toUpperCase();
        if (targetName !== clean) {
          clean = targetName;
        }
      }
    }

    return this.invokeResolvedSync(rawName, clean, forceBuiltin, args, loc);
  }

  private invokeResolvedSync(
    rawName: string,
    clean: string,
    forceBuiltin: boolean,
    args: PeblValue[],
    loc: SourceLoc,
  ): PeblValue | Promise<PeblValue> {
    // Match upstream Loader: user-defined functions take precedence over built-ins unless explicitly ':'-prefixed
    if (forceBuiltin) {
      const forcedBuiltin = BUILTIN_MAP.get(clean);
      if (forcedBuiltin !== undefined) {
        return forcedBuiltin.fn(args, this.ctx);
      }
    }

    const stdlibIntrinsic = this.activeStdlibIntrinsics.get(clean);
    if (stdlibIntrinsic !== undefined) {
      if (args.length < stdlibIntrinsic.minArgs || args.length > stdlibIntrinsic.maxArgs) {
        this.throwBuiltinArityError(stdlibIntrinsic, args.length, loc);
      }
      return stdlibIntrinsic.fn(args, this.ctx);
    }

    const userFn = this.compiledFunctions.get(clean);
    if (userFn !== undefined) {
      return this.invokeUserFunctionSync(userFn, args);
    }

    const builtin = BUILTIN_MAP.get(clean);
    if (builtin !== undefined) {
      if (args.length < builtin.minArgs || args.length > builtin.maxArgs) {
        this.throwBuiltinArityError(builtin, args.length, loc);
      }
      return builtin.fn(args, this.ctx);
    }

    throw new PeblRuntimeError(`Function [${rawName}] is not defined`, loc.file, loc.line, loc.column);
  }

  private invokeUserFunctionSync(userFn: CompiledFunction, args: PeblValue[]): PeblValue | Promise<PeblValue> {
    const slots = allocSlots(userFn.slotCount);
    const frame: EvalFrame = {
      fn: userFn,
      slots,
      flow: FLOW_NONE,
      returnValue: PEBL_ONE,
    };
    this.callStack.push(frame);
    try {
      // Bind arguments & evaluate defaults at CALL-TIME (critical for `lang:gLanguage` in pebl-lib!)
      const params = userFn.params;
      for (let i = 0; i < params.length; i++) {
        const param = params[i];
        let val: PeblValue;
        if (i < args.length) {
          val = args[i];
        } else if (param.defaultExpr !== undefined) {
          const dv = param.defaultExpr.pureSync
            ? this.evalPureExpr(param.defaultExpr, frame)
            : this.evalExprSync(param.defaultExpr, frame);
          if (!param.defaultExpr.pureSync && isThenableVal(dv)) {
            return this.finishUserCallParamsAsync(frame, i, dv, args);
          }
          val = dv as PeblValue;
        } else {
          val = PEBL_UNDEF;
        }
        if (param.isGlobal) {
          this.globals.set(param.upperName, val);
        } else {
          slots[param.slot] = val;
        }
      }

      const bodyRes = this.execBlockSync(userFn.body, frame);
      if (bodyRes !== undefined) {
        return this.finishUserCallBodyAsync(frame, bodyRes);
      }
    } catch (err) {
      this.callStack.pop();
      throw err;
    }
    return this.finishUserCallSync(frame);
  }

  private finishUserCallSync(frame: EvalFrame): PeblValue {
    this.callStack.pop();
    // PEBL implicit return value is 1 (see grammar.y line 206)
    const retVal = frame.flow === FLOW_RETURN ? frame.returnValue : PEBL_ONE;
    if (frame.fn.upperName !== 'START' && frame.slots.length > 0 && getAttachedWidgetCount() > 0) {
      this.detachUnreachableFrameWidgets(frame.slots, retVal);
    }
    return retVal;
  }

  private async finishUserCallParamsAsync(
    frame: EvalFrame,
    paramIdx: number,
    pending: Promise<PeblValue>,
    args: PeblValue[],
  ): Promise<PeblValue> {
    try {
      const params = frame.fn.params;
      const p0 = params[paramIdx];
      const v0 = await pending;
      if (p0.isGlobal) {
        this.globals.set(p0.upperName, v0);
      } else {
        frame.slots[p0.slot] = v0;
      }

      for (let i = paramIdx + 1; i < params.length; i++) {
        const param = params[i];
        let val: PeblValue;
        if (i < args.length) {
          val = args[i];
        } else if (param.defaultExpr !== undefined) {
          const dv = this.evalExprSync(param.defaultExpr, frame);
          val = isThenableVal(dv) ? await dv : dv;
        } else {
          val = PEBL_UNDEF;
        }
        if (param.isGlobal) {
          this.globals.set(param.upperName, val);
        } else {
          frame.slots[param.slot] = val;
        }
      }

      const bodyRes = this.execBlockSync(frame.fn.body, frame);
      if (bodyRes !== undefined) {
        await bodyRes;
      }
    } catch (err) {
      this.callStack.pop();
      throw err;
    }
    return this.finishUserCallSync(frame);
  }

  private async finishUserCallBodyAsync(frame: EvalFrame, pendingBody: Promise<void>): Promise<PeblValue> {
    try {
      await pendingBody;
    } catch (err) {
      this.callStack.pop();
      throw err;
    }
    return this.finishUserCallSync(frame);
  }

  private execBlockSync(stmts: readonly CompiledStmt[], frame: EvalFrame): void | Promise<void> {
    const len = stmts.length;
    for (let i = 0; i < len; i++) {
      const r = this.execStmtSync(stmts[i], frame);
      if (r !== undefined) {
        return this.finishBlockAsync(stmts, i + 1, r, frame);
      }
      if (frame.flow !== FLOW_NONE) return;
    }
  }

  private async finishBlockAsync(
    stmts: readonly CompiledStmt[],
    nextIdx: number,
    pending: Promise<void>,
    frame: EvalFrame,
  ): Promise<void> {
    await pending;
    if (frame.flow !== FLOW_NONE) return;
    for (let i = nextIdx; i < stmts.length; i++) {
      const r = this.execStmtSync(stmts[i], frame);
      if (r !== undefined) await r;
      if (frame.flow !== FLOW_NONE) return;
    }
  }

  private execStmtSync(stmt: CompiledStmt, frame: EvalFrame): void | Promise<void> {
    if (this.abortSignal !== undefined && this.abortSignal.aborted) {
      throw new DOMException('Experiment aborted', 'AbortError');
    }
    // Periodically yield on a time budget so UI stays responsive on tight CPU loops
    if ((++this.stepCount & YIELD_CHECK_MASK) === 0 && nowMs() - this.sliceStart >= this.yieldBudgetMs) {
      return this.yieldAndExecStmtAsync(stmt, frame);
    }
    return this.execStmtBodySync(stmt, frame);
  }

  private async yieldAndExecStmtAsync(stmt: CompiledStmt, frame: EvalFrame): Promise<void> {
    await this.yieldToEventLoop();
    this.sliceStart = nowMs();
    if (this.abortSignal !== undefined && this.abortSignal.aborted) {
      throw new DOMException('Experiment aborted', 'AbortError');
    }
    const r = this.execStmtBodySync(stmt, frame);
    if (r !== undefined) await r;
  }

  private execStmtBodySync(stmt: CompiledStmt, frame: EvalFrame): void | Promise<void> {
    switch (stmt.tag) {
      case STMT_ASSIGN_LOCAL: {
        let val: PeblValue;
        if (stmt.valuePure) {
          val = this.evalPureExpr(stmt.value, frame);
        } else {
          const r = this.evalExprSync(stmt.value, frame);
          if (isThenableVal(r)) return this.finishAssignLocalAsync(stmt.slot, r, frame);
          val = r;
        }
        const slots = frame.slots;
        const prev = slots[stmt.slot];
        slots[stmt.slot] = val;
        if (prev !== undefined && (prev.kind === 'object' || prev.kind === 'list')) {
          this.maybeDetachReplacedValue(prev, val);
        }
        return;
      }
      case STMT_ASSIGN: {
        let val: PeblValue;
        if (stmt.valuePure) {
          val = this.evalPureExpr(stmt.value, frame);
        } else {
          const r = this.evalExprSync(stmt.value, frame);
          if (isThenableVal(r)) return this.finishAssignAsync(stmt.target, r, frame);
          val = r;
        }
        this.writeVar(stmt.target, val, frame);
        return;
      }
      case STMT_EXPR: {
        const val = this.evalExprSync(stmt.expr, frame);
        if (isThenableVal(val)) return this.finishExprStmtAsync(val);
        return;
      }
      case STMT_RETURN: {
        let val: PeblValue;
        if (stmt.valuePure) {
          val = this.evalPureExpr(stmt.value, frame);
        } else {
          const r = this.evalExprSync(stmt.value, frame);
          if (isThenableVal(r)) return this.finishReturnAsync(r, frame);
          val = r;
        }
        frame.returnValue = val;
        frame.flow = FLOW_RETURN;
        return;
      }
      case STMT_BREAK: {
        frame.flow = FLOW_BREAK;
        return;
      }
      case STMT_IF: {
        const branches = stmt.branches;
        for (let i = 0; i < branches.length; i++) {
          const br = branches[i];
          let cond: PeblValue;
          if (br.condPure) {
            cond = this.evalPureExpr(br.condition, frame);
          } else {
            const c = this.evalExprSync(br.condition, frame);
            if (isThenableVal(c)) {
              return this.finishIfAsync(stmt, i, c, frame);
            }
            cond = c;
          }
          if (toBool(cond)) {
            return this.execBlockSync(br.body, frame);
          }
        }
        if (stmt.elseBody !== undefined) {
          return this.execBlockSync(stmt.elseBody, frame);
        }
        return;
      }
      case STMT_WHILE: {
        let iter = 0;
        const condPure = stmt.condPure;
        const condExpr = stmt.condition;
        const body = stmt.body;
        const limit = this.maxLoopIterations;
        while (true) {
          let cond: PeblValue;
          if (condPure) {
            cond = this.evalPureExpr(condExpr, frame);
          } else {
            const c = this.evalExprSync(condExpr, frame);
            if (isThenableVal(c)) {
              return this.continueWhileAsync(stmt, frame, { iter, phase: 1 }, c);
            }
            cond = c;
          }
          if (!toBool(cond)) return;
          if (++iter > limit) {
            this.throwWhileLimitError(stmt);
          }
          const b = this.execBlockSync(body, frame);
          if (b !== undefined) {
            return this.continueWhileAsync(stmt, frame, { iter, phase: 2 }, b);
          }
          if (frame.flow !== FLOW_NONE) {
            if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
            return;
          }
        }
      }
      case STMT_LOOP: {
        const iterable = stmt.iterable.pureSync
          ? this.evalPureExpr(stmt.iterable, frame)
          : this.evalExprSync(stmt.iterable, frame);
        if (!stmt.iterable.pureSync && isThenableVal(iterable)) {
          return this.finishLoopIterableAsync(stmt, iterable, frame);
        }
        return this.runLoopSync(stmt, frame, iterable as PeblValue);
      }
    }
  }

  private async finishAssignLocalAsync(slot: number, pending: Promise<PeblValue>, frame: EvalFrame): Promise<void> {
    const val = await pending;
    const prev = frame.slots[slot];
    frame.slots[slot] = val;
    if (prev !== undefined && (prev.kind === 'object' || prev.kind === 'list')) {
      this.maybeDetachReplacedValue(prev, val);
    }
  }

  private async finishAssignAsync(target: CompiledVar, pending: Promise<PeblValue>, frame: EvalFrame): Promise<void> {
    this.writeVar(target, await pending, frame);
  }

  private async finishExprStmtAsync(pending: Promise<PeblValue>): Promise<void> {
    await pending;
  }

  private async finishReturnAsync(pending: Promise<PeblValue>, frame: EvalFrame): Promise<void> {
    frame.returnValue = await pending;
    frame.flow = FLOW_RETURN;
  }

  private async finishIfAsync(
    stmt: CompiledIfStmt,
    branchIdx: number,
    pendingCond: Promise<PeblValue>,
    frame: EvalFrame,
  ): Promise<void> {
    const branches = stmt.branches;
    if (toBool(await pendingCond)) {
      const b = this.execBlockSync(branches[branchIdx].body, frame);
      if (b !== undefined) await b;
      return;
    }
    for (let i = branchIdx + 1; i < branches.length; i++) {
      const br = branches[i];
      const cond = br.condPure ? this.evalPureExpr(br.condition, frame) : this.evalExprSync(br.condition, frame);
      const condVal = !br.condPure && isThenableVal(cond) ? await cond : (cond as PeblValue);
      if (toBool(condVal)) {
        const b = this.execBlockSync(br.body, frame);
        if (b !== undefined) await b;
        return;
      }
    }
    if (stmt.elseBody !== undefined) {
      const b = this.execBlockSync(stmt.elseBody, frame);
      if (b !== undefined) await b;
    }
  }

  // Non-async inner slice for resumed while loops so post-yield iterations run at full sync speed
  private runWhileSliceSync(
    stmt: CompiledWhileStmt,
    frame: EvalFrame,
    state: WhileAsyncState,
  ): Promise<unknown> | undefined {
    const condPure = stmt.condPure;
    const condExpr = stmt.condition;
    const body = stmt.body;
    const limit = this.maxLoopIterations;
    let iter = state.iter;
    while (true) {
      let cond: PeblValue;
      if (condPure) {
        cond = this.evalPureExpr(condExpr, frame);
      } else {
        const c = this.evalExprSync(condExpr, frame);
        if (isThenableVal(c)) {
          state.iter = iter;
          state.phase = 1;
          return c;
        }
        cond = c;
      }
      if (!toBool(cond)) {
        state.iter = iter;
        return undefined;
      }
      if (++iter > limit) {
        this.throwWhileLimitError(stmt);
      }
      const b = this.execBlockSync(body, frame);
      if (b !== undefined) {
        state.iter = iter;
        state.phase = 2;
        return b;
      }
      if (frame.flow !== FLOW_NONE) {
        if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
        state.iter = iter;
        return undefined;
      }
    }
  }

  private async continueWhileAsync(
    stmt: CompiledWhileStmt,
    frame: EvalFrame,
    state: WhileAsyncState,
    pending: Promise<unknown>,
  ): Promise<void> {
    while (true) {
      if (state.phase === 1) {
        const condVal = (await pending) as PeblValue;
        if (!toBool(condVal)) return;
        if (++state.iter > this.maxLoopIterations) {
          this.throwWhileLimitError(stmt);
        }
        const b = this.execBlockSync(stmt.body, frame);
        if (b !== undefined) {
          pending = b;
          state.phase = 2;
          continue;
        }
        if (frame.flow !== FLOW_NONE) {
          if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
          return;
        }
      } else {
        await pending;
        if (frame.flow !== FLOW_NONE) {
          if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
          return;
        }
      }
      const next = this.runWhileSliceSync(stmt, frame, state);
      if (next === undefined) return;
      pending = next;
    }
  }

  private async finishLoopIterableAsync(
    stmt: CompiledLoopStmt,
    pendingIterable: Promise<PeblValue>,
    frame: EvalFrame,
  ): Promise<void> {
    const iterable = await pendingIterable;
    const r = this.runLoopSync(stmt, frame, iterable);
    if (r !== undefined) await r;
  }

  private runLoopSync(stmt: CompiledLoopStmt, frame: EvalFrame, iterable: PeblValue): void | Promise<void> {
    const localSlot = stmt.simpleLocalSlot;
    const body = stmt.body;
    if (iterable.kind === 'list') {
      const items = iterable.items;
      const slots = frame.slots;
      if (localSlot >= 0) {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const prev = slots[localSlot];
          slots[localSlot] = item;
          if (prev !== undefined && (prev.kind === 'object' || prev.kind === 'list')) {
            this.maybeDetachReplacedValue(prev, item);
          }
          const b = this.execBlockSync(body, frame);
          if (b !== undefined) {
            return this.continueListLoopAsync(stmt, frame, items, { index: i + 1 }, b);
          }
          if (frame.flow !== FLOW_NONE) {
            if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
            return;
          }
        }
      } else {
        for (let i = 0; i < items.length; i++) {
          this.writeVar(stmt.variable, items[i], frame);
          const b = this.execBlockSync(body, frame);
          if (b !== undefined) {
            return this.continueListLoopAsync(stmt, frame, items, { index: i + 1 }, b);
          }
          if (frame.flow !== FLOW_NONE) {
            if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
            return;
          }
        }
      }
      return;
    }
    if (iterable.kind === 'int' || iterable.kind === 'float') {
      // Upstream PEBL expands loop(i, N) to 1..N (empty if N <= 0) — iterate directly without allocating an array
      const count = Math.floor(iterable.value);
      const slots = frame.slots;
      if (localSlot >= 0) {
        for (let k = 1; k <= count; k++) {
          const val = pInt(k);
          const prev = slots[localSlot];
          slots[localSlot] = val;
          if (prev !== undefined && (prev.kind === 'object' || prev.kind === 'list')) {
            this.maybeDetachReplacedValue(prev, val);
          }
          const b = this.execBlockSync(body, frame);
          if (b !== undefined) {
            return this.continueNumericLoopAsync(stmt, frame, count, { index: k + 1 }, b);
          }
          if (frame.flow !== FLOW_NONE) {
            if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
            return;
          }
        }
      } else {
        for (let k = 1; k <= count; k++) {
          this.writeVar(stmt.variable, pInt(k), frame);
          const b = this.execBlockSync(body, frame);
          if (b !== undefined) {
            return this.continueNumericLoopAsync(stmt, frame, count, { index: k + 1 }, b);
          }
          if (frame.flow !== FLOW_NONE) {
            if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
            return;
          }
        }
      }
      return;
    }
    throw new PeblRuntimeError(
      `loop() requires a list or integer, got ${iterable.kind}`,
      stmt.loc.file,
      stmt.loc.line,
      stmt.loc.column,
    );
  }

  private runListLoopSliceSync(
    stmt: CompiledLoopStmt,
    frame: EvalFrame,
    items: PeblValue[],
    state: LoopAsyncState,
  ): Promise<void> | undefined {
    const localSlot = stmt.simpleLocalSlot;
    const body = stmt.body;
    const slots = frame.slots;
    for (let i = state.index; i < items.length; i++) {
      const item = items[i];
      if (localSlot >= 0) {
        const prev = slots[localSlot];
        slots[localSlot] = item;
        if (prev !== undefined && (prev.kind === 'object' || prev.kind === 'list')) {
          this.maybeDetachReplacedValue(prev, item);
        }
      } else {
        this.writeVar(stmt.variable, item, frame);
      }
      const b = this.execBlockSync(body, frame);
      if (b !== undefined) {
        state.index = i + 1;
        return b;
      }
      if (frame.flow !== FLOW_NONE) {
        if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
        return undefined;
      }
    }
    return undefined;
  }

  private async continueListLoopAsync(
    stmt: CompiledLoopStmt,
    frame: EvalFrame,
    items: PeblValue[],
    state: LoopAsyncState,
    pending: Promise<void>,
  ): Promise<void> {
    while (true) {
      await pending;
      if (frame.flow !== FLOW_NONE) {
        if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
        return;
      }
      const next = this.runListLoopSliceSync(stmt, frame, items, state);
      if (next === undefined) return;
      pending = next;
    }
  }

  private runNumericLoopSliceSync(
    stmt: CompiledLoopStmt,
    frame: EvalFrame,
    count: number,
    state: LoopAsyncState,
  ): Promise<void> | undefined {
    const localSlot = stmt.simpleLocalSlot;
    const body = stmt.body;
    const slots = frame.slots;
    for (let k = state.index; k <= count; k++) {
      const val = pInt(k);
      if (localSlot >= 0) {
        const prev = slots[localSlot];
        slots[localSlot] = val;
        if (prev !== undefined && (prev.kind === 'object' || prev.kind === 'list')) {
          this.maybeDetachReplacedValue(prev, val);
        }
      } else {
        this.writeVar(stmt.variable, val, frame);
      }
      const b = this.execBlockSync(body, frame);
      if (b !== undefined) {
        state.index = k + 1;
        return b;
      }
      if (frame.flow !== FLOW_NONE) {
        if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
        return undefined;
      }
    }
    return undefined;
  }

  private async continueNumericLoopAsync(
    stmt: CompiledLoopStmt,
    frame: EvalFrame,
    count: number,
    state: LoopAsyncState,
    pending: Promise<void>,
  ): Promise<void> {
    while (true) {
      await pending;
      if (frame.flow !== FLOW_NONE) {
        if (frame.flow === FLOW_BREAK) frame.flow = FLOW_NONE;
        return;
      }
      const next = this.runNumericLoopSliceSync(stmt, frame, count, state);
      if (next === undefined) return;
      pending = next;
    }
  }

  // Strictly synchronous expression evaluator for call-free subtrees (zero thenable checks!)
  private evalPureExpr(expr: CompiledExpr, frame: EvalFrame): PeblValue {
    switch (expr.tag) {
      case EXPR_LIT:
        return expr.val;
      case EXPR_LOCAL:
        return frame.slots[expr.slot] ?? PEBL_UNDEF;
      case EXPR_GLOBAL:
        return this.globals.get(expr.baseKey) ?? PEBL_UNDEF;
      case EXPR_VAR:
        return this.readDottedVar(expr.v, frame);
      case EXPR_UNARY_NEG: {
        const val = this.evalPureExpr(expr.operand, frame);
        return val.kind === 'int' ? pInt(-val.value) : { kind: 'float', value: -toNumber(val) };
      }
      case EXPR_UNARY_NOT:
        return toBool(this.evalPureExpr(expr.operand, frame)) ? PEBL_ZERO : PEBL_ONE;
      case EXPR_BINARY: {
        const op = expr.op;
        if (op === OP_AND) {
          if (!toBool(this.evalPureExpr(expr.left, frame))) return PEBL_ZERO;
          return toBool(this.evalPureExpr(expr.right, frame)) ? PEBL_ONE : PEBL_ZERO;
        }
        if (op === OP_OR) {
          if (toBool(this.evalPureExpr(expr.left, frame))) return PEBL_ONE;
          return toBool(this.evalPureExpr(expr.right, frame)) ? PEBL_ONE : PEBL_ZERO;
        }
        const left = this.evalPureExpr(expr.left, frame);
        const right = this.evalPureExpr(expr.right, frame);
        return this.applyBinary(op, left, right);
      }
      case EXPR_LIST: {
        const src = expr.items;
        const n = src.length;
        if (n === 0) return { kind: 'list', items: [] };
        const items = new Array<PeblValue>(n);
        for (let i = 0; i < n; i++) {
          items[i] = this.evalPureExpr(src[i], frame);
        }
        return { kind: 'list', items };
      }
      default:
        return PEBL_UNDEF;
    }
  }

  private evalExprSync(expr: CompiledExpr, frame: EvalFrame): PeblValue | Promise<PeblValue> {
    if (expr.pureSync) {
      return this.evalPureExpr(expr, frame);
    }
    switch (expr.tag) {
      case EXPR_UNARY_NEG: {
        const val = this.evalExprSync(expr.operand, frame);
        if (isThenableVal(val)) return this.finishUnaryAsync('-', val);
        return val.kind === 'int' ? pInt(-val.value) : { kind: 'float', value: -toNumber(val) };
      }
      case EXPR_UNARY_NOT: {
        const val = this.evalExprSync(expr.operand, frame);
        if (isThenableVal(val)) return this.finishUnaryAsync('not', val);
        return toBool(val) ? PEBL_ZERO : PEBL_ONE;
      }
      case EXPR_BINARY: {
        const op = expr.op;
        if (op === OP_AND) {
          const l = this.evalExprSync(expr.left, frame);
          if (isThenableVal(l)) return this.finishAndLeftAsync(l, expr.right, frame);
          if (!toBool(l)) return PEBL_ZERO;
          const r = this.evalExprSync(expr.right, frame);
          if (isThenableVal(r)) return this.finishBoolAsync(r);
          return toBool(r) ? PEBL_ONE : PEBL_ZERO;
        }
        if (op === OP_OR) {
          const l = this.evalExprSync(expr.left, frame);
          if (isThenableVal(l)) return this.finishOrLeftAsync(l, expr.right, frame);
          if (toBool(l)) return PEBL_ONE;
          const r = this.evalExprSync(expr.right, frame);
          if (isThenableVal(r)) return this.finishBoolAsync(r);
          return toBool(r) ? PEBL_ONE : PEBL_ZERO;
        }
        const left = this.evalExprSync(expr.left, frame);
        if (isThenableVal(left)) return this.finishBinaryLeftAsync(op, left, expr.right, frame);
        const right = this.evalExprSync(expr.right, frame);
        if (isThenableVal(right)) return this.finishBinaryRightAsync(op, left, right);
        return this.applyBinary(op, left, right);
      }
      case EXPR_LIST: {
        const src = expr.items;
        const n = src.length;
        const items = new Array<PeblValue>(n);
        for (let i = 0; i < n; i++) {
          const itemExpr = src[i];
          if (itemExpr.pureSync) {
            items[i] = this.evalPureExpr(itemExpr, frame);
          } else {
            const v = this.evalExprSync(itemExpr, frame);
            if (isThenableVal(v)) {
              return this.finishListAsync(items, src, i, v, frame);
            }
            items[i] = v;
          }
        }
        return { kind: 'list', items };
      }
      case EXPR_CALL: {
        const argExprs = expr.args;
        const n = argExprs.length;
        if (n === 0) {
          return this.invokeCallExprSync(expr, EMPTY_ARGS);
        }
        const args = new Array<PeblValue>(n);
        for (let i = 0; i < n; i++) {
          const argExpr = argExprs[i];
          if (argExpr.pureSync) {
            args[i] = this.evalPureExpr(argExpr, frame);
          } else {
            const v = this.evalExprSync(argExpr, frame);
            if (isThenableVal(v)) {
              return this.finishCallArgsAsync(expr, args, i, v, frame);
            }
            args[i] = v;
          }
        }
        return this.invokeCallExprSync(expr, args);
      }
      default:
        return PEBL_UNDEF;
    }
  }

  private applyUnary(op: UnaryOp, val: PeblValue): PeblValue {
    if (op === '-') {
      return val.kind === 'int' ? pInt(-val.value) : { kind: 'float', value: -toNumber(val) };
    }
    return toBool(val) ? PEBL_ZERO : PEBL_ONE;
  }

  private applyBinary(op: number, left: PeblValue, right: PeblValue): PeblValue {
    switch (op) {
      case OP_ADD:
        if (left.kind === 'int' && right.kind === 'int') return pInt(left.value + right.value);
        if ((left.kind === 'float' || left.kind === 'int') && (right.kind === 'float' || right.kind === 'int')) {
          return pFloat(left.value + right.value);
        }
        return peblAdd(left, right);
      case OP_SUB:
        if (left.kind === 'int' && right.kind === 'int') return pInt(left.value - right.value);
        if ((left.kind === 'float' || left.kind === 'int') && (right.kind === 'float' || right.kind === 'int')) {
          return pFloat(left.value - right.value);
        }
        return peblSub(left, right);
      case OP_MUL:
        if (left.kind === 'int' && right.kind === 'int') return pInt(left.value * right.value);
        if ((left.kind === 'float' || left.kind === 'int') && (right.kind === 'float' || right.kind === 'int')) {
          return pFloat(left.value * right.value);
        }
        return peblMul(left, right);
      case OP_DIV:
        return peblDiv(left, right);
      case OP_POW:
        return peblPow(left, right);
      case OP_EQ:
        if (left.kind === 'int' && right.kind === 'int') return left.value === right.value ? PEBL_ONE : PEBL_ZERO;
        return peblEquals(left, right) ? PEBL_ONE : PEBL_ZERO;
      case OP_NE:
        if (left.kind === 'int' && right.kind === 'int') return left.value !== right.value ? PEBL_ONE : PEBL_ZERO;
        return peblEquals(left, right) ? PEBL_ZERO : PEBL_ONE;
      case OP_LT:
        if (left.kind === 'int' && right.kind === 'int') return left.value < right.value ? PEBL_ONE : PEBL_ZERO;
        return peblCompare(left, right) < 0 ? PEBL_ONE : PEBL_ZERO;
      case OP_LE:
        if (left.kind === 'int' && right.kind === 'int') return left.value <= right.value ? PEBL_ONE : PEBL_ZERO;
        return peblCompare(left, right) <= 0 ? PEBL_ONE : PEBL_ZERO;
      case OP_GT:
        if (left.kind === 'int' && right.kind === 'int') return left.value > right.value ? PEBL_ONE : PEBL_ZERO;
        return peblCompare(left, right) > 0 ? PEBL_ONE : PEBL_ZERO;
      case OP_GE:
        if (left.kind === 'int' && right.kind === 'int') return left.value >= right.value ? PEBL_ONE : PEBL_ZERO;
        return peblCompare(left, right) >= 0 ? PEBL_ONE : PEBL_ZERO;
      default:
        return PEBL_UNDEF;
    }
  }

  private async finishUnaryAsync(op: UnaryOp, pending: Promise<PeblValue>): Promise<PeblValue> {
    return this.applyUnary(op, await pending);
  }

  private async finishBoolAsync(pending: Promise<PeblValue>): Promise<PeblValue> {
    return toBool(await pending) ? PEBL_ONE : PEBL_ZERO;
  }

  private async finishAndLeftAsync(
    pendingLeft: Promise<PeblValue>,
    rightExpr: CompiledExpr,
    frame: EvalFrame,
  ): Promise<PeblValue> {
    if (!toBool(await pendingLeft)) return PEBL_ZERO;
    const r = this.evalExprSync(rightExpr, frame);
    return toBool(isThenableVal(r) ? await r : r) ? PEBL_ONE : PEBL_ZERO;
  }

  private async finishOrLeftAsync(
    pendingLeft: Promise<PeblValue>,
    rightExpr: CompiledExpr,
    frame: EvalFrame,
  ): Promise<PeblValue> {
    if (toBool(await pendingLeft)) return PEBL_ONE;
    const r = this.evalExprSync(rightExpr, frame);
    return toBool(isThenableVal(r) ? await r : r) ? PEBL_ONE : PEBL_ZERO;
  }

  private async finishBinaryLeftAsync(
    op: number,
    pendingLeft: Promise<PeblValue>,
    rightExpr: CompiledExpr,
    frame: EvalFrame,
  ): Promise<PeblValue> {
    const left = await pendingLeft;
    const r = this.evalExprSync(rightExpr, frame);
    const right = isThenableVal(r) ? await r : r;
    return this.applyBinary(op, left, right);
  }

  private async finishBinaryRightAsync(
    op: number,
    left: PeblValue,
    pendingRight: Promise<PeblValue>,
  ): Promise<PeblValue> {
    return this.applyBinary(op, left, await pendingRight);
  }

  private async finishListAsync(
    items: PeblValue[],
    src: readonly CompiledExpr[],
    idx: number,
    pending: Promise<PeblValue>,
    frame: EvalFrame,
  ): Promise<PeblValue> {
    items[idx] = await pending;
    for (let i = idx + 1; i < src.length; i++) {
      const v = this.evalExprSync(src[i], frame);
      items[i] = isThenableVal(v) ? await v : v;
    }
    return { kind: 'list', items };
  }

  private async finishCallArgsAsync(
    expr: CompiledCallExpr,
    args: PeblValue[],
    idx: number,
    pending: Promise<PeblValue>,
    frame: EvalFrame,
  ): Promise<PeblValue> {
    args[idx] = await pending;
    const argExprs = expr.args;
    for (let i = idx + 1; i < argExprs.length; i++) {
      const v = this.evalExprSync(argExprs[i], frame);
      args[i] = isThenableVal(v) ? await v : v;
    }
    const res = this.invokeCallExprSync(expr, args);
    return isThenableVal(res) ? await res : res;
  }
}
