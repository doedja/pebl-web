import {
  PAudioIn,
  PAudioOut,
  PCanvas,
  PColor,
  PFont,
  PImageBox,
  PLabel,
  PMovie,
  PShape,
  PTextBox,
  PWidget,
  PWindow,
  getObjectSizeHW,
  makeColorFromValue,
  makeCustomObject,
} from '../objects/peblObjects.js';
import {
  PEBL_UNDEF,
  pBool,
  pFloat,
  pInt,
  pList,
  pNum,
  pObj,
  pStr,
  toInt,
  toNumber,
  toStringVal,
  type PeblValue,
} from '../runtime/value.js';
import { ensureFontFamilyLoaded } from '../renderer/canvas2dRenderer.js';
import { normalizeVfsPath } from '../vfs/virtualFs.js';
import type { BuiltinMeta } from './types.js';

function obj(
  name: string,
  minArgs: number,
  maxArgs: number,
  signature: string,
  doc: string,
  fn: BuiltinMeta['fn'],
  status: BuiltinMeta['status'] = 'implemented',
): BuiltinMeta {
  return { name, namespace: 'PEBLObjects', category: 'Graphics & Audio', minArgs, maxArgs, status, signature, doc, fn };
}

function resolveObjPath(raw: string, ctx: { cwd: string }): string {
  const p = raw.replace(/\\/g, '/').trim();
  if (!p || p.startsWith('/')) return normalizeVfsPath(p);
  const cwd = ctx.cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cwd || cwd === '.' || cwd === '/') return normalizeVfsPath(p);
  return normalizeVfsPath(`${cwd}/${p}`);
}

function asWidget(v: PeblValue | undefined): PWidget | null {
  return v?.kind === 'object' && v.obj instanceof PWidget ? v.obj : null;
}

function asColor(v: PeblValue | undefined): PColor {
  if (!v) return new PColor(255, 255, 255);
  return makeColorFromValue(v);
}

function asFont(v: PeblValue | undefined): PFont {
  if (v?.kind === 'object' && v.obj instanceof PFont) return v.obj;
  return new PFont('DejaVuSans.ttf', 0, new PColor(255, 255, 255), new PColor(0, 0, 0, 0), 18, 1);
}

export const OBJECT_BUILTINS: BuiltinMeta[] = [
  obj('MAKEWINDOW', 0, 3, 'MakeWindow(color:"black", width:gVideoWidth, height:gVideoHeight)', 'Creates and attaches an experiment display window (defaults to black matching upstream; preserves primary window if already created).', (args, ctx) => {
    const color = args.length >= 1 ? asColor(args[0]) : makeColorFromValue(pStr('black'));
    const w = args.length >= 2 ? toInt(args[1]) : Math.max(320, toInt(ctx.getGlobal('gVideoWidth')) || 1280);
    const h = args.length >= 3 ? toInt(args[2]) : Math.max(240, toInt(ctx.getGlobal('gVideoHeight')) || 800);
    const win = new PWindow(color, w, h);
    if (!ctx.getMainWindow()) {
      ctx.setMainWindow(win);
      ctx.setGlobal('gVideoWidth', pInt(w));
      ctx.setGlobal('gVideoHeight', pInt(h));
      ctx.renderer.attachWindow(win);
    }
    ctx.onWindowCreated?.(win);
    return pObj(win);
  }),
  obj('RESIZEWINDOW', 3, 3, 'ResizeWindow(win, width, height)', 'Resizes logical display window dimensions.', ([winVal, wVal, hVal], ctx) => {
    const w = Math.max(100, toInt(wVal));
    const h = Math.max(100, toInt(hVal));
    if (winVal.kind === 'object' && winVal.obj instanceof PWindow) {
      winVal.obj.props.set('WIDTH', pInt(w));
      winVal.obj.props.set('HEIGHT', pInt(h));
      winVal.obj.props.set('X', pNum(w / 2));
      winVal.obj.props.set('Y', pNum(h / 2));
      ctx.renderer.attachWindow(winVal.obj);
    }
    ctx.setGlobal('gVideoWidth', pInt(w));
    ctx.setGlobal('gVideoHeight', pInt(h));
    return pInt(1);
  }),
  obj('MAKEIMAGE', 1, 1, 'MakeImage(path)', 'Loads image asset into a center-anchored PImageBox.', async ([p], ctx) => {
    const rawPath = toStringVal(p);
    const cleaned = rawPath.replace(/\\/g, '/').trim();
    const cwd = ctx.cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    const resolved =
      cleaned && !cleaned.startsWith('/') && cwd && cwd !== '.' && cwd !== '/'
        ? normalizeVfsPath(`${cwd}/${cleaned}`)
        : normalizeVfsPath(cleaned);
    const url =
      ctx.vfs.getBaseUrlForAsset?.(resolved) ??
      ctx.vfs.getBaseUrlForAsset?.(rawPath) ??
      null;
    if (url && ctx.renderer.loadImage) {
      const loaded = await ctx.renderer.loadImage(url);
      if (loaded) return pObj(new PImageBox(rawPath, loaded.width, loaded.height, loaded.data));
    }
    return pObj(new PImageBox(rawPath, 64, 64, null));
  }),
  obj('MAKETEXTBOX', 4, 4, 'MakeTextBox(text, font, width, height)', 'Creates a top-left anchored PTextBox widget.', ([t, f, w, h], ctx) => {
    const tb = new PTextBox(
      toStringVal(t),
      asFont(f),
      Math.max(10, toNumber(w)),
      Math.max(10, toNumber(h)),
      (box) => ctx.renderer.measureTextBox(box),
    );
    return pObj(tb);
  }),
  obj('MAKECANVAS', 2, 3, 'MakeCanvas(width, height, bgColor:"transparent")', 'Creates an offscreen pixel canvas widget (center-anchored).', (args) => {
    const bg = args.length >= 3 ? asColor(args[2]) : new PColor(0, 0, 0, 0);
    return pObj(new PCanvas(toNumber(args[0]), toNumber(args[1]), bg));
  }),
  obj('MAKECOLOR', 1, 1, 'MakeColor(name)', 'Resolves an X11/PEBL color name or hex code into a PColor.', ([v]) =>
    pObj(makeColorFromValue(v)),
  ),
  obj('MAKECOLORRGB', 3, 3, 'MakeColorRGB(r, g, b)', 'Creates a PColor from RGB integers (0-255).', ([r, g, b]) =>
    pObj(new PColor(toNumber(r), toNumber(g), toNumber(b), 255)),
  ),
  obj('MAKEFONT', 6, 6, 'MakeFont(file, style, size, fg, bg, aa)', 'Creates a PFont object matching upstream argument order.', ([file, style, size, fg, bg, aa]) => {
    const filename = toStringVal(file);
    void ensureFontFamilyLoaded(filename);
    return pObj(new PFont(filename, toInt(style), asColor(fg), asColor(bg), toNumber(size), toInt(aa)));
  }),
  obj('MAKELABEL', 2, 2, 'MakeLabel(text, font)', 'Creates a center-anchored PLabel widget.', ([text, font], ctx) => {
    const lbl = new PLabel(toStringVal(text), asFont(font), (l) => ctx.renderer.measureLabel(l));
    return pObj(lbl);
  }),
  obj('MOVE', 3, 3, 'Move(widget, x, y)', 'Moves widget to (x, y) logical coordinates (shifts X1/Y1/X2/Y2 for ThickLine).', ([wVal, x, y]) => {
    const w = asWidget(wVal);
    if (w) {
      const nx = toNumber(x);
      const ny = toNumber(y);
      if (w instanceof PShape && w.shapeKind === '<THICKLINE>') {
        const dx = nx - w.x;
        const dy = ny - w.y;
        w.setProperty('X1', pNum(toNumber(w.getProperty('X1')) + dx));
        w.setProperty('Y1', pNum(toNumber(w.getProperty('Y1')) + dy));
        w.setProperty('X2', pNum(toNumber(w.getProperty('X2')) + dx));
        w.setProperty('Y2', pNum(toNumber(w.getProperty('Y2')) + dy));
      }
      w.setProperty('X', pNum(nx));
      w.setProperty('Y', pNum(ny));
    }
    return pInt(1);
  }),
  obj('GETSIZE', 1, 1, 'GetSize(widget)', 'Returns [height, width] of widget (matching upstream PEBL!).', ([wVal]) => {
    if (wVal.kind === 'object') return getObjectSizeHW(wVal.obj);
    return pList([pInt(0), pInt(0)]);
  }),
  obj('ADDOBJECT', 2, 2, 'AddObject(widget, parent)', 'Attaches widget as child of Window or Canvas.', ([childVal, parentVal]) => {
    const child = asWidget(childVal);
    const parent = asWidget(parentVal);
    if (child && parent) parent.addChild(child);
    return pInt(1);
  }),
  obj('REMOVEOBJECT', 2, 2, 'RemoveObject(widget, parent)', 'Detaches widget from parent.', ([childVal, parentVal]) => {
    const child = asWidget(childVal);
    const parent = asWidget(parentVal);
    if (child && parent) parent.removeChild(child);
    return pInt(1);
  }),
  obj('SETPOINT', 4, 4, 'SetPoint(canvas, x, y, color)', 'Sets pixel color on canvas.', ([cVal, x, y, col]) => {
    if (cVal.kind === 'object' && cVal.obj instanceof PCanvas) {
      cVal.obj.setPixel(toNumber(x), toNumber(y), asColor(col));
    }
    return pInt(1);
  }),
  obj('SETPIXEL', 4, 4, 'SetPixel(canvas, x, y, color)', 'Alias for SetPoint.', ([cVal, x, y, col]) => {
    if (cVal.kind === 'object' && cVal.obj instanceof PCanvas) {
      cVal.obj.setPixel(toNumber(x), toNumber(y), asColor(col));
    }
    return pInt(1);
  }),
  obj('GETPIXELCOLOR', 3, 3, 'GetPixelColor(canvas, x, y)', 'Returns PColor of pixel on canvas.', ([cVal, x, y]) => {
    if (cVal.kind === 'object' && cVal.obj instanceof PCanvas) {
      return pObj(cVal.obj.getPixel(toNumber(x), toNumber(y)));
    }
    return pObj(new PColor(0, 0, 0, 255));
  }),
  obj('SETCURSORPOSITION', 2, 2, 'SetCursorPosition(textbox, pos)', 'Sets text cursor position in textbox.', ([tbVal, pos]) => {
    if (tbVal.kind === 'object' && tbVal.obj instanceof PTextBox) {
      tbVal.obj.cursorPos = Math.max(0, Math.min(tbVal.obj.text.length, toInt(pos)));
    }
    return pInt(1);
  }),
  obj('GETCURSORPOSITION', 1, 1, 'GetCursorPosition(textbox)', 'Gets text cursor position in textbox.', ([tbVal]) => {
    if (tbVal.kind === 'object' && tbVal.obj instanceof PTextBox) {
      return pInt(tbVal.obj.cursorPos);
    }
    return pInt(0);
  }),
  obj('GETPARENT', 1, 1, 'GetParent(widget)', 'Returns parent widget or 0.', ([wVal]) => {
    const w = asWidget(wVal);
    return w?.parentWidget ? pObj(w.parentWidget) : pInt(0);
  }),
  obj('SETEDITABLE', 2, 2, 'SetEditable(textbox, editable)', 'Enables or disables editing on a textbox.', ([tbVal, ed]) => {
    if (tbVal.kind === 'object' && tbVal.obj instanceof PTextBox) {
      tbVal.obj.editable = toInt(ed) !== 0;
    }
    return pInt(1);
  }),
  obj('SETTEXT', 2, 2, 'SetText(widget, text)', 'Sets text on Label or TextBox.', ([wVal, txt]) => {
    if (wVal.kind === 'object' && (wVal.obj instanceof PLabel || wVal.obj instanceof PTextBox)) {
      wVal.obj.setProperty('TEXT', pStr(toStringVal(txt)));
    }
    return pInt(1);
  }),
  obj('GETTEXT', 1, 1, 'GetText(widget)', 'Gets text string from Label or TextBox.', ([wVal]) => {
    if (wVal.kind === 'object' && (wVal.obj instanceof PLabel || wVal.obj instanceof PTextBox)) {
      return pStr(wVal.obj.text);
    }
    return pStr('');
  }),
  obj('GETLINEBREAKS', 1, 1, 'GetLineBreaks(textbox)', 'Returns 1-indexed line start positions of wrapped textbox.', ([tbVal]) => {
    if (tbVal.kind === 'object' && tbVal.obj instanceof PTextBox) {
      return pList(tbVal.obj.lineBreaks.map((i) => pInt(i + 1)));
    }
    return pList([]);
  }),
  obj('SETFONT', 2, 2, 'SetFont(widget, font)', 'Changes font on Label or TextBox.', ([wVal, fVal]) => {
    if (wVal.kind === 'object' && (wVal.obj instanceof PLabel || wVal.obj instanceof PTextBox)) {
      wVal.obj.setProperty('FONT', pObj(asFont(fVal)));
    }
    return pInt(1);
  }),
  obj('SHOW', 1, 1, 'Show(widget)', 'Makes widget visible.', ([wVal]) => {
    const w = asWidget(wVal);
    if (w) w.setProperty('VISIBLE', pInt(1));
    return pInt(1);
  }),
  obj('HIDE', 1, 1, 'Hide(widget)', 'Hides widget.', ([wVal]) => {
    const w = asWidget(wVal);
    if (w) w.setProperty('VISIBLE', pInt(0));
    return pInt(1);
  }),
  obj('PRINTPROPERTIES', 1, 1, 'PrintProperties(obj)', 'Prints all properties of a PEBL object.', ([v], ctx) => {
    if (v.kind === 'object') {
      const lines = v.obj.getPropertyList().map((k) => `  ${k}: ${toStringVal(v.obj.getProperty(k))}`);
      ctx.print(`${v.obj.toString()} {\n${lines.join('\n')}\n}`, true);
    }
    return v;
  }),
  obj('GETPROPERTYLIST', 1, 1, 'GetPropertyList(obj)', 'Returns list of property names on object.', ([v]) =>
    v.kind === 'object' ? pList(v.obj.getPropertyList().map(pStr)) : pList([]),
  ),
  obj('SETPROPERTY', 3, 3, 'SetProperty(obj, name, val)', 'Sets named property on object.', ([o, k, val]) => {
    if (o.kind === 'object') o.obj.setProperty(toStringVal(k), val);
    return val;
  }),
  obj('GETPROPERTY', 2, 2, 'GetProperty(obj, name)', 'Gets named property from object.', ([o, k]) =>
    o.kind === 'object' ? o.obj.getProperty(toStringVal(k)) : PEBL_UNDEF,
  ),
  obj('PROPERTYEXISTS', 2, 2, 'PropertyExists(obj, name)', 'Returns 1 if object has named property.', ([o, k]) =>
    pBool(o.kind === 'object' && o.obj.hasProperty(toStringVal(k))),
  ),
  obj('DRAW', 0, 1, 'Draw(win:gWin)', 'Renders window to screen (waiting for vsync), or synchronously bakes a non-window widget onto its parent canvas.', async (args, ctx) => {
    if (args.length >= 1 && args[0].kind === 'object' && args[0].obj instanceof PWidget && !(args[0].obj instanceof PWindow)) {
      ctx.renderer.drawToCanvas?.(args[0].obj);
      return pNum(ctx.events.now());
    }
    const win =
      args.length >= 1 && args[0].kind === 'object' && args[0].obj instanceof PWindow
        ? args[0].obj
        : ctx.getMainWindow() ?? undefined;
    const ts = await ctx.renderer.draw(win);
    return pNum(ts);
  }),
  obj('DRAWFOR', 2, 2, 'DrawFor(win, cycles)', 'Renders window for cycles consecutive display refreshes and returns elapsed ms.', async ([winVal, cyclesVal], ctx) => {
    const win =
      winVal.kind === 'object' && winVal.obj instanceof PWindow
        ? winVal.obj
        : ctx.getMainWindow() ?? undefined;
    const cycles = Math.max(1, toInt(cyclesVal));
    const t0 = ctx.events.now();
    for (let i = 0; i < cycles; i++) {
      await ctx.renderer.draw(win);
    }
    return pNum(Math.round(ctx.events.now() - t0));
  }),

  // Audio synthesis & playback
  obj('LOADSOUND', 1, 1, 'LoadSound(path)', 'Loads audio file via Web Audio API.', ([p], ctx) => {
    const rawPath = toStringVal(p);
    const resolved = resolveObjPath(rawPath, ctx);
    const pathToUse = ctx.vfs.getBaseUrlForAsset?.(resolved) ? resolved : rawPath;
    const sound = new PAudioOut({ type: 'file', path: pathToUse });
    ctx.audio.preload?.(sound, ctx.vfs);
    return pObj(sound);
  }),
  obj('LOADAUDIOFILE', 1, 1, 'LoadAudioFile(path)', 'Alias for LoadSound.', ([p], ctx) => {
    const rawPath = toStringVal(p);
    const resolved = resolveObjPath(rawPath, ctx);
    const pathToUse = ctx.vfs.getBaseUrlForAsset?.(resolved) ? resolved : rawPath;
    const sound = new PAudioOut({ type: 'file', path: pathToUse });
    ctx.audio.preload?.(sound, ctx.vfs);
    return pObj(sound);
  }),
  obj('MAKESINEWAVE', 3, 3, 'MakeSineWave(freq, durationMs, amp)', 'Synthesizes a sine wave tone.', ([f, d, a]) =>
    pObj(new PAudioOut({ type: 'sine', freq: toNumber(f), durationMs: toNumber(d), amplitude: toNumber(a) })),
  ),
  obj('MAKESQUAREWAVE', 2, 2, 'MakeSquareWave(freq, durationMs)', 'Synthesizes a square wave tone.', ([f, d]) =>
    pObj(new PAudioOut({ type: 'square', freq: toNumber(f), durationMs: toNumber(d), amplitude: 0.25 })),
  ),
  obj('MAKESAWTOOTHWAVE', 2, 2, 'MakeSawtoothWave(freq, durationMs)', 'Synthesizes a sawtooth wave tone.', ([f, d]) =>
    pObj(new PAudioOut({ type: 'sawtooth', freq: toNumber(f), durationMs: toNumber(d), amplitude: 0.25 })),
  ),
  obj('MAKECHIRP', 3, 3, 'MakeChirp(startFreq, endFreq, durationMs)', 'Synthesizes a linear frequency chirp.', ([f1, f2, d]) =>
    pObj(new PAudioOut({ type: 'chirp', freq: toNumber(f1), endFreq: toNumber(f2), durationMs: toNumber(d), amplitude: 0.3 })),
  ),
  obj('PLAYBACKGROUND', 1, 1, 'PlayBackground(sound)', 'Plays audio asynchronously without blocking.', ([s], ctx) => {
    if (s.kind === 'object' && s.obj instanceof PAudioOut) {
      ctx.audio.play(s.obj, false, ctx.vfs, ctx.onAudioWarning, ctx.abortSignal).catch(() => {});
    }
    return pInt(1);
  }),
  obj('PLAYFOREGROUND', 1, 1, 'PlayForeground(sound)', 'Plays audio and waits until completion.', async ([s], ctx) => {
    if (s.kind === 'object' && s.obj instanceof PAudioOut) {
      await ctx.audio.play(s.obj, true, ctx.vfs, ctx.onAudioWarning, ctx.abortSignal);
    }
    if (ctx.abortSignal?.aborted) {
      throw new DOMException('Experiment aborted', 'AbortError');
    }
    return pInt(1);
  }),
  obj('STOP', 1, 1, 'Stop(sound)', 'Stops active audio playback.', ([s], ctx) => {
    if (s.kind === 'object' && s.obj instanceof PAudioOut) ctx.audio.stop(s.obj);
    return pInt(1);
  }),
  obj('SETPANNING', 3, 3, 'SetPanning(sound, left, right)', 'Sets stereo panning weights (0..1).', ([s, l, r]) => {
    if (s.kind === 'object' && s.obj instanceof PAudioOut) {
      s.obj.panLeft = toNumber(l);
      s.obj.panRight = toNumber(r);
    }
    return pInt(1);
  }),
  obj('SETPLAYREPEATS', 2, 2, 'SetPlayRepeats(sound, n)', 'Sets repeat count for audio playback.', ([s, n]) => {
    if (s.kind === 'object' && s.obj instanceof PAudioOut) {
      s.obj.repeats = toInt(n);
    }
    return pInt(1);
  }),

  // Geometric primitives
  obj('LINE', 5, 5, 'Line(x, y, dx, dy, color)', 'Creates a line segment from (x, y) by (dx, dy).', ([x, y, dx, dy, col]) => {
    const sh = new PShape('<LINE>', toNumber(x), toNumber(y), asColor(col), false);
    sh.props.set('WIDTH', pNum(toNumber(dx)));
    sh.props.set('HEIGHT', pNum(toNumber(dy)));
    return pObj(sh);
  }),
  obj('THICKLINE', 6, 6, 'ThickLine(x1, y1, x2, y2, thickness, color)', 'Creates a thick line between (x1, y1) and (x2, y2).', ([x1, y1, x2, y2, t, col]) => {
    const sh = new PShape('<THICKLINE>', toNumber(x1), toNumber(y1), asColor(col), true);
    sh.props.set('X1', pNum(toNumber(x1)));
    sh.props.set('Y1', pNum(toNumber(y1)));
    sh.props.set('X2', pNum(toNumber(x2)));
    sh.props.set('Y2', pNum(toNumber(y2)));
    sh.props.set('THICKNESS', pNum(toNumber(t)));
    return pObj(sh);
  }),
  obj('RECTANGLE', 6, 6, 'Rectangle(x, y, width, height, color, filled)', 'Creates a center-anchored rectangle.', ([x, y, w, h, col, filled]) => {
    const sh = new PShape('<RECTANGLE>', toNumber(x), toNumber(y), asColor(col), toInt(filled) !== 0);
    sh.props.set('WIDTH', pNum(toNumber(w)));
    sh.props.set('HEIGHT', pNum(toNumber(h)));
    return pObj(sh);
  }),
  obj('SQUARE', 5, 5, 'Square(x, y, size, color, filled)', 'Creates a center-anchored square.', ([x, y, size, col, filled]) => {
    const s = toNumber(size);
    const sh = new PShape('<SQUARE>', toNumber(x), toNumber(y), asColor(col), toInt(filled) !== 0);
    sh.props.set('SIZE', pNum(s));
    sh.props.set('WIDTH', pNum(s));
    sh.props.set('HEIGHT', pNum(s));
    return pObj(sh);
  }),
  obj('ELLIPSE', 6, 6, 'Ellipse(x, y, rx, ry, color, filled)', 'Creates a center-anchored ellipse.', ([x, y, rx, ry, col, filled]) => {
    const sh = new PShape('<ELLIPSE>', toNumber(x), toNumber(y), asColor(col), toInt(filled) !== 0);
    sh.props.set('RX', pNum(toNumber(rx)));
    sh.props.set('RY', pNum(toNumber(ry)));
    sh.props.set('WIDTH', pNum(toNumber(rx) * 2));
    sh.props.set('HEIGHT', pNum(toNumber(ry) * 2));
    return pObj(sh);
  }),
  obj('CIRCLE', 5, 5, 'Circle(x, y, r, color, filled)', 'Creates a center-anchored circle.', ([x, y, r, col, filled]) => {
    const rad = toNumber(r);
    const sh = new PShape('<CIRCLE>', toNumber(x), toNumber(y), asColor(col), toInt(filled) !== 0);
    sh.props.set('R', pNum(rad));
    sh.props.set('WIDTH', pNum(rad * 2));
    sh.props.set('HEIGHT', pNum(rad * 2));
    return pObj(sh);
  }),
  obj('POLYGON', 6, 6, 'Polygon(x, y, xpoints, ypoints, color, filled)', 'Creates a polygon shape.', ([x, y, xp, yp, col, filled]) => {
    const sh = new PShape('<POLYGON>', toNumber(x), toNumber(y), asColor(col), toInt(filled) !== 0);
    sh.setProperty('XPOINTS', xp);
    sh.setProperty('YPOINTS', yp);
    return pObj(sh);
  }),
  obj('BEZIER', 6, 6, 'Bezier(x, y, xpoints, ypoints, steps, color)', 'Creates a Bezier curve shape.', ([x, y, xp, yp, steps, col]) => {
    const sh = new PShape('<BEZIER>', toNumber(x), toNumber(y), asColor(col), false);
    sh.setProperty('XPOINTS', xp);
    sh.setProperty('YPOINTS', yp);
    sh.props.set('STEPS', pInt(toInt(steps)));
    return pObj(sh);
  }),
  obj('ROTOZOOM', 5, 5, 'RotoZoom(widget, angleDeg, zoomX, zoomY, smooth)', 'Applies rotation and zoom scale to widget.', ([wVal, angle, zx, zy]) => {
    const w = asWidget(wVal);
    if (w) {
      w.setProperty('ROTATION', pNum(toNumber(angle)));
      w.setProperty('ZOOMX', pNum(toNumber(zx)));
      w.setProperty('ZOOMY', pNum(toNumber(zy)));
    }
    return pInt(1);
  }),

  obj('MAKECUSTOMOBJECT', 1, 1, 'MakeCustomObject(name)', 'Creates a dynamic property-bag custom object.', ([name]) =>
    pObj(makeCustomObject(toStringVal(name))),
  ),

  // Audio input / voice key (Web Audio + getUserMedia + PCM16 WAV)
  obj('MAKEAUDIOINPUTBUFFER', 1, 1, 'MakeAudioInputBuffer(ms)', 'Creates a circular PCM audio input buffer for microphone recording and voice-key timing.', ([msVal], ctx) => {
    const buf = new PAudioIn(toNumber(msVal));
    ctx.registerDisposable?.(() => buf.dispose());
    return pObj(buf);
  }),
  obj('SAVEAUDIOTOWAVEFILE', 2, 2, 'SaveAudioToWaveFile(filename, buf)', 'Encodes buffered PCM audio as a 16-bit mono RIFF/WAVE file in VirtualFS.', ([a, b], ctx) => {
    // Support upstream (filename, buf) order and defensive (buf, filename) order
    const buf =
      b.kind === 'object' && b.obj instanceof PAudioIn
        ? b.obj
        : a.kind === 'object' && a.obj instanceof PAudioIn
          ? a.obj
          : null;
    const rawPath = b.kind === 'object' && b.obj instanceof PAudioIn ? toStringVal(a) : toStringVal(b);
    if (!buf || !rawPath) return pInt(0);
    const resolved = resolveObjPath(rawPath, ctx);
    const wav = buf.encodeWav();
    if (ctx.vfs.writeBinary) {
      ctx.vfs.writeBinary(resolved, wav);
    } else {
      ctx.vfs.writeText(resolved, new TextDecoder('latin1').decode(wav));
    }
    return pInt(1);
  }),
  obj('GETVOCALRESPONSETIME', 3, 3, 'GetVocalResponseTime(buf, threshold, sustainMs)', 'Detects vocal onset/offset using frame RMS energy and sustain duration; returns [onsetMs, offsetMs, responded].', async ([bufVal, threshVal, sustainVal], ctx) => {
    if (bufVal.kind !== 'object' || !(bufVal.obj instanceof PAudioIn)) {
      return pList([pInt(0), pInt(0), pInt(0)]);
    }
    const buf = bufVal.obj;
    const threshold = toNumber(threshVal);
    const sustainMs = toNumber(sustainVal);
    if (buf.filledSamples > 0) {
      const [onset, offset, responded] = buf.detectVocalOnset(threshold, sustainMs);
      return pList([pInt(onset), pInt(offset), pInt(responded)]);
    }
    const started = await buf.startLiveCapture();
    if (!started) {
      return pList([pInt(buf.durationMs), pInt(buf.durationMs), pInt(0)]);
    }
    const deadline = ctx.events.now() + buf.durationMs;
    try {
      while (ctx.events.now() < deadline && !ctx.abortSignal?.aborted) {
        const [onset, offset, responded] = buf.detectVocalOnset(threshold, sustainMs);
        if (responded === 1) {
          return pList([pInt(onset), pInt(offset), pInt(1)]);
        }
        await ctx.events.wait(15);
      }
      const [onset, offset, responded] = buf.detectVocalOnset(threshold, sustainMs);
      return pList([pInt(onset), pInt(offset), pInt(responded)]);
    } finally {
      buf.stopLiveCapture();
    }
  }),
  obj('RECORDTOBUFFER', 1, 2, 'RecordToBuffer(buf, ms?)', 'Records microphone audio into the buffer for ms milliseconds (defaults to buffer capacity).', async (args, ctx) => {
    const bufVal = args[0];
    if (bufVal.kind !== 'object' || !(bufVal.obj instanceof PAudioIn)) return pInt(0);
    const buf = bufVal.obj;
    const duration = args.length >= 2 ? Math.max(10, toNumber(args[1])) : buf.durationMs;
    buf.clear();
    const started = await buf.startLiveCapture();
    if (started) {
      try {
        await ctx.events.wait(duration);
      } finally {
        buf.stopLiveCapture();
      }
    }
    return pInt(buf.filledSamples);
  }),
  obj('STARTAUDIOMONITOR', 1, 1, 'StartAudioMonitor(buf)', 'Starts live microphone capture into the PAudioIn ring buffer via getUserMedia.', async ([bufVal]) => {
    if (bufVal.kind !== 'object' || !(bufVal.obj instanceof PAudioIn)) return pInt(0);
    const ok = await bufVal.obj.startLiveCapture();
    return pInt(ok ? 1 : 0);
  }),
  obj('STOPAUDIOMONITOR', 1, 1, 'StopAudioMonitor(buf)', 'Stops live microphone capture on the PAudioIn buffer.', ([bufVal]) => {
    if (bufVal.kind === 'object' && bufVal.obj instanceof PAudioIn) {
      bufVal.obj.stopLiveCapture();
    }
    return pInt(1);
  }),
  obj('GETAUDIOSTATS', 2, 2, 'GetAudioStats(buf, windowMs)', 'Returns [energy, rms, signChanges] over the trailing windowMs of buffered audio.', ([bufVal, winMs]) => {
    if (bufVal.kind !== 'object' || !(bufVal.obj instanceof PAudioIn)) {
      return pList([pFloat(0), pFloat(0), pInt(0)]);
    }
    const [energy, rms, signChanges] = bufVal.obj.computeStats(toNumber(winMs));
    return pList([pFloat(energy), pFloat(rms), pInt(signChanges)]);
  }),

  // Video playback (HTMLVideoElement drawn directly to Canvas2D)
  obj('LOADMOVIE', 4, 4, 'LoadMovie(path, win, w, h)', 'Loads a video asset as a PMovie widget attached to win and rendered via HTMLVideoElement.', ([pathVal, winVal, wVal, hVal], ctx) => {
    const resolved = resolveObjPath(toStringVal(pathVal), ctx);
    const assetUrl = ctx.vfs.getBaseUrlForAsset?.(resolved) ?? null;
    const movie = new PMovie(resolved, toNumber(wVal), toNumber(hVal), assetUrl);
    ctx.registerDisposable?.(() => movie.dispose());
    const win = asWidget(winVal);
    if (win) win.addChild(movie);
    return pObj(movie);
  }),
  obj('STARTPLAYBACK', 1, 1, 'StartPlayback(movie)', 'Starts playback of a PMovie video widget.', async ([movieVal], ctx) => {
    if (movieVal.kind !== 'object' || !(movieVal.obj instanceof PMovie)) return pInt(0);
    await movieVal.obj.play();
    ctx.renderer.notifyMoviePlayback?.();
    return pInt(1);
  }),
  obj('PAUSEPLAYBACK', 1, 1, 'PausePlayback(movie)', 'Pauses playback of a PMovie video widget.', ([movieVal]) => {
    if (movieVal.kind !== 'object' || !(movieVal.obj instanceof PMovie)) return pInt(0);
    movieVal.obj.pause();
    return pInt(1);
  }),

  // Proprietary native eye-tracker SDKs (impossible inside standard browser sandbox)
  obj('CONNECTEYETRACKER', 0, 0, 'ConnectEyeTracker()', 'Proprietary native eye-tracker C SDK unavailable in browser sandbox.', () => pInt(0), 'unsupported'),
  obj('GETEYEOBJECT', 1, 1, 'GetEyeObject(tracker)', 'Proprietary native eye-tracker C SDK unavailable in browser sandbox.', () => pObj(makeCustomObject('EYE')), 'unsupported'),
  obj('SETEYETRACKERHANDLER', 2, 2, 'SetEyeTrackerHandler(tracker, fn)', 'Proprietary native eye-tracker C SDK unavailable in browser sandbox.', () => pInt(0), 'unsupported'),
];
