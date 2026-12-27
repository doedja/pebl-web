import type {
  BinaryOp,
  ExprNode,
  FunctionDefNode,
  IfBranch,
  ParamDef,
  ProgramNode,
  SourceLoc,
  StmtNode,
  VarRefNode,
} from './ast.js';
import { PEBL_ZERO, pInt, pStr } from '../runtime/value.js';
import { PeblSyntaxError, tokenize, type Token, type TokenType } from './lexer.js';

function locOf(tok: Token): SourceLoc {
  return { file: tok.file, line: tok.line, column: tok.column };
}

class Parser {
  private readonly tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    const idx = this.pos + offset;
    return this.tokens[idx < this.tokens.length ? idx : this.tokens.length - 1];
  }

  private advance(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  }

  private check(type: TokenType): boolean {
    return this.peek().type === type;
  }

  private match(...types: TokenType[]): Token | null {
    const tok = this.peek();
    if (types.includes(tok.type)) {
      this.advance();
      return tok;
    }
    return null;
  }

  private expect(type: TokenType, msg?: string): Token {
    const tok = this.peek();
    if (tok.type === type) {
      return this.advance();
    }
    throw new PeblSyntaxError(
      msg ?? `Expected ${type} but got ${tok.type}${tok.value ? ` (${tok.value})` : ''}`,
      tok.file,
      tok.line,
      tok.column,
    );
  }

  private skipNewlines(): void {
    while (this.check('NEWLINE')) this.advance();
  }

  parseProgram(): ProgramNode {
    const functions: FunctionDefNode[] = [];
    this.skipNewlines();
    while (!this.check('EOF')) {
      functions.push(this.parseFunctionDef());
      this.skipNewlines();
    }
    return { kind: 'program', functions };
  }

  private parseFunctionDef(): FunctionDefNode {
    const defTok = this.expect('DEFINE', 'Expected "define" at top level');
    const nameTok = this.expect('FUNCNAME', 'Expected function name starting with uppercase letter');
    this.expect('LPAREN', 'Expected "(" after function name');
    this.skipNewlines();

    const params: ParamDef[] = [];
    if (!this.check('RPAREN')) {
      while (true) {
        this.skipNewlines();
        const varRef = this.parseVarRef();
        let defaultExpr: ExprNode | undefined;
        if (this.match('COLON')) {
          this.skipNewlines();
          defaultExpr = this.parseExpr();
        }
        params.push({
          name: varRef.name,
          upperName: varRef.name.toUpperCase(),
          isGlobal: varRef.isGlobal,
          defaultExpr,
          loc: varRef.loc,
        });
        this.skipNewlines();
        if (!this.match('COMMA')) break;
      }
    }
    this.skipNewlines();
    this.expect('RPAREN', 'Expected ")" after parameter list');
    this.skipNewlines();
    const body = this.parseBlock();
    const fnName = nameTok.value;
    const upperName = (fnName.charCodeAt(0) === 58 ? fnName.slice(1) : fnName).toUpperCase();
    return {
      kind: 'functionDef',
      name: fnName,
      upperName,
      params,
      body,
      loc: locOf(defTok),
    };
  }

  private parseBlock(): StmtNode[] {
    this.expect('LBRACE', 'Expected "{" to start block');
    this.skipNewlines();
    const stmts: StmtNode[] = [];
    while (!this.check('RBRACE') && !this.check('EOF')) {
      stmts.push(this.parseStatement());
      this.skipNewlines();
    }
    this.expect('RBRACE', 'Expected "}" to close block');
    return stmts;
  }

  private parseStatement(): StmtNode {
    const tok = this.peek();

    if (tok.type === 'BREAK') {
      this.advance();
      if (this.check('NEWLINE')) this.advance();
      return { kind: 'break', loc: locOf(tok) };
    }

    if (tok.type === 'RETURN') {
      this.advance();
      // Support both `return expr` and `return(expr)` (and bare `return` -> 0 defensively)
      let value: ExprNode;
      if (this.check('NEWLINE') || this.check('RBRACE')) {
        value = { kind: 'int', value: 0, boxed: PEBL_ZERO, loc: locOf(tok) };
      } else {
        value = this.parseExpr();
      }
      if (this.check('NEWLINE')) this.advance();
      return { kind: 'return', value, loc: locOf(tok) };
    }

    if (tok.type === 'IF') {
      return this.parseIf();
    }

    if (tok.type === 'WHILE') {
      this.advance();
      this.expect('LPAREN', 'Expected "(" after while');
      this.skipNewlines();
      const condition = this.parseExpr();
      this.skipNewlines();
      this.expect('RPAREN', 'Expected ")" after while condition');
      this.skipNewlines();
      const body = this.parseBlock();
      if (this.check('NEWLINE')) this.advance();
      return { kind: 'while', condition, body, loc: locOf(tok) };
    }

    if (tok.type === 'LOOP') {
      this.advance();
      this.expect('LPAREN', 'Expected "(" after loop');
      this.skipNewlines();
      const variable = this.parseVarRef();
      this.skipNewlines();
      this.expect('COMMA', 'Expected "," in loop(var, iterable)');
      this.skipNewlines();
      const iterable = this.parseExpr();
      this.skipNewlines();
      this.expect('RPAREN', 'Expected ")" after loop header');
      this.skipNewlines();
      const body = this.parseBlock();
      if (this.check('NEWLINE')) this.advance();
      return { kind: 'loop', variable, iterable, body, loc: locOf(tok) };
    }

    // Assignment: variable <- expr
    if (
      (tok.type === 'LOCALVAR' || tok.type === 'GLOBALVAR') &&
      this.peek(1).type === 'ASSIGN'
    ) {
      const target = this.parseVarRef();
      this.expect('ASSIGN');
      this.skipNewlines();
      const value = this.parseExpr();
      if (this.check('NEWLINE')) this.advance();
      return { kind: 'assign', target, value, loc: locOf(tok) };
    }

    // Expression statement
    const expr = this.parseExpr();
    if (!this.check('RBRACE') && !this.check('EOF')) {
      if (this.check('NEWLINE')) {
        this.advance();
      } else {
        const nextTok = this.peek();
        throw new PeblSyntaxError(
          `Expected newline or "}" after statement, got ${nextTok.type}${nextTok.value ? ` (${nextTok.value})` : ''}`,
          nextTok.file,
          nextTok.line,
          nextTok.column,
        );
      }
    }
    return { kind: 'expr', expr, loc: locOf(tok) };
  }

  private parseIf(): StmtNode {
    const firstTok = this.expect('IF');
    const branches: IfBranch[] = [];

    this.expect('LPAREN', 'Expected "(" after if');
    this.skipNewlines();
    const firstCond = this.parseExpr();
    this.skipNewlines();
    this.expect('RPAREN', 'Expected ")" after if condition');
    this.skipNewlines();
    const firstBody = this.parseBlock();
    branches.push({ condition: firstCond, body: firstBody, loc: locOf(firstTok) });

    let elseBody: StmtNode[] | undefined;

    while (true) {
      // Look past optional newlines for ELSEIF or ELSE
      let lookahead = 0;
      while (this.peek(lookahead).type === 'NEWLINE') lookahead++;
      const nextType = this.peek(lookahead).type;
      if (nextType === 'ELSEIF') {
        this.pos += lookahead;
        const eiTok = this.advance();
        this.expect('LPAREN', 'Expected "(" after elseif');
        this.skipNewlines();
        const cond = this.parseExpr();
        this.skipNewlines();
        this.expect('RPAREN', 'Expected ")" after elseif condition');
        this.skipNewlines();
        const body = this.parseBlock();
        branches.push({ condition: cond, body, loc: locOf(eiTok) });
        continue;
      }
      if (nextType === 'ELSE') {
        this.pos += lookahead;
        this.advance();
        this.skipNewlines();
        // Support `else if (...)` defensively? In PEBL grammar it's `else { ... }`, keep strict `else { ... }`
        elseBody = this.parseBlock();
        break;
      }
      break;
    }

    if (this.check('NEWLINE')) this.advance();
    return { kind: 'if', branches, elseBody, loc: locOf(firstTok) };
  }

  private parseVarRef(): VarRefNode {
    const tok = this.peek();
    if (tok.type === 'GLOBALVAR' || tok.type === 'LOCALVAR') {
      this.advance();
      const raw = tok.value;
      let parts: string[];
      let upperParts: string[];
      if (raw.indexOf('.') === -1) {
        parts = [raw];
        upperParts = [raw.toUpperCase()];
      } else {
        parts = raw.split('.');
        upperParts = new Array<string>(parts.length);
        for (let i = 0; i < parts.length; i++) {
          upperParts[i] = parts[i].toUpperCase();
        }
      }
      return {
        kind: 'var',
        name: raw,
        parts,
        upperParts,
        isGlobal: tok.type === 'GLOBALVAR',
        loc: locOf(tok),
      };
    }
    throw new PeblSyntaxError(
      `Expected variable name, got ${tok.type}${tok.value ? ` (${tok.value})` : ''}`,
      tok.file,
      tok.line,
      tok.column,
    );
  }

  // Precedence (from grammar.y):
  //   %left AND OR NOT
  //   %left GE LE EQ NE GT LT
  //   %left ADD SUBTRACT
  //   %left MULTIPLY DIVIDE
  //   %nonassoc UMINUS
  //   %left POWER
  private parseExpr(): ExprNode {
    return this.parseLogical();
  }

  private parseLogical(): ExprNode {
    let left = this.parseComparison();
    while (this.check('AND') || this.check('OR')) {
      const opTok = this.advance();
      const op: BinaryOp = opTok.type === 'AND' ? 'and' : 'or';
      this.skipNewlines();
      const right = this.parseComparison();
      left = { kind: 'binary', op, left, right, loc: locOf(opTok) };
    }
    return left;
  }

  private parseComparison(): ExprNode {
    let left = this.parseAdditive();
    while (
      this.check('EQ') ||
      this.check('NE') ||
      this.check('LT') ||
      this.check('LE') ||
      this.check('GT') ||
      this.check('GE')
    ) {
      const opTok = this.advance();
      const map: Record<string, BinaryOp> = {
        EQ: '==',
        NE: '!=',
        LT: '<',
        LE: '<=',
        GT: '>',
        GE: '>=',
      };
      this.skipNewlines();
      const right = this.parseAdditive();
      left = { kind: 'binary', op: map[opTok.type], left, right, loc: locOf(opTok) };
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.check('ADD') || this.check('SUB')) {
      const opTok = this.advance();
      const op: BinaryOp = opTok.type === 'ADD' ? '+' : '-';
      this.skipNewlines();
      const right = this.parseMultiplicative();
      left = { kind: 'binary', op, left, right, loc: locOf(opTok) };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (this.check('MUL') || this.check('DIV')) {
      const opTok = this.advance();
      const op: BinaryOp = opTok.type === 'MUL' ? '*' : '/';
      this.skipNewlines();
      const right = this.parseUnary();
      left = { kind: 'binary', op, left, right, loc: locOf(opTok) };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (this.check('NOT')) {
      const tok = this.advance();
      this.skipNewlines();
      // Match grammar.y: NOT binds loosely relative to comparisons (so `not IsList(x)` and `not a == b` both work cleanly)
      // Wait: in `a and not b`, `not b` should parse `b` at comparison precedence.
      const operand = this.parseComparison();
      return { kind: 'unary', op: 'not', operand, loc: locOf(tok) };
    }
    if (this.check('SUB')) {
      const tok = this.advance();
      const operand = this.parseUnary();
      return { kind: 'unary', op: '-', operand, loc: locOf(tok) };
    }
    return this.parsePower();
  }

  private parsePower(): ExprNode {
    let left = this.parsePrimary();
    while (this.check('POW')) {
      const opTok = this.advance();
      this.skipNewlines();
      const right = this.parseUnary();
      left = { kind: 'binary', op: '^', left, right, loc: locOf(opTok) };
    }
    return left;
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();

    if (tok.type === 'INT') {
      this.advance();
      const value = parseInt(tok.value, 10);
      return { kind: 'int', value, boxed: pInt(value), loc: locOf(tok) };
    }

    if (tok.type === 'FLOAT') {
      this.advance();
      const value = parseFloat(tok.value);
      return { kind: 'float', value, boxed: { kind: 'float', value }, loc: locOf(tok) };
    }

    if (tok.type === 'STRING') {
      this.advance();
      return { kind: 'string', value: tok.value, boxed: pStr(tok.value), loc: locOf(tok) };
    }

    if (tok.type === 'LPAREN') {
      this.advance();
      this.skipNewlines();
      const inner = this.parseExpr();
      this.skipNewlines();
      this.expect('RPAREN', 'Expected ")"');
      return inner;
    }

    if (tok.type === 'LBRACKET') {
      this.advance();
      this.skipNewlines();
      const items: ExprNode[] = [];
      if (!this.check('RBRACKET')) {
        while (true) {
          this.skipNewlines();
          items.push(this.parseExpr());
          this.skipNewlines();
          if (!this.match('COMMA')) break;
          // Tolerate trailing comma in list literals defensively? No, match strict PEBL first.
        }
      }
      this.skipNewlines();
      this.expect('RBRACKET', 'Expected "]"');
      return { kind: 'list', items, loc: locOf(tok) };
    }

    if (tok.type === 'FUNCNAME') {
      this.advance();
      this.expect('LPAREN', `Expected "(" after function name "${tok.value}"`);
      this.skipNewlines();
      const args: ExprNode[] = [];
      if (!this.check('RPAREN')) {
        while (true) {
          this.skipNewlines();
          args.push(this.parseExpr());
          this.skipNewlines();
          if (!this.match('COMMA')) break;
        }
      }
      this.skipNewlines();
      this.expect('RPAREN', `Expected ")" closing call to "${tok.value}"`);
      const forceBuiltin = tok.value.charCodeAt(0) === 58;
      const cleanUpperName = (forceBuiltin ? tok.value.slice(1) : tok.value).toUpperCase();
      return { kind: 'call', name: tok.value, cleanUpperName, forceBuiltin, args, loc: locOf(tok) };
    }

    if (tok.type === 'LOCALVAR' || tok.type === 'GLOBALVAR') {
      return this.parseVarRef();
    }

    throw new PeblSyntaxError(
      `Unexpected token ${tok.type}${tok.value ? ` (${tok.value})` : ''} in expression`,
      tok.file,
      tok.line,
      tok.column,
    );
  }
}

export function parsePebl(source: string, file = '<script>'): ProgramNode {
  const tokens = tokenize(source, file);
  const parser = new Parser(tokens);
  return parser.parseProgram();
}
