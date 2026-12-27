import type { PeblValue } from '../runtime/value.js';

export interface SourceLoc {
  file: string;
  line: number;
  column: number;
}

export interface ProgramNode {
  kind: 'program';
  functions: FunctionDefNode[];
}

export interface ParamDef {
  name: string;
  upperName: string;
  isGlobal: boolean;
  defaultExpr?: ExprNode;
  loc: SourceLoc;
}

export interface FunctionDefNode {
  kind: 'functionDef';
  name: string;
  upperName: string;
  params: ParamDef[];
  body: StmtNode[];
  loc: SourceLoc;
}

export type StmtNode =
  | AssignStmt
  | ExprStmt
  | IfStmt
  | WhileStmt
  | LoopStmt
  | ReturnStmt
  | BreakStmt;

export interface AssignStmt {
  kind: 'assign';
  target: VarRefNode;
  value: ExprNode;
  loc: SourceLoc;
}

export interface ExprStmt {
  kind: 'expr';
  expr: ExprNode;
  loc: SourceLoc;
}

export interface IfBranch {
  condition: ExprNode;
  body: StmtNode[];
  loc: SourceLoc;
}

export interface IfStmt {
  kind: 'if';
  branches: IfBranch[];
  elseBody?: StmtNode[];
  loc: SourceLoc;
}

export interface WhileStmt {
  kind: 'while';
  condition: ExprNode;
  body: StmtNode[];
  loc: SourceLoc;
}

export interface LoopStmt {
  kind: 'loop';
  variable: VarRefNode;
  iterable: ExprNode;
  body: StmtNode[];
  loc: SourceLoc;
}

export interface ReturnStmt {
  kind: 'return';
  value: ExprNode;
  loc: SourceLoc;
}

export interface BreakStmt {
  kind: 'break';
  loc: SourceLoc;
}

export type ExprNode =
  | IntLitNode
  | FloatLitNode
  | StringLitNode
  | ListLitNode
  | VarRefNode
  | UnaryExprNode
  | BinaryExprNode
  | CallExprNode;

export interface IntLitNode {
  kind: 'int';
  value: number;
  boxed: PeblValue;
  loc: SourceLoc;
}

export interface FloatLitNode {
  kind: 'float';
  value: number;
  boxed: PeblValue;
  loc: SourceLoc;
}

export interface StringLitNode {
  kind: 'string';
  value: string;
  boxed: PeblValue;
  loc: SourceLoc;
}

export interface ListLitNode {
  kind: 'list';
  items: ExprNode[];
  loc: SourceLoc;
}

export interface VarRefNode {
  kind: 'var';
  name: string;
  parts: string[];
  upperParts: string[];
  isGlobal: boolean;
  loc: SourceLoc;
}

export type UnaryOp = '-' | 'not';

export interface UnaryExprNode {
  kind: 'unary';
  op: UnaryOp;
  operand: ExprNode;
  loc: SourceLoc;
}

export type BinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '^'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'and'
  | 'or';

export interface BinaryExprNode {
  kind: 'binary';
  op: BinaryOp;
  left: ExprNode;
  right: ExprNode;
  loc: SourceLoc;
}

export interface CallExprNode {
  kind: 'call';
  name: string;
  cleanUpperName: string;
  forceBuiltin: boolean;
  args: ExprNode[];
  loc: SourceLoc;
}
