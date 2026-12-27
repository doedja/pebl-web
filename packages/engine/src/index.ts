export * from './lang/ast.js';
export { PeblSyntaxError, tokenize, type Token, type TokenType } from './lang/lexer.js';
export { parsePebl } from './lang/parser.js';
export {
  validatePebl,
  type PeblDiagnostic,
  type ValidateOptions,
  type ValidationResult,
} from './lang/validator.js';

export {
  PAudioIn,
  PAudioOut,
  PCanvas,
  PColor,
  PComPort,
  PCustomObject,
  PFileStream,
  PFont,
  PImageBox,
  PLabel,
  PMovie,
  PShape,
  PTextBox,
  PWidget,
  PWindow,
  PeblObject,
  getObjectSizeHW,
  makeColorFromValue,
  makeCustomObject,
  resolveColorByName,
} from './objects/peblObjects.js';
export { computeAudioStats, detectVocalOnset, encodePcm16Wav } from './audio/audioInput.js';
export { RGB_COLOR_NAMES } from './objects/rgbColors.generated.js';

export {
  BUILTIN_MAP,
  BUILTIN_REGISTRY,
  STDLIB_INTRINSICS,
  STDLIB_INTRINSIC_MAP,
  createSeededRng,
  type BuiltinContext,
  type BuiltinFn,
  type BuiltinMeta,
  type BuiltinStatus,
  type RngState,
} from './builtins/index.js';
export { parseLenientJson } from './builtins/stream.js';

export {
  HeadlessAudioBackend,
  WebAudioBackend,
  clearAudioCaches,
  getAudioCacheStats,
  type IAudioBackend,
} from './audio/audioBackend.js';
export {
  createAbortError,
  fetchWithRetry,
  isAbortError,
  sleepAbortable,
  type FetchWithRetryOptions,
} from './net/fetchWithRetry.js';
export {
  EventController,
  keysMatch,
  normalizeBrowserKey,
  type EventControllerOptions,
  type PeblInputEvent,
  type RegisteredEvent,
} from './events/eventController.js';
export {
  Canvas2DRenderer,
  clearImageCache,
  ensureFontFamilyLoaded,
  ensurePeblFontsLoaded,
  getImageCacheSize,
  loadCachedImage,
  onPeblFontLoaded,
  preloadImageUrls,
  resetPeblFontCacheForTests,
  resolvePeblFontFamily,
  type LoadImageOptions,
  type LoadedImageResult,
} from './renderer/canvas2dRenderer.js';
export {
  HeadlessRenderer,
  type FrameTelemetry,
  type IRenderer,
} from './renderer/renderer.js';
export {
  MemoryFS,
  normalizeVfsPath,
  type VirtualFS,
  type WrittenFile,
} from './vfs/virtualFs.js';

export {
  PeblEvaluator,
  type DebuggerSnapshot,
  type EvaluatorOptions,
} from './runtime/evaluator.js';
export {
  TsPeblRuntime,
  clearParsedAstCache,
  getParsedAstCacheSize,
  parsePeblCached,
  type IPeblRuntime,
  type PeblRunConfig,
  type PeblRunResult,
} from './runtime/peblRuntime.js';
export {
  PEBL_UNDEF,
  PeblBreakSignal,
  PeblExitSignal,
  PeblReturnSignal,
  PeblRuntimeError,
  fromJsValue,
  isFloat,
  isInt,
  isList,
  isNumber,
  isObject,
  isString,
  pBool,
  pFloat,
  pInt,
  pList,
  pNum,
  pObj,
  pStr,
  peblAdd,
  peblClone,
  peblCompare,
  peblDiv,
  peblEquals,
  peblMul,
  peblPow,
  peblSub,
  toBool,
  toInt,
  toJsValue,
  toNumber,
  toStringVal,
  type PeblObjectBase,
  type PeblObjectKind,
  type PeblValue,
} from './runtime/value.js';
