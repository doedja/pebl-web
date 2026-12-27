import {
  computeAudioStatsRing,
  computeFrameRmsRingInto,
  encodePcm16WavRing,
} from '../audio/audioInput.js';
import {
  PEBL_UNDEF,
  pFloat,
  pInt,
  pList,
  pNum,
  pObj,
  pStr,
  toInt,
  toNumber,
  toStringVal,
  type PeblObjectBase,
  type PeblObjectKind,
  type PeblValue,
} from '../runtime/value.js';
import { RGB_COLOR_NAMES } from './rgbColors.generated.js';

let nextObjectId = 1;
let activeAttachedWidgetCount = 0;
let nonContainerPropTainted = false;

export function getAttachedWidgetCount(): number {
  return activeAttachedWidgetCount;
}

export function isNonContainerPropTainted(): boolean {
  return nonContainerPropTainted;
}

const PENDING_PIXEL_THRESHOLD = 512;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

function fillRgbaFast(buf: Uint8ClampedArray, r: number, g: number, b: number, a: number): void {
  const packed = IS_LITTLE_ENDIAN
    ? (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)) >>> 0
    : (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) >>> 0;
  new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 2).fill(packed);
}

class PropSyncMap extends Map<string, PeblValue> {
  private readonly owner: PeblObject;

  constructor(owner: PeblObject) {
    super();
    this.owner = owner;
  }

  override set(key: string, value: PeblValue): this {
    super.set(key, value);
    this.owner._onPropSync(key, value);
    return this;
  }
}

export class PeblObject implements PeblObjectBase {
  readonly objectType: PeblObjectKind;
  readonly id: number;
  readonly props: Map<string, PeblValue>;
  mayHaveWidgetProps = false;
  onPropertyChange?: (key: string, value: PeblValue) => void;

  constructor(objectType: PeblObjectKind, nameTag: string) {
    this.objectType = objectType;
    this.id = nextObjectId++;
    this.props = new PropSyncMap(this);
    this.props.set('NAME', pStr(nameTag));
  }

  /** Internal hook called whenever a property is written via setProperty() or props.set(). */
  _onPropSync(_key: string, _value: PeblValue): void {}

  getProperty(name: string): PeblValue {
    return this.props.get(name.toUpperCase()) ?? PEBL_UNDEF;
  }

  setProperty(name: string, value: PeblValue): void {
    const key = name.toUpperCase();
    this.props.set(key, value);
    if (key !== 'PARENT' && (value.kind === 'object' || value.kind === 'list')) {
      const isStandardNonWidgetProp =
        value.kind === 'object' &&
        ((key === 'FONT' && value.obj.objectType === 'font') ||
          ((key === 'COLOR' || key === 'OUTLINECOLOR' || key === 'FGCOLOR' || key === 'BGCOLOR') &&
            value.obj.objectType === 'color'));
      if (!isStandardNonWidgetProp) {
        this.mayHaveWidgetProps = true;
        if (this.objectType === 'color' || this.objectType === 'font') {
          nonContainerPropTainted = true;
        }
      }
    }
    this.onPropertyChange?.(key, value);
  }

  hasProperty(name: string): boolean {
    return this.props.has(name.toUpperCase());
  }

  getPropertyList(): string[] {
    return Array.from(this.props.keys());
  }

  toString(): string {
    return toStringVal(this.props.get('NAME') ?? PEBL_UNDEF) || `<${this.objectType.toUpperCase()}>`;
  }
}

export class PColor extends PeblObject {
  private _r = 0;
  private _g = 0;
  private _b = 0;
  private _a = 255;
  private _css: string | null = null;
  _version = 0;

  constructor(r: number, g: number, b: number, a = 255) {
    super('color', '<COLOR>');
    const cr = clamp255(r);
    const cg = clamp255(g);
    const cb = clamp255(b);
    const ca = clamp255(a);
    this.props.set('RED', pInt(cr));
    this.props.set('GREEN', pInt(cg));
    this.props.set('BLUE', pInt(cb));
    this.props.set('ALPHA', pInt(ca));
  }

  override _onPropSync(key: string, value: PeblValue): void {
    switch (key) {
      case 'RED':
        this._r = clamp255(toInt(value));
        this._css = null;
        this._version++;
        break;
      case 'GREEN':
        this._g = clamp255(toInt(value));
        this._css = null;
        this._version++;
        break;
      case 'BLUE':
        this._b = clamp255(toInt(value));
        this._css = null;
        this._version++;
        break;
      case 'ALPHA':
        this._a = clamp255(toInt(value));
        this._css = null;
        this._version++;
        break;
    }
  }

  get r(): number { return this._r; }
  get g(): number { return this._g; }
  get b(): number { return this._b; }
  get a(): number { return this._a; }

  toCss(): string {
    if (this._css !== null) return this._css;
    const alpha = this._a / 255;
    this._css =
      alpha >= 0.999
        ? `rgb(${this._r}, ${this._g}, ${this._b})`
        : `rgba(${this._r}, ${this._g}, ${this._b}, ${alpha.toFixed(3)})`;
    return this._css;
  }
}

function clamp255(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

const DEFAULT_WHITE = new PColor(255, 255, 255, 255);
const DEFAULT_GREY = new PColor(128, 128, 128, 255);
const DEFAULT_TRANSPARENT = new PColor(0, 0, 0, 0);

export function resolveColorByName(rawName: string): PColor {
  const key = rawName.toLowerCase().replace(/[\s_-]+/g, '');
  if (key === 'grey' || key === 'gray') return new PColor(128, 128, 128, 255);
  if (key === 'transparent' || key === 'none') return new PColor(0, 0, 0, 0);

  // Hex color support (#RGB, #RRGGBB, #RRGGBBAA)
  if (rawName.startsWith('#')) {
    const hex = rawName.slice(1);
    if (hex.length === 3) {
      return new PColor(
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      );
    }
    if (hex.length === 6 || hex.length === 8) {
      return new PColor(
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255,
      );
    }
  }

  const found = RGB_COLOR_NAMES[key];
  if (found) {
    return new PColor(found[0], found[1], found[2], 255);
  }
  // Fallback for common synonyms with gray/grey swap
  const swapped = key.includes('grey') ? key.replace(/grey/g, 'gray') : key.replace(/gray/g, 'grey');
  const found2 = RGB_COLOR_NAMES[swapped];
  if (found2) {
    return new PColor(found2[0], found2[1], found2[2], 255);
  }
  return new PColor(0, 0, 0, 255);
}

export class PFont extends PeblObject {
  private _filename = 'DejaVuSans.ttf';
  private _size = 18;
  private _bold = false;
  private _italic = false;
  private _underline = false;
  private _antiAliased = true;
  private _fgColor: PColor = DEFAULT_WHITE;
  private _bgColor: PColor = DEFAULT_TRANSPARENT;
  _version = 0;

  constructor(
    filename: string,
    style: number,
    fg: PColor,
    bg: PColor,
    size: number,
    aa = 1,
  ) {
    super('font', '<FONT>');
    // Upstream style bitflags: 0=normal, 1=bold, 2=italic, 4=underline (also common combinations)
    this.props.set('FILENAME', pStr(filename));
    this.props.set('SIZE', pInt(Math.max(4, Math.round(size))));
    this.props.set('BOLD', pInt((style & 1) !== 0 ? 1 : 0));
    this.props.set('ITALIC', pInt((style & 2) !== 0 ? 1 : 0));
    this.props.set('UNDERLINE', pInt((style & 4) !== 0 ? 1 : 0));
    this.props.set('FGCOLOR', pObj(fg));
    this.props.set('BGCOLOR', pObj(bg));
    this.props.set('ANTIALIASED', pInt(aa ? 1 : 0));
  }

  override _onPropSync(key: string, value: PeblValue): void {
    switch (key) {
      case 'FILENAME':
        this._filename = toStringVal(value);
        this._version++;
        break;
      case 'SIZE':
        this._size = Math.max(4, toNumber(value));
        this._version++;
        break;
      case 'BOLD':
        this._bold = toInt(value) !== 0;
        this._version++;
        break;
      case 'ITALIC':
        this._italic = toInt(value) !== 0;
        this._version++;
        break;
      case 'UNDERLINE':
        this._underline = toInt(value) !== 0;
        this._version++;
        break;
      case 'ANTIALIASED':
        this._antiAliased = toInt(value) !== 0;
        this._version++;
        break;
      case 'FGCOLOR':
        this._fgColor = value.kind === 'object' && value.obj instanceof PColor ? value.obj : DEFAULT_WHITE;
        this._version++;
        break;
      case 'BGCOLOR':
        this._bgColor = value.kind === 'object' && value.obj instanceof PColor ? value.obj : DEFAULT_TRANSPARENT;
        this._version++;
        break;
    }
  }

  get filename(): string { return this._filename; }
  get size(): number { return this._size; }
  get bold(): boolean { return this._bold; }
  get italic(): boolean { return this._italic; }
  get underline(): boolean { return this._underline; }
  get antiAliased(): boolean { return this._antiAliased; }
  get fgColor(): PColor { return this._fgColor; }
  get bgColor(): PColor { return this._bgColor; }
}

export class PWidget extends PeblObject {
  children: PWidget[] = [];
  parentWidget: PWidget | null = null;
  lastDrawTime = 0;
  readonly createdTime: number;
  private _x = 0;
  private _y = 0;
  private _width = 0;
  private _height = 0;
  private _visible = true;
  private _zoomX = 1;
  private _zoomY = 1;
  private _rotation = 0;

  constructor(objectType: PeblObjectKind, nameTag: string, x = 0, y = 0, width = 0, height = 0) {
    super(objectType, nameTag);
    this.createdTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.props.set('X', pNum(x));
    this.props.set('Y', pNum(y));
    this.props.set('WIDTH', pNum(width));
    this.props.set('HEIGHT', pNum(height));
    this.props.set('VISIBLE', pInt(1));
    this.props.set('ZOOMX', pFloat(1));
    this.props.set('ZOOMY', pFloat(1));
    this.props.set('ROTATION', pFloat(0));
    this.props.set('PARENT', pInt(0));
  }

  override _onPropSync(key: string, value: PeblValue): void {
    switch (key) {
      case 'X': this._x = toNumber(value); break;
      case 'Y': this._y = toNumber(value); break;
      case 'WIDTH': this._width = toNumber(value); break;
      case 'HEIGHT': this._height = toNumber(value); break;
      case 'VISIBLE': this._visible = toInt(value) !== 0; break;
      case 'ZOOMX': this._zoomX = toNumber(value) || 1; break;
      case 'ZOOMY': this._zoomY = toNumber(value) || 1; break;
      case 'ROTATION': this._rotation = toNumber(value); break;
    }
  }

  get x(): number { return this._x; }
  get y(): number { return this._y; }
  get width(): number { return this._width; }
  get height(): number { return this._height; }
  get visible(): boolean { return this._visible; }
  get zoomX(): number { return this._zoomX; }
  get zoomY(): number { return this._zoomY; }
  get rotation(): number { return this._rotation; }

  addChild(child: PWidget): void {
    if (child.parentWidget && child.parentWidget !== this) {
      child.parentWidget.removeChild(child);
    }
    if (!this.children.includes(child)) {
      this.children.push(child);
    }
    if (child.parentWidget === null && child.objectType !== 'window') {
      activeAttachedWidgetCount++;
    }
    child.parentWidget = this;
    child.props.set('PARENT', pObj(this));
  }

  removeChild(child: PWidget): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    if (child.parentWidget === this) {
      if (child.objectType !== 'window' && activeAttachedWidgetCount > 0) {
        activeAttachedWidgetCount--;
      }
      child.parentWidget = null;
      child.props.set('PARENT', pInt(0));
    }
  }
}

export class PWindow extends PWidget {
  private _bgColor: PColor = DEFAULT_GREY;

  constructor(bgColor: PColor, width: number, height: number) {
    super('window', '<WINDOW>', width / 2, height / 2, width, height);
    this.props.set('BGCOLOR', pObj(bgColor));
  }

  override _onPropSync(key: string, value: PeblValue): void {
    super._onPropSync(key, value);
    if (key === 'BGCOLOR') {
      this._bgColor = value.kind === 'object' && value.obj instanceof PColor ? value.obj : DEFAULT_GREY;
    }
  }

  get bgColor(): PColor { return this._bgColor; }
}

export class PLabel extends PWidget {
  font: PFont;
  measureHook?: (label: PLabel) => void;
  private _text = '';
  private _direction = 1;
  private _formatted = false;

  constructor(text: string, font: PFont, measureHook?: (label: PLabel) => void) {
    super('label', '<LABEL>', 0, 0, 0, 0);
    this.font = font;
    this.measureHook = measureHook;
    this.props.set('TEXT', pStr(text));
    this.props.set('FONT', pObj(font));
    this.props.set('DIRECTION', pInt(1));
    this.props.set('LINEHEIGHT', pInt(0));
    this.onPropertyChange = (key, val) => {
      if (key === 'FONT' && val.kind === 'object' && val.obj instanceof PFont) {
        this.font = val.obj;
        this.measureHook?.(this);
      } else if (key === 'TEXT') {
        this.measureHook?.(this);
      }
    };
    this.measureHook?.(this);
  }

  override _onPropSync(key: string, value: PeblValue): void {
    super._onPropSync(key, value);
    if (key === 'TEXT') this._text = toStringVal(value);
    else if (key === 'DIRECTION') this._direction = toInt(value);
    else if (key === 'FORMATTED') this._formatted = toInt(value) !== 0;
    else if (key === 'FONT' && value.kind === 'object' && value.obj instanceof PFont) this.font = value.obj;
  }

  get text(): string { return this._text; }
  get direction(): number { return this._direction; }
  get formatted(): boolean { return this._formatted; }
}

export class PTextBox extends PWidget {
  font: PFont;
  cursorPos = 0;
  editable = false;
  lineBreaks: number[] = [];
  measureHook?: (tb: PTextBox) => void;
  private _text = '';
  private _lineWrap = true;
  private _justify = 'LEFT';
  private _isAdaptive = false;
  private _formatted = false;

  constructor(
    text: string,
    font: PFont,
    width: number,
    height: number,
    measureHook?: (tb: PTextBox) => void,
  ) {
    super('textbox', '<TEXTBOX>', 0, 0, width, height);
    this.font = font;
    this.measureHook = measureHook;
    this.props.set('TEXT', pStr(text));
    this.props.set('FONT', pObj(font));
    this.props.set('LINEWRAP', pInt(1));
    this.props.set('LINEHEIGHT', pInt(0));
    this.props.set('NUMTEXTLINES', pInt(0));
    this.props.set('TEXTCOMPLETE', pInt(1));
    this.props.set('JUSTIFY', pStr('LEFT'));
    this.props.set('ISADAPTIVE', pInt(0));
    this.props.set('ADAPTIVEMODE', pStr('scalefont'));
    this.props.set('REQUESTEDFONTSIZE', pInt(font.size));
    this.props.set('FORMATTED', pInt(0));
    this.onPropertyChange = (key, val) => {
      if (key === 'FONT' && val.kind === 'object' && val.obj instanceof PFont) {
        this.font = val.obj;
        this.measureHook?.(this);
      } else if (key === 'TEXT' || key === 'WIDTH' || key === 'HEIGHT' || key === 'JUSTIFY' || key === 'ISADAPTIVE' || key === 'FORMATTED') {
        this.measureHook?.(this);
      }
    };
    this.measureHook?.(this);
  }

  override _onPropSync(key: string, value: PeblValue): void {
    super._onPropSync(key, value);
    switch (key) {
      case 'TEXT': this._text = toStringVal(value); break;
      case 'LINEWRAP': this._lineWrap = toInt(value) !== 0; break;
      case 'JUSTIFY': this._justify = toStringVal(value).toUpperCase(); break;
      case 'ISADAPTIVE': this._isAdaptive = toInt(value) !== 0; break;
      case 'FORMATTED': this._formatted = toInt(value) !== 0; break;
      case 'FONT':
        if (value.kind === 'object' && value.obj instanceof PFont) this.font = value.obj;
        break;
    }
  }

  get text(): string { return this._text; }
  get lineWrap(): boolean { return this._lineWrap; }
  get justify(): string { return this._justify; }
  get isAdaptive(): boolean { return this._isAdaptive; }
  get formatted(): boolean { return this._formatted; }
}

export class PCanvas extends PWidget {
  dirty = true;
  baked = false;
  bgColor: PColor;

  private _canvasReady = false;
  private _w = 1;
  private _h = 1;
  private _pixels: Uint8ClampedArray<ArrayBuffer> | null = null;
  private _pixelsStaleFromClear = false;
  private _needsClear = true;
  private _clearR = 0;
  private _clearG = 0;
  private _clearB = 0;
  private _clearA = 0;
  private _clearCss = 'rgba(0, 0, 0, 0.000)';
  private _pendingPixels: number[] = [];
  private _pendingOverflowed = false;
  private _dirtyMinX = 0x7fffffff;
  private _dirtyMinY = 0x7fffffff;
  private _dirtyMaxX = -1;
  private _dirtyMaxY = -1;
  private _gpuHasUnmirroredWrites = false;
  private _readbackHook: (() => Uint8ClampedArray | null) | null = null;
  private _cachedImageData: ImageData | null = null;

  constructor(width: number, height: number, bgColor: PColor) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    super('canvas', '<CANVAS>', 0, 0, w, h);
    this._w = w;
    this._h = h;
    this.bgColor = bgColor;
    this.props.set('BGCOLOR', pObj(bgColor));
    this.reset(bgColor);
    this._canvasReady = true;
    this.onPropertyChange = (key, val) => {
      if (key === 'BGCOLOR' && val.kind === 'object' && val.obj instanceof PColor) {
        this.bgColor = val.obj;
        this.reset(val.obj);
        this.baked = false;
      }
    };
  }

  override _onPropSync(key: string, value: PeblValue): void {
    super._onPropSync(key, value);
    if (!this._canvasReady) return;
    if (key === 'WIDTH' || key === 'HEIGHT') {
      const nw = Math.max(1, Math.round(this.width));
      const nh = Math.max(1, Math.round(this.height));
      if (nw !== this._w || nh !== this._h) {
        this._w = nw;
        this._h = nh;
        this._pixels = null;
        this._pixelsStaleFromClear = false;
        this._cachedImageData = null;
        this._pendingPixels.length = 0;
        this._pendingOverflowed = false;
        this._resetDirtyRect();
        this._gpuHasUnmirroredWrites = false;
        this._readbackHook = null;
        this._needsClear = true;
        this.dirty = true;
        this.baked = false;
      }
    }
  }

  private _resetDirtyRect(): void {
    this._dirtyMinX = 0x7fffffff;
    this._dirtyMinY = 0x7fffffff;
    this._dirtyMaxX = -1;
    this._dirtyMaxY = -1;
  }

  private _expandDirtyRect(ix: number, iy: number): void {
    if (ix < this._dirtyMinX) this._dirtyMinX = ix;
    if (iy < this._dirtyMinY) this._dirtyMinY = iy;
    if (ix > this._dirtyMaxX) this._dirtyMaxX = ix;
    if (iy > this._dirtyMaxY) this._dirtyMaxY = iy;
  }

  get hasPixelBuffer(): boolean {
    return this._pixels !== null;
  }

  get pixels(): Uint8ClampedArray<ArrayBuffer> {
    return this.ensurePixels();
  }

  private ensurePixels(): Uint8ClampedArray<ArrayBuffer> {
    const w = this._w;
    const h = this._h;
    const byteLen = w * h * 4;

    if (this._gpuHasUnmirroredWrites && this._readbackHook) {
      const gpuData = this._readbackHook();
      if (gpuData && gpuData.length === byteLen) {
        if (!this._pixels || this._pixels.length !== byteLen) {
          this._pixels = new Uint8ClampedArray(byteLen);
          this._cachedImageData = null;
        }
        this._pixels.set(gpuData);
        this._pixelsStaleFromClear = false;
        this._gpuHasUnmirroredWrites = false;
      } else {
        this._gpuHasUnmirroredWrites = false;
      }
    }

    if (!this._pixels || this._pixels.length !== byteLen) {
      this._pixels = new Uint8ClampedArray(byteLen);
      this._cachedImageData = null;
      fillRgbaFast(this._pixels, this._clearR, this._clearG, this._clearB, this._clearA);
      this._pixelsStaleFromClear = false;
    } else if (this._pixelsStaleFromClear) {
      fillRgbaFast(this._pixels, this._clearR, this._clearG, this._clearB, this._clearA);
      this._pixelsStaleFromClear = false;
    }

    if (this._pendingPixels.length > 0) {
      const pending = this._pendingPixels;
      const buf = this._pixels;
      for (let i = 0; i < pending.length; i += 6) {
        const px = pending[i];
        const py = pending[i + 1];
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const idx = (py * w + px) * 4;
        buf[idx] = pending[i + 2];
        buf[idx + 1] = pending[i + 3];
        buf[idx + 2] = pending[i + 4];
        buf[idx + 3] = pending[i + 5];
        this._expandDirtyRect(px, py);
      }
      pending.length = 0;
    }

    return this._pixels;
  }

  /** Marks that GPU/vector operations were drawn directly to the offscreen canvas context. */
  markGpuWritten(readbackHook: () => Uint8ClampedArray | null): void {
    this._gpuHasUnmirroredWrites = true;
    this._readbackHook = readbackHook;
  }

  reset(bg = this.bgColor): void {
    this._clearR = bg.r;
    this._clearG = bg.g;
    this._clearB = bg.b;
    this._clearA = bg.a;
    this._clearCss = bg.toCss();
    this._needsClear = true;
    this._pendingPixels.length = 0;
    this._pendingOverflowed = false;
    this._resetDirtyRect();
    this._gpuHasUnmirroredWrites = false;
    this._readbackHook = null;
    if (this._pixels !== null) {
      this._pixelsStaleFromClear = true;
    }
    this.dirty = true;
  }

  setPixel(x: number, y: number, color: PColor): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    const w = this._w;
    const h = this._h;
    if (ix < 0 || iy < 0 || ix >= w || iy >= h) return;

    const r = color.r;
    const g = color.g;
    const b = color.b;
    const a = color.a;

    if (this._pixels !== null && !this._pixelsStaleFromClear && !this._gpuHasUnmirroredWrites) {
      const idx = (iy * w + ix) * 4;
      this._pixels[idx] = r;
      this._pixels[idx + 1] = g;
      this._pixels[idx + 2] = b;
      this._pixels[idx + 3] = a;
      this._expandDirtyRect(ix, iy);
      if (!this._pendingOverflowed) {
        if (this._pendingPixels.length < PENDING_PIXEL_THRESHOLD * 6) {
          this._pendingPixels.push(ix, iy, r, g, b, a);
        } else {
          this._pendingPixels.length = 0;
          this._pendingOverflowed = true;
        }
      }
    } else if (this._pendingPixels.length < PENDING_PIXEL_THRESHOLD * 6) {
      this._pendingPixels.push(ix, iy, r, g, b, a);
    } else {
      const buf = this.ensurePixels();
      this._pendingOverflowed = true;
      const idx = (iy * w + ix) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
      this._expandDirtyRect(ix, iy);
    }
    this.dirty = true;
  }

  getPixel(x: number, y: number): PColor {
    const ix = Math.round(x);
    const iy = Math.round(y);
    const w = this._w;
    const h = this._h;
    if (ix < 0 || iy < 0 || ix >= w || iy >= h) return new PColor(0, 0, 0, 0);

    // Fast path: uniform cleared canvas with no pixel writes or GPU draws
    if (
      (this._pixels === null || this._pixelsStaleFromClear) &&
      !this._gpuHasUnmirroredWrites &&
      this._pendingPixels.length === 0
    ) {
      return new PColor(this._clearR, this._clearG, this._clearB, this._clearA);
    }

    const buf = this.ensurePixels();
    const idx = (iy * w + ix) * 4;
    return new PColor(buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]);
  }

  private _uploadRectToContext(
    octx: CanvasRenderingContext2D,
    pixels: Uint8ClampedArray<ArrayBuffer>,
    w: number,
    h: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void {
    if (dw <= 0 || dh <= 0) return;
    if (typeof ImageData === 'function' && pixels.length === w * h * 4) {
      if (
        !this._cachedImageData ||
        this._cachedImageData.data !== pixels ||
        this._cachedImageData.width !== w ||
        this._cachedImageData.height !== h
      ) {
        this._cachedImageData = new ImageData(pixels, w, h);
      }
      if (dx === 0 && dy === 0 && dw === w && dh === h) {
        octx.putImageData(this._cachedImageData, 0, 0);
      } else {
        octx.putImageData(this._cachedImageData, 0, 0, dx, dy, dw, dh);
      }
      return;
    }
    const imgData = octx.createImageData(dw, dh);
    const dst = imgData.data;
    const rowBytes = dw * 4;
    for (let row = 0; row < dh; row++) {
      const srcStart = ((dy + row) * w + dx) * 4;
      dst.set(pixels.subarray(srcStart, srcStart + rowBytes), row * rowBytes);
    }
    octx.putImageData(imgData, dx, dy);
  }

  /** Synchronizes pending clear/pixel updates onto an offscreen 2D canvas context. */
  syncToContext2D(
    octx: CanvasRenderingContext2D,
    w: number,
    h: number,
    forceFullInit: boolean,
    readbackHook: () => Uint8ClampedArray | null,
  ): void {
    if (forceFullInit && this._gpuHasUnmirroredWrites && this._readbackHook) {
      this.ensurePixels();
    }

    const hasValidPixels = this._pixels !== null && !this._pixelsStaleFromClear;

    if (forceFullInit && hasValidPixels) {
      this._uploadRectToContext(octx, this._pixels!, w, h, 0, 0, w, h);
      this._needsClear = false;
      this._pendingPixels.length = 0;
      this._pendingOverflowed = false;
      this._resetDirtyRect();
      this.dirty = false;
      return;
    }

    const coversFullRect =
      hasValidPixels &&
      this._pendingOverflowed &&
      this._dirtyMinX === 0 &&
      this._dirtyMinY === 0 &&
      this._dirtyMaxX >= w - 1 &&
      this._dirtyMaxY >= h - 1;

    if (forceFullInit || this._needsClear) {
      if (!coversFullRect) {
        if (this._clearA === 0) {
          octx.clearRect(0, 0, w, h);
        } else if (this._clearA < 255) {
          octx.clearRect(0, 0, w, h);
          octx.fillStyle = this._clearCss;
          octx.fillRect(0, 0, w, h);
        } else {
          octx.fillStyle = this._clearCss;
          octx.fillRect(0, 0, w, h);
        }
      }
      this._needsClear = false;
    }

    if (!this._pendingOverflowed && this._pendingPixels.length > 0) {
      const pending = this._pendingPixels;
      let lastKey = -1;
      for (let i = 0; i < pending.length; i += 6) {
        const px = pending[i];
        const py = pending[i + 1];
        const r = pending[i + 2];
        const g = pending[i + 3];
        const b = pending[i + 4];
        const a = pending[i + 5];
        if (a === 0) {
          octx.clearRect(px, py, 1, 1);
        } else {
          const key = (((a << 24) | (b << 16) | (g << 8) | r) >>> 0);
          if (key !== lastKey) {
            octx.fillStyle =
              a === 255
                ? `rgb(${r}, ${g}, ${b})`
                : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
            lastKey = key;
          }
          if (a < 255) octx.clearRect(px, py, 1, 1);
          octx.fillRect(px, py, 1, 1);
        }
      }
      pending.length = 0;
      this._resetDirtyRect();
      if (!hasValidPixels) {
        this._gpuHasUnmirroredWrites = true;
        this._readbackHook = readbackHook;
      }
    } else if (hasValidPixels && this._dirtyMaxX >= this._dirtyMinX) {
      const dx = Math.max(0, this._dirtyMinX);
      const dy = Math.max(0, this._dirtyMinY);
      const dw = Math.min(w, this._dirtyMaxX + 1) - dx;
      const dh = Math.min(h, this._dirtyMaxY + 1) - dy;
      this._uploadRectToContext(octx, this._pixels!, w, h, dx, dy, dw, dh);
      this._pendingPixels.length = 0;
      this._pendingOverflowed = false;
      this._resetDirtyRect();
    }

    this.dirty = false;
  }
}

export class PImageBox extends PWidget {
  readonly path: string;
  imageData: unknown = null; // HTMLImageElement | ImageBitmap in browser

  constructor(path: string, width = 0, height = 0, imageData: unknown = null) {
    super('image', '<IMAGE>', 0, 0, width, height);
    this.path = path;
    this.imageData = imageData;
    this.props.set('FILENAME', pStr(path));
  }
}

export type ShapeKind =
  | '<LINE>'
  | '<THICKLINE>'
  | '<RECTANGLE>'
  | '<SQUARE>'
  | '<ELLIPSE>'
  | '<CIRCLE>'
  | '<POLYGON>'
  | '<BEZIER>';

export class PShape extends PWidget {
  readonly shapeKind: ShapeKind;
  private outlineColorExplicit = false;
  private _color: PColor = DEFAULT_WHITE;
  private _outlineColor: PColor | null = null;
  private _filled = false;
  private _r = 0;
  private _rx = 0;
  private _ry = 0;
  private _size = 0;
  private _x1 = 0;
  private _y1 = 0;
  private _x2 = 0;
  private _y2 = 0;
  private _thickness = 1;
  private _steps = 24;

  constructor(shapeKind: ShapeKind, x: number, y: number, color: PColor, filled: boolean) {
    super('shape', shapeKind, x, y, 0, 0);
    this.shapeKind = shapeKind;
    this.props.set('FILLED', pInt(filled ? 1 : 0));
    this.props.set('COLOR', pObj(color));
    this.props.set('OUTLINECOLOR', pObj(color));
    this.props.set('AA', pInt(1));
    this.onPropertyChange = (key, val) => {
      if (key === 'OUTLINECOLOR') {
        this.outlineColorExplicit = true;
      } else if (key === 'COLOR' && !this.outlineColorExplicit) {
        this.props.set('OUTLINECOLOR', val);
      } else if (key === 'R') {
        const d = toNumber(val) * 2;
        this.props.set('WIDTH', pNum(d));
        this.props.set('HEIGHT', pNum(d));
      } else if (key === 'SIZE') {
        const s = toNumber(val);
        this.props.set('WIDTH', pNum(s));
        this.props.set('HEIGHT', pNum(s));
      } else if (key === 'RX') {
        this.props.set('WIDTH', pNum(toNumber(val) * 2));
      } else if (key === 'RY') {
        this.props.set('HEIGHT', pNum(toNumber(val) * 2));
      }
    };
  }

  override _onPropSync(key: string, value: PeblValue): void {
    super._onPropSync(key, value);
    switch (key) {
      case 'COLOR':
        this._color = value.kind === 'object' && value.obj instanceof PColor ? value.obj : DEFAULT_WHITE;
        break;
      case 'OUTLINECOLOR':
        this._outlineColor = value.kind === 'object' && value.obj instanceof PColor ? value.obj : null;
        break;
      case 'FILLED': this._filled = toInt(value) !== 0; break;
      case 'R': this._r = toNumber(value); break;
      case 'RX': this._rx = toNumber(value); break;
      case 'RY': this._ry = toNumber(value); break;
      case 'SIZE': this._size = toNumber(value); break;
      case 'X1': this._x1 = toNumber(value); break;
      case 'Y1': this._y1 = toNumber(value); break;
      case 'X2': this._x2 = toNumber(value); break;
      case 'Y2': this._y2 = toNumber(value); break;
      case 'THICKNESS': this._thickness = toNumber(value); break;
      case 'STEPS': this._steps = toInt(value); break;
    }
  }

  get color(): PColor { return this._color; }
  get outlineColor(): PColor { return this._outlineColor ?? this._color; }
  get filled(): boolean { return this._filled; }
  get hasExplicitOutline(): boolean { return this.outlineColorExplicit; }
  get radius(): number { return this._r; }
  get radiusX(): number { return this._rx; }
  get radiusY(): number { return this._ry; }
  get squareSize(): number { return this._size; }
  get x1(): number { return this._x1; }
  get y1(): number { return this._y1; }
  get x2(): number { return this._x2; }
  get y2(): number { return this._y2; }
  get thickness(): number { return this._thickness; }
  get steps(): number { return this._steps; }
}

export interface AudioSourceSpec {
  type: 'sine' | 'square' | 'sawtooth' | 'chirp' | 'file';
  freq?: number;
  endFreq?: number;
  durationMs?: number;
  amplitude?: number;
  path?: string;
}

export class PAudioOut extends PeblObject {
  spec: AudioSourceSpec;
  panLeft = 1;
  panRight = 1;
  repeats = 0;
  stopHandle?: () => void;

  constructor(spec: AudioSourceSpec) {
    super('audio', '<AUDIOOUT>');
    this.spec = spec;
    this.props.set('FILENAME', pStr(spec.path ?? spec.type));
  }
}

export class PAudioIn extends PeblObject {
  readonly durationMs: number;
  readonly sampleRate: number;
  private buffer: Float32Array;
  private writeIndex = 0;
  private totalWritten = 0;
  private frameRmsCache: Float32Array | null = null;
  private cachedFrameStartTotal = -1;
  private cachedFrameCount = 0;
  private scanThreshold = Number.NaN;
  private scanSustainMs = Number.NaN;
  private scanNextFrame = 0;
  private scanRunStart = -1;
  private scanRunLen = 0;
  private scanTriggeredFrame = -1;
  private scanEndFrame = -1;
  private mediaStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private monitoring = false;

  constructor(durationMs: number, sampleRate = 44100) {
    super('audioin', '<AUDIOIN>');
    this.durationMs = Math.max(10, Math.round(durationMs));
    this.sampleRate = Math.max(8000, Math.round(sampleRate));
    const cap = Math.max(1, Math.round((this.durationMs * this.sampleRate) / 1000));
    this.buffer = new Float32Array(cap);
    this.props.set('DURATION', pInt(this.durationMs));
    this.props.set('SAMPLERATE', pInt(this.sampleRate));
    this.props.set('SAMPLES', pInt(0));
    this.props.set('MONITORING', pInt(0));
  }

  private resetVocalScanState(): void {
    this.scanThreshold = Number.NaN;
    this.scanSustainMs = Number.NaN;
    this.scanNextFrame = 0;
    this.scanRunStart = -1;
    this.scanRunLen = 0;
    this.scanTriggeredFrame = -1;
    this.scanEndFrame = -1;
  }

  get filledSamples(): number {
    return Math.min(this.totalWritten, this.buffer.length);
  }

  get isMonitoring(): boolean {
    return this.monitoring;
  }

  clear(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
    this.totalWritten = 0;
    this.cachedFrameStartTotal = -1;
    this.cachedFrameCount = 0;
    this.resetVocalScanState();
    this.props.set('SAMPLES', pInt(0));
  }

  pushSamples(chunk: Float32Array): void {
    const len = chunk.length;
    if (len === 0) return;
    const cap = this.buffer.length;
    if (len >= cap) {
      this.buffer.set(chunk.subarray(len - cap), 0);
      this.writeIndex = 0;
    } else {
      const firstSpace = cap - this.writeIndex;
      if (len <= firstSpace) {
        this.buffer.set(chunk, this.writeIndex);
        this.writeIndex += len;
        if (this.writeIndex === cap) this.writeIndex = 0;
      } else {
        this.buffer.set(chunk.subarray(0, firstSpace), this.writeIndex);
        const rem = len - firstSpace;
        this.buffer.set(chunk.subarray(firstSpace), 0);
        this.writeIndex = rem;
      }
    }
    this.totalWritten += len;
    this.props.set('SAMPLES', pInt(this.filledSamples));
  }

  getOrderedSamples(): Float32Array {
    const count = this.filledSamples;
    if (count === 0) return new Float32Array(0);
    const out = new Float32Array(count);
    const cap = this.buffer.length;
    if (this.totalWritten < cap) {
      out.set(this.buffer.subarray(0, count));
      return out;
    }
    const tailLen = cap - this.writeIndex;
    out.set(this.buffer.subarray(this.writeIndex, cap), 0);
    out.set(this.buffer.subarray(0, this.writeIndex), tailLen);
    return out;
  }

  computeStats(windowMs: number): [number, number, number] {
    return computeAudioStatsRing(
      this.buffer,
      this.writeIndex,
      this.filledSamples,
      this.sampleRate,
      windowMs,
    );
  }

  detectVocalOnset(threshold: number, sustainMs: number): [number, number, number] {
    const count = this.filledSamples;
    const totalMs = Math.round((count / Math.max(1, this.sampleRate)) * 1000);
    if (count === 0) return [0, 0, 0];

    const frameSize = Math.max(1, Math.round(this.sampleRate * 0.01)); // 10ms analysis frame
    const requiredFrames = Math.max(1, Math.ceil(Math.max(1, sustainMs) / 10));
    const numFrames = Math.floor(count / frameSize);
    if (numFrames === 0) return [totalMs, totalMs, 0];

    const cap = this.buffer.length;
    const maxFrames = Math.floor(cap / frameSize);
    if (!this.frameRmsCache || this.frameRmsCache.length < maxFrames) {
      this.frameRmsCache = new Float32Array(maxFrames);
      this.cachedFrameStartTotal = -1;
      this.cachedFrameCount = 0;
    }
    const frameRms = this.frameRmsCache;

    const streamStart = this.totalWritten - count;
    const baseOffset = this.totalWritten < cap ? 0 : this.writeIndex;
    if (this.cachedFrameStartTotal !== streamStart) {
      computeFrameRmsRingInto(this.buffer, baseOffset, frameSize, 0, numFrames, frameRms);
      this.cachedFrameStartTotal = streamStart;
      this.cachedFrameCount = numFrames;
      this.resetVocalScanState();
    } else if (this.cachedFrameCount < numFrames) {
      computeFrameRmsRingInto(
        this.buffer,
        baseOffset,
        frameSize,
        this.cachedFrameCount,
        numFrames,
        frameRms,
      );
      this.cachedFrameCount = numFrames;
    }

    if (this.scanThreshold !== threshold || this.scanSustainMs !== sustainMs) {
      this.scanThreshold = threshold;
      this.scanSustainMs = sustainMs;
      this.scanNextFrame = 0;
      this.scanRunStart = -1;
      this.scanRunLen = 0;
      this.scanTriggeredFrame = -1;
      this.scanEndFrame = -1;
    }

    if (this.scanTriggeredFrame < 0) {
      for (let f = this.scanNextFrame; f < numFrames; f++) {
        if (frameRms[f] >= threshold) {
          if (this.scanRunStart < 0) this.scanRunStart = f;
          this.scanRunLen++;
          if (this.scanRunLen >= requiredFrames) {
            this.scanTriggeredFrame = this.scanRunStart;
            this.scanEndFrame = this.scanTriggeredFrame + requiredFrames;
            this.scanNextFrame = f + 1;
            break;
          }
        } else {
          this.scanRunStart = -1;
          this.scanRunLen = 0;
        }
      }
      if (this.scanTriggeredFrame < 0) {
        this.scanNextFrame = numFrames;
        return [totalMs, totalMs, 0];
      }
    }

    const offsetThreshold = threshold * 0.7;
    while (this.scanEndFrame < numFrames && frameRms[this.scanEndFrame] >= offsetThreshold) {
      this.scanEndFrame++;
    }
    const onsetMs = Math.round(((this.scanTriggeredFrame * frameSize) / this.sampleRate) * 1000);
    const offsetMs = Math.round(((this.scanEndFrame * frameSize) / this.sampleRate) * 1000);
    return [onsetMs, Math.max(onsetMs, offsetMs), 1];
  }

  encodeWav(): Uint8Array {
    return encodePcm16WavRing(this.buffer, this.writeIndex, this.filledSamples, this.sampleRate);
  }

  async startLiveCapture(): Promise<boolean> {
    if (this.monitoring) return true;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof window === 'undefined'
    ) {
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const ctx = new AC({ sampleRate: this.sampleRate });
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev) => {
        const ch0 = ev.inputBuffer.getChannelData(0);
        this.pushSamples(ch0);
      };
      src.connect(proc);
      proc.connect(ctx.destination);
      this.mediaStream = stream;
      this.audioCtx = ctx;
      this.sourceNode = src;
      this.processorNode = proc;
      this.monitoring = true;
      this.props.set('MONITORING', pInt(1));
      return true;
    } catch {
      return false;
    }
  }

  stopLiveCapture(): void {
    this.monitoring = false;
    this.props.set('MONITORING', pInt(0));
    try { this.processorNode?.disconnect(); } catch { /* ignore */ }
    try { this.sourceNode?.disconnect(); } catch { /* ignore */ }
    this.processorNode = null;
    this.sourceNode = null;
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  dispose(): void {
    this.stopLiveCapture();
    this.frameRmsCache = null;
    this.cachedFrameStartTotal = -1;
    this.cachedFrameCount = 0;
    this.resetVocalScanState();
  }
}

export class PMovie extends PWidget {
  readonly path: string;
  readonly assetUrl: string | null;
  readonly videoEl: HTMLVideoElement | null = null;
  private isPlaying = false;

  constructor(path: string, width: number, height: number, assetUrl?: string | null) {
    super('movie', '<MOVIE>', width / 2, height / 2, Math.max(0, width), Math.max(0, height));
    this.path = path;
    this.assetUrl = assetUrl ?? null;
    this.props.set('FILENAME', pStr(path));
    this.props.set('PLAYING', pInt(0));
    this.props.set('DURATION', pInt(0));
    this.props.set('PLAYBACKPOSITION', pInt(0));
    this.props.set('VOLUME', pFloat(1));

    if (typeof document !== 'undefined' && this.assetUrl) {
      const video = document.createElement('video');
      video.src = this.assetUrl;
      video.crossOrigin = 'anonymous';
      video.playsInline = true;
      video.preload = 'auto';
      video.addEventListener('loadedmetadata', () => {
        if (Number.isFinite(video.duration)) {
          this.props.set('DURATION', pInt(Math.round(video.duration * 1000)));
        }
        if (this.width <= 0 && video.videoWidth > 0) {
          this.props.set('WIDTH', pInt(video.videoWidth));
        }
        if (this.height <= 0 && video.videoHeight > 0) {
          this.props.set('HEIGHT', pInt(video.videoHeight));
        }
      });
      video.addEventListener('timeupdate', () => {
        this.props.set('PLAYBACKPOSITION', pInt(Math.round(video.currentTime * 1000)));
      });
      video.addEventListener('ended', () => {
        this.isPlaying = false;
        this.props.set('PLAYING', pInt(0));
      });
      this.videoEl = video;
    }
  }

  get playing(): boolean {
    return this.isPlaying;
  }

  async play(): Promise<void> {
    this.isPlaying = true;
    this.props.set('PLAYING', pInt(1));
    if (this.videoEl) {
      try {
        await this.videoEl.play();
      } catch {
        // Headless/autoplay-blocked browsers still transition cleanly without throwing
      }
    }
  }

  pause(): void {
    this.isPlaying = false;
    this.props.set('PLAYING', pInt(0));
    try {
      this.videoEl?.pause();
    } catch {
      // ignore
    }
  }

  async waitUntilEnded(signal?: AbortSignal): Promise<void> {
    if (!this.videoEl) {
      this.isPlaying = false;
      this.props.set('PLAYING', pInt(0));
      return;
    }
    if (signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        this.videoEl?.removeEventListener('ended', done);
        this.videoEl?.removeEventListener('error', done);
        signal?.removeEventListener('abort', done);
        this.isPlaying = false;
        this.props.set('PLAYING', pInt(0));
        resolve();
      };
      this.videoEl?.addEventListener('ended', done, { once: true });
      this.videoEl?.addEventListener('error', done, { once: true });
      signal?.addEventListener('abort', done, { once: true });
      this.play().catch(done);
    });
  }

  dispose(): void {
    this.pause();
    if (this.videoEl) {
      this.videoEl.removeAttribute('src');
      this.videoEl.load();
    }
  }
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable?: ReadableStream<Uint8Array> | null;
  writable?: WritableStream<Uint8Array> | null;
}

export class PComPort extends PeblObject {
  readonly portNum: number;
  readonly baudRate: number;
  readonly mode: string;
  readonly rxQueue: number[] = [];
  readonly txQueue: number[] = [];
  private isOpen = false;
  private serialPort: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private mockOnTx?: (byteVal: number) => void;

  constructor(portNum: number, baudRate: number, mode = '8N1') {
    super('comport', '<COMPORT>');
    this.portNum = portNum;
    this.baudRate = baudRate;
    this.mode = mode;
    this.props.set('PORT', pInt(portNum));
    this.props.set('BAUD', pInt(baudRate));
    this.props.set('MODE', pStr(mode));
    this.props.set('OPEN', pInt(0));
  }

  get opened(): boolean {
    return this.isOpen;
  }

  attachMockStream(onTx?: (byteVal: number) => void): void {
    this.isOpen = true;
    this.mockOnTx = onTx;
    this.props.set('OPEN', pInt(1));
  }

  async openWebSerial(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !('serial' in navigator)) {
      return false;
    }
    try {
      const serial = (navigator as unknown as { serial?: { requestPort(): Promise<SerialPortLike> } }).serial;
      if (!serial?.requestPort) return false;
      const port = await serial.requestPort();
      await port.open({ baudRate: Math.max(300, this.baudRate) });
      this.serialPort = port;
      this.isOpen = true;
      this.props.set('OPEN', pInt(1));
      if (port.writable) {
        this.writer = port.writable.getWriter();
      }
      if (port.readable) {
        const reader = port.readable.getReader();
        this.reader = reader;
        (async () => {
          try {
            while (this.isOpen) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value) {
                for (let i = 0; i < value.length; i++) {
                  this.rxQueue.push(value[i]);
                }
              }
            }
          } catch {
            // Port disconnected or closed
          }
        })().catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  async sendByte(byteVal: number): Promise<boolean> {
    if (!this.isOpen) return false;
    const b = byteVal & 0xff;
    this.txQueue.push(b);
    this.mockOnTx?.(b);
    if (this.writer) {
      try {
        await this.writer.write(new Uint8Array([b]));
      } catch {
        return false;
      }
    }
    return true;
  }

  getByte(): number {
    if (this.rxQueue.length === 0) return -1;
    return this.rxQueue.shift()! & 0xff;
  }

  async close(): Promise<void> {
    this.isOpen = false;
    this.props.set('OPEN', pInt(0));
    try {
      await this.reader?.cancel();
      this.reader?.releaseLock();
    } catch {
      // ignore
    }
    try {
      this.writer?.releaseLock();
    } catch {
      // ignore
    }
    try {
      await this.serialPort?.close();
    } catch {
      // ignore
    }
    this.reader = null;
    this.writer = null;
    this.serialPort = null;
  }
}

function isUnicodeWhitespace(c: number): boolean {
  return (
    c === 0x00a0 ||
    c === 0xfeff ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

export class PFileStream extends PeblObject {
  readonly path: string;
  readonly mode: 'r' | 'w' | 'a' | 'o';
  private _content: string;
  private chunks: string[] | null = null;
  private allLines = false;
  private _length: number;
  private _nextCr = -2; // -2 = uninitialized, -1 = no '\r' remaining
  private _lastLineStart = 0;
  cursor = 0;
  closed = false;
  dirty = false;
  flushRegistered = false;
  flushCallback?: () => void;
  clearFlushRegistration?: () => void;

  constructor(path: string, mode: 'r' | 'w' | 'a' | 'o', content = '') {
    super('filestream', '<FILESTREAM>');
    this.path = path;
    this.mode = mode;
    this._content = content;
    this._length = content.length;
    this.cursor = mode === 'a' ? content.length : 0;
    this.props.set('FILENAME', pStr(path));
    this.props.set('MODE', pStr(mode));
  }

  appendLine(text: string): void {
    if (this.chunks === null) {
      if (this._content.length === 0) {
        this.chunks = [text];
        this.allLines = true;
      } else {
        this.chunks = [this._content, text + '\n'];
        this.allLines = false;
      }
    } else if (this.allLines) {
      this.chunks.push(text);
    } else {
      this.chunks.push(text + '\n');
    }
    this._length += text.length + 1;
    this.cursor = this._length;
    this._nextCr = -2;
    this.dirty = true;
  }

  appendChunk(text: string): void {
    if (text.length > 0) {
      if (this.chunks === null) {
        this.chunks = this._content.length > 0 ? [this._content, text] : [text];
        this.allLines = false;
      } else if (this.allLines) {
        this._content = this.chunks.join('\n') + '\n';
        this.chunks = [this._content, text];
        this.allLines = false;
      } else {
        this.chunks.push(text);
      }
      this._length += text.length;
      this.cursor = this._length;
      this._nextCr = -2;
    }
    this.dirty = true;
  }

  materialize(): string {
    if (this.chunks !== null) {
      this._content = this.allLines ? this.chunks.join('\n') + '\n' : this.chunks.join('');
      this.chunks = null;
      this.allLines = false;
      this._nextCr = -2;
    }
    return this._content;
  }

  get content(): string {
    return this.materialize();
  }

  set content(val: string) {
    this._content = val;
    this.chunks = null;
    this.allLines = false;
    this._length = val.length;
    this._nextCr = -2;
  }

  readLine(): string {
    const start = this.cursor;
    if (start >= this._length) return '';
    const text = this.chunks === null ? this._content : this.materialize();
    const len = text.length;

    // Fast path: Unix LF-only stream advancing monotonically (no '\r' present)
    if (this._nextCr === -1 && start >= this._lastLineStart) {
      this._lastLineStart = start;
      const nl = text.indexOf('\n', start);
      if (nl === -1) {
        this.cursor = len;
        return text.slice(start);
      }
      this.cursor = nl + 1;
      return text.slice(start, nl);
    }

    if (this._nextCr === -2 || start < this._lastLineStart) {
      this._nextCr = text.indexOf('\r', start);
    } else if (this._nextCr !== -1 && this._nextCr < start) {
      this._nextCr = text.indexOf('\r', start);
    }
    this._lastLineStart = start;

    const nl = text.indexOf('\n', start);
    const cr = this._nextCr;

    if (cr === -1) {
      if (nl === -1) {
        this.cursor = len;
        return text.slice(start);
      }
      this.cursor = nl + 1;
      return text.slice(start, nl);
    }

    if (nl !== -1 && nl < cr) {
      this.cursor = nl + 1;
      return text.slice(start, nl);
    }

    const line = text.slice(start, cr);
    this.cursor = cr + 1 < len && text.charCodeAt(cr + 1) === 10 ? cr + 2 : cr + 1;
    return line;
  }

  readWord(): string {
    const text = this.chunks === null ? this._content : this.materialize();
    const len = text.length;
    let cur = this.cursor;
    while (cur < len) {
      const c = text.charCodeAt(cur);
      if (c === 32 || (c >= 9 && c <= 13) || (c >= 160 && isUnicodeWhitespace(c))) {
        cur++;
      } else {
        break;
      }
    }
    const start = cur;
    while (cur < len) {
      const c = text.charCodeAt(cur);
      if (c === 32 || (c >= 9 && c <= 13) || (c >= 160 && isUnicodeWhitespace(c))) {
        break;
      }
      cur++;
    }
    this.cursor = cur;
    return cur > start ? text.slice(start, cur) : '';
  }

  get isEof(): boolean {
    return this.cursor >= this._length;
  }

  get isEol(): boolean {
    if (this.cursor >= this._length) return true;
    const text = this.chunks === null ? this._content : this.materialize();
    const ch = text.charCodeAt(this.cursor);
    return ch === 10 || ch === 13;
  }
}

export class PCustomObject extends PeblObject {
  constructor(name = '<CUSTOMOBJECT>') {
    super('custom', name.startsWith('<') ? name : `<${name.toUpperCase()}>`);
  }
}

export function makeCustomObject(name = '<CUSTOMOBJECT>'): PCustomObject {
  return new PCustomObject(name);
}

export function makeColorFromValue(v: PeblValue): PColor {
  if (v.kind === 'object' && v.obj instanceof PColor) return v.obj;
  if (v.kind === 'string') return resolveColorByName(v.value);
  return new PColor(128, 128, 128, 255);
}

export function getObjectSizeHW(obj: PeblObjectBase): PeblValue {
  if (obj instanceof PWidget) {
    return pList([pNum(Math.round(obj.height)), pNum(Math.round(obj.width))]);
  }
  return pList([pInt(0), pInt(0)]);
}
