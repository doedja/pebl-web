import { pBool, pInt, pListScalar, pStr, toInt, toStringVal } from '../runtime/value.js';
import type { BuiltinMeta } from './types.js';

function s(
  name: string,
  minArgs: number,
  maxArgs: number,
  signature: string,
  doc: string,
  fn: BuiltinMeta['fn'],
): BuiltinMeta {
  return { name, namespace: 'PEBLString', category: 'Strings & i18n', minArgs, maxArgs, status: 'implemented', signature, doc, fn };
}

const RTL_REGEX = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;

function detectScript(text: string): string {
  if (/[\u0600-\u06FF\u0750-\u077F]/.test(text)) return 'arabic';
  if (/[\u0590-\u05FF]/.test(text)) return 'hebrew';
  if (/[\u0900-\u097F]/.test(text)) return 'devanagari';
  if (/[\u0980-\u09FF]/.test(text)) return 'bengali';
  if (/[\u0E00-\u0E7F]/.test(text)) return 'thai';
  if (/[\u10A0-\u10FF]/.test(text)) return 'georgian';
  if (/[\u0400-\u04FF]/.test(text)) return 'cyrillic';
  if (/[\u0370-\u03FF]/.test(text)) return 'greek';
  if (/[\u4E00-\u9FFF]/.test(text)) return 'cjk';
  return 'latin';
}

const SCRIPT_FONT_MAP: Record<string, string> = {
  arabic: 'NotoSansArabic-Regular.ttf',
  hebrew: 'NotoSansHebrew-Regular.ttf',
  devanagari: 'NotoSansDevanagari-Regular.ttf',
  bengali: 'NotoSansBengali-Regular.ttf',
  thai: 'NotoSansThai-Regular.ttf',
  georgian: 'NotoSansGeorgian-Regular.ttf',
  latin: 'DejaVuSans.ttf',
  cyrillic: 'DejaVuSans.ttf',
  greek: 'DejaVuSans.ttf',
  cjk: 'NotoSans-Regular.ttf',
};

export const STRING_BUILTINS: BuiltinMeta[] = [
  s('UPPERCASE', 1, 1, 'Uppercase(str)', 'Converts string to uppercase.', ([v]) =>
    pStr(toStringVal(v).toUpperCase()),
  ),
  s('LOWERCASE', 1, 1, 'Lowercase(str)', 'Converts string to lowercase.', ([v]) =>
    pStr(toStringVal(v).toLowerCase()),
  ),
  s('TOASCII', 1, 1, 'ToASCII(str)', 'Returns character code of first character.', ([v]) => {
    const str = toStringVal(v);
    return pInt(str.length > 0 ? str.charCodeAt(0) : 0);
  }),
  s('STRINGLENGTH', 1, 1, 'StringLength(str)', 'Length of string in characters.', ([v]) =>
    pInt(toStringVal(v).length),
  ),
  s('SUBSTRING', 3, 3, 'SubString(str, start, length)', '1-indexed substring extraction.', ([v, st, len]) => {
    const str = toStringVal(v);
    const start = Math.max(0, toInt(st) - 1);
    const length = Math.max(0, toInt(len));
    return pStr(str.slice(start, start + length));
  }),
  s('FINDINSTRING', 3, 3, 'FindInString(haystack, needle, start)', '1-indexed search starting at start; 0 if not found.', ([hay, needle, st]) => {
    const h = toStringVal(hay);
    const n = toStringVal(needle);
    const from = Math.max(0, toInt(st) - 1);
    const idx = h.indexOf(n, from);
    return pInt(idx >= 0 ? idx + 1 : 0);
  }),
  s('SPLITSTRING', 2, 2, 'SplitString(str, delim)', 'Splits string by delimiter ("" splits into characters).', ([v, d]) => {
    const str = toStringVal(v);
    const delim = toStringVal(d);
    if (str === '') return pListScalar([]);
    if (delim === '') return pListScalar(Array.from(str).map(pStr));
    return pListScalar(str.split(delim).map(pStr));
  }),
  s('REGEXMATCH', 2, 2, 'RegexMatch(str, pattern)', 'Returns 1-based match position, or 0 if not found.', ([v, pat]) => {
    try {
      const re = new RegExp(toStringVal(pat));
      const m = re.exec(toStringVal(v));
      return pInt(m ? m.index + 1 : 0);
    } catch {
      return pInt(0);
    }
  }),
  s('DETECTTEXTSCRIPT', 1, 1, 'DetectTextScript(str)', 'Detects primary writing script (latin, arabic, hebrew, etc.).', ([v]) =>
    pStr(detectScript(toStringVal(v))),
  ),
  s('ISRTL', 1, 1, 'IsRTL(str)', 'Returns 1 if text contains right-to-left script characters.', ([v]) =>
    pBool(RTL_REGEX.test(toStringVal(v))),
  ),
  s('GETFONTFORTEXT', 1, 2, 'GetFontForText(str, fallback:"DejaVuSans.ttf")', 'Selects appropriate bundled font filename for text script.', (args) => {
    const script = detectScript(toStringVal(args[0]));
    const fallback = args.length >= 2 ? toStringVal(args[1]) : 'DejaVuSans.ttf';
    return pStr(SCRIPT_FONT_MAP[script] ?? fallback);
  }),
  s('GETSYSTEMLOCALE', 0, 0, 'GetSystemLocale()', 'Returns browser locale language code (e.g. "en").', () => {
    if (typeof navigator !== 'undefined' && navigator.language) {
      return pStr(navigator.language);
    }
    return pStr('en-US');
  }),
  s('ISSYSTEMLOCALERTL', 0, 0, 'IsSystemLocaleRTL()', 'Returns 1 if browser locale is RTL.', () => {
    const lang = typeof navigator !== 'undefined' ? navigator.language.toLowerCase() : 'en';
    return pBool(/^(ar|he|fa|ur|iw)/.test(lang));
  }),
];
