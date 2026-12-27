import type { ExprNode, FunctionDefNode, ProgramNode, StmtNode } from './ast.js';
import { PeblSyntaxError } from './lexer.js';
import { parsePebl } from './parser.js';

export interface PeblDiagnostic {
  severity: 'error' | 'warning';
  message: string;
  file: string;
  line: number;
  column: number;
  code: string;
}

export interface ValidationResult {
  valid: boolean;
  ast?: ProgramNode;
  diagnostics: PeblDiagnostic[];
  definedFunctions: string[];
}

export interface ValidateOptions {
  file?: string;
  knownFunctions?: Iterable<string>;
}

function walkExprCalls(expr: ExprNode, visit: (name: string, line: number, col: number) => void): void {
  switch (expr.kind) {
    case 'call':
      visit(expr.name, expr.loc.line, expr.loc.column);
      for (const a of expr.args) walkExprCalls(a, visit);
      break;
    case 'binary':
      walkExprCalls(expr.left, visit);
      walkExprCalls(expr.right, visit);
      break;
    case 'unary':
      walkExprCalls(expr.operand, visit);
      break;
    case 'list':
      for (const item of expr.items) walkExprCalls(item, visit);
      break;
    default:
      break;
  }
}

function checkStmtList(
  stmts: StmtNode[],
  isTopLevelOfFn: boolean,
  file: string,
  diagnostics: PeblDiagnostic[],
  visitCall: (name: string, line: number, col: number) => void,
): void {
  stmts.forEach((stmt, idx) => {
    const isLast = idx === stmts.length - 1;
    switch (stmt.kind) {
      case 'return':
        walkExprCalls(stmt.value, visitCall);
        if (!isTopLevelOfFn || !isLast) {
          diagnostics.push({
            severity: 'error',
            code: 'NON_TERMINAL_RETURN',
            message:
              'Upstream PEBL only allows return() as the final statement of a function (single exit point).',
            file,
            line: stmt.loc.line,
            column: stmt.loc.column,
          });
        }
        break;
      case 'assign':
        walkExprCalls(stmt.value, visitCall);
        break;
      case 'expr':
        walkExprCalls(stmt.expr, visitCall);
        break;
      case 'if':
        for (const br of stmt.branches) {
          walkExprCalls(br.condition, visitCall);
          checkStmtList(br.body, false, file, diagnostics, visitCall);
        }
        if (stmt.elseBody) {
          checkStmtList(stmt.elseBody, false, file, diagnostics, visitCall);
        }
        break;
      case 'while':
        walkExprCalls(stmt.condition, visitCall);
        checkStmtList(stmt.body, false, file, diagnostics, visitCall);
        break;
      case 'loop':
        walkExprCalls(stmt.iterable, visitCall);
        checkStmtList(stmt.body, false, file, diagnostics, visitCall);
        break;
      case 'break':
        break;
    }
  });
}

export function validatePebl(source: string, opts: ValidateOptions = {}): ValidationResult {
  const file = opts.file ?? '<script>';
  const diagnostics: PeblDiagnostic[] = [];
  let ast: ProgramNode;

  try {
    ast = parsePebl(source, file);
  } catch (err) {
    if (err instanceof PeblSyntaxError) {
      diagnostics.push({
        severity: 'error',
        code: 'SYNTAX_ERROR',
        message: err.message,
        file: err.file,
        line: err.line,
        column: err.column,
      });
    } else {
      diagnostics.push({
        severity: 'error',
        code: 'PARSE_ERROR',
        message: (err as Error).message,
        file,
        line: 1,
        column: 1,
      });
    }
    return { valid: false, diagnostics, definedFunctions: [] };
  }

  const definedSet = new Set<string>();
  const definedFunctions: string[] = [];

  for (const fn of ast.functions) {
    const key = fn.name.toUpperCase();
    if (definedSet.has(key)) {
      diagnostics.push({
        severity: 'warning',
        code: 'DUPLICATE_FUNCTION',
        message: `Function "${fn.name}" is defined more than once.`,
        file,
        line: fn.loc.line,
        column: fn.loc.column,
      });
    }
    definedSet.add(key);
    definedFunctions.push(fn.name);
  }

  const known = new Set<string>(definedSet);
  if (opts.knownFunctions) {
    for (const name of opts.knownFunctions) {
      known.add(name.toUpperCase());
    }
  }

  const shouldCheckCalls = opts.knownFunctions !== undefined;
  const visitCall = (name: string, line: number, col: number) => {
    if (!shouldCheckCalls) return;
    const clean = name.replace(/^:/, '').toUpperCase();
    if (!known.has(clean)) {
      diagnostics.push({
        severity: 'error',
        code: 'UNDEFINED_FUNCTION',
        message: `Function [${name}] is not defined in built-ins, loaded libraries, or this script.`,
        file,
        line,
        column: col,
      });
    }
  };

  for (const fn of ast.functions as FunctionDefNode[]) {
    for (const p of fn.params) {
      if (p.defaultExpr) walkExprCalls(p.defaultExpr, visitCall);
    }
    checkStmtList(fn.body, true, file, diagnostics, visitCall);
  }

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  return { valid: !hasErrors, ast, diagnostics, definedFunctions };
}
