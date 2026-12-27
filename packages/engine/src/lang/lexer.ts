export type TokenType =
  | 'INT'
  | 'FLOAT'
  | 'STRING'
  | 'GLOBALVAR'
  | 'LOCALVAR'
  | 'FUNCNAME'
  | 'DEFINE'
  | 'IF'
  | 'ELSEIF'
  | 'ELSE'
  | 'WHILE'
  | 'LOOP'
  | 'RETURN'
  | 'BREAK'
  | 'AND'
  | 'OR'
  | 'NOT'
  | 'ASSIGN'
  | 'ADD'
  | 'SUB'
  | 'MUL'
  | 'DIV'
  | 'POW'
  | 'EQ'
  | 'NE'
  | 'LT'
  | 'LE'
  | 'GT'
  | 'GE'
  | 'LPAREN'
  | 'RPAREN'
  | 'LBRACE'
  | 'RBRACE'
  | 'LBRACKET'
  | 'RBRACKET'
  | 'COMMA'
  | 'COLON'
  | 'DOT'
  | 'NEWLINE'
  | 'EOF';

export interface Token {
  type: TokenType;
  value: string;
  file: string;
  line: number;
  column: number;
}

export class PeblSyntaxError extends Error {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  constructor(message: string, file: string, line: number, column: number) {
    super(`line ${line} of ${file}: ${message}`);
    this.name = 'PeblSyntaxError';
    this.file = file;
    this.line = line;
    this.column = column;
  }
}

const KEYWORDS: Record<string, TokenType> = Object.assign(Object.create(null), {
  define: 'DEFINE',
  if: 'IF',
  elseif: 'ELSEIF',
  else: 'ELSE',
  while: 'WHILE',
  loop: 'LOOP',
  return: 'RETURN',
  break: 'BREAK',
  and: 'AND',
  or: 'OR',
  not: 'NOT',
});

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isIdentChar(ch: string): boolean {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= '0' && ch <= '9') ||
    ch === '_'
  );
}

function isUpper(ch: string): boolean {
  return ch >= 'A' && ch <= 'Z';
}

function isLower(ch: string): boolean {
  return ch >= 'a' && ch <= 'z';
}

export function tokenize(source: string, file = '<script>'): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const len = source.length;

  // Strip UTF-8 BOM
  if (len > 0 && source.charCodeAt(0) === 0xfeff) {
    i = 1;
  }

  const push = (type: TokenType, value: string, tokLine: number, tokCol: number) => {
    tokens.push({ type, value, file, line: tokLine, column: tokCol });
  };

  while (i < len) {
    const ch = source[i];

    // Spaces and tabs
    if (ch === ' ' || ch === '\t') {
      i++;
      col++;
      continue;
    }

    // Comments (# to end of line)
    if (ch === '#') {
      while (i < len && source[i] !== '\n' && source[i] !== '\r') {
        i++;
        col++;
      }
      continue;
    }

    // Newlines and semicolons
    if (ch === '\r') {
      const startLine = line;
      const startCol = col;
      i++;
      if (i < len && source[i] === '\n') i++;
      line++;
      col = 1;
      push('NEWLINE', '\n', startLine, startCol);
      continue;
    }
    if (ch === '\n') {
      const startLine = line;
      const startCol = col;
      i++;
      line++;
      col = 1;
      push('NEWLINE', '\n', startLine, startCol);
      continue;
    }
    if (ch === ';') {
      push('NEWLINE', ';', line, col);
      i++;
      col++;
      continue;
    }

    // Two-character operators
    const next = i + 1 < len ? source[i + 1] : '';
    if (ch === '<' && next === '-') {
      push('ASSIGN', '<-', line, col);
      i += 2;
      col += 2;
      continue;
    }
    if (ch === '=' && next === '=') {
      push('EQ', '==', line, col);
      i += 2;
      col += 2;
      continue;
    }
    if (ch === '>' && next === '=') {
      push('GE', '>=', line, col);
      i += 2;
      col += 2;
      continue;
    }
    if (ch === '<' && next === '=') {
      push('LE', '<=', line, col);
      i += 2;
      col += 2;
      continue;
    }
    if ((ch === '<' && next === '>') || (ch === '!' && next === '=') || (ch === '~' && next === '=')) {
      push('NE', ch + next, line, col);
      i += 2;
      col += 2;
      continue;
    }

    // Strings: allow multiline strings (matching upstream PEBL Flex/battery usage, no backslash escaping)
    if (ch === '"') {
      const startLine = line;
      const startCol = col;
      i++;
      col++;
      const start = i;
      while (i < len && source[i] !== '"') {
        if (source[i] === '\r') {
          if (i + 1 < len && source[i + 1] === '\n') i++;
          line++;
          col = 1;
          i++;
          continue;
        }
        if (source[i] === '\n') {
          line++;
          col = 1;
          i++;
          continue;
        }
        i++;
        col++;
      }
      const end = i;
      const value = source.slice(start, end);
      if (i < len && source[i] === '"') {
        i++;
        col++;
      }
      push('STRING', value, startLine, startCol);
      continue;
    }

    // Numbers: floats ([0-9]*\.[0-9]+) and integers ([0-9]+)
    if (isDigit(ch) || (ch === '.' && i + 1 < len && isDigit(next))) {
      const start = i;
      const startLine = line;
      const startCol = col;
      let isFloat = false;
      while (i < len && isDigit(source[i])) {
        i++;
        col++;
      }
      if (i < len && source[i] === '.' && i + 1 < len && isDigit(source[i + 1])) {
        isFloat = true;
        i++;
        col++;
        while (i < len && isDigit(source[i])) {
          i++;
          col++;
        }
      }
      push(isFloat ? 'FLOAT' : 'INT', source.slice(start, i), startLine, startCol);
      continue;
    }

    // Function names starting with optional ':' followed by uppercase letter
    if (ch === ':' && i + 1 < len && isUpper(next)) {
      const start = i;
      const startLine = line;
      const startCol = col;
      i += 2;
      col += 2;
      while (i < len && isIdentChar(source[i])) {
        i++;
        col++;
      }
      push('FUNCNAME', source.slice(start, i), startLine, startCol);
      continue;
    }

    // Single-character operators and punctuation
    switch (ch) {
      case '+': push('ADD', '+', line, col); i++; col++; continue;
      case '-': push('SUB', '-', line, col); i++; col++; continue;
      case '*': push('MUL', '*', line, col); i++; col++; continue;
      case '/': push('DIV', '/', line, col); i++; col++; continue;
      case '^': push('POW', '^', line, col); i++; col++; continue;
      case '<': push('LT', '<', line, col); i++; col++; continue;
      case '>': push('GT', '>', line, col); i++; col++; continue;
      case '(': push('LPAREN', '(', line, col); i++; col++; continue;
      case ')': push('RPAREN', ')', line, col); i++; col++; continue;
      case '{': push('LBRACE', '{', line, col); i++; col++; continue;
      case '}': push('RBRACE', '}', line, col); i++; col++; continue;
      case '[': push('LBRACKET', '[', line, col); i++; col++; continue;
      case ']': push('RBRACKET', ']', line, col); i++; col++; continue;
      case ',': push('COMMA', ',', line, col); i++; col++; continue;
      case ':': push('COLON', ':', line, col); i++; col++; continue;
      case '.': push('DOT', '.', line, col); i++; col++; continue;
    }

    // Uppercase identifier -> function name OR keyword (keywords are case-insensitive in Pebl.l!)
    if (isUpper(ch)) {
      const start = i;
      const startLine = line;
      const startCol = col;
      i++;
      col++;
      while (i < len && isIdentChar(source[i])) {
        i++;
        col++;
      }
      const word = source.slice(start, i);
      const kw = KEYWORDS[word.toLowerCase()];
      if (kw) {
        push(kw, word, startLine, startCol);
      } else {
        push('FUNCNAME', word, startLine, startCol);
      }
      continue;
    }

    // Lowercase identifier -> keyword, globalvar (starts with 'g'), or localvar (a-f, h-z)
    // Note: in Pebl.l, dotted property chains like gLayout.subheader.visible are part of the var token.
    if (isLower(ch)) {
      const start = i;
      const startLine = line;
      const startCol = col;
      i++;
      col++;
      while (i < len && isIdentChar(source[i])) {
        i++;
        col++;
      }
      const baseWord = source.slice(start, i);
      // Check keyword ONLY if not followed by '.prop'
      const kw = KEYWORDS[baseWord.toLowerCase()];
      const hasDotProp =
        i < len && source[i] === '.' && i + 1 < len && isIdentChar(source[i + 1]);
      if (kw && !hasDotProp) {
        push(kw, baseWord, startLine, startCol);
        continue;
      }
      // Consume dotted property segments (\.[A-Za-z0-9_]+)*
      while (i < len && source[i] === '.' && i + 1 < len && isIdentChar(source[i + 1])) {
        i++;
        col++;
        while (i < len && isIdentChar(source[i])) {
          i++;
          col++;
        }
      }
      const full = source.slice(start, i);
      if (full[0] === 'g') {
        push('GLOBALVAR', full, startLine, startCol);
      } else {
        push('LOCALVAR', full, startLine, startCol);
      }
      continue;
    }

    // Tolerate stray underscore-prefixed or non-ASCII characters only by raising syntax error
    if (ch === '_') {
      const start = i;
      const startLine = line;
      const startCol = col;
      i++;
      col++;
      while (i < len && isIdentChar(source[i])) {
        i++;
        col++;
      }
      push('LOCALVAR', source.slice(start, i), startLine, startCol);
      continue;
    }

    throw new PeblSyntaxError(`Unexpected character [${ch}]`, file, line, col);
  }

  // Match Pebl.l EOF rule: guarantee trailing newline
  push('NEWLINE', '\n', line, col);
  push('EOF', '', line, col);
  return tokens;
}
