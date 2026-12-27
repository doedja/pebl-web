import {
  PAudioOut,
  PCanvas,
  PColor,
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
  makeCustomObject,
} from '../objects/peblObjects.js';
import { normalizeVfsPath } from '../vfs/virtualFs.js';
import {
  PeblExitSignal,
  PeblRuntimeError,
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
import type { BuiltinContext, BuiltinMeta } from './types.js';

function resolveEnvPath(raw: string, ctx: BuiltinContext): string {
  const p = raw.replace(/\\/g, '/').trim();
  if (!p || p.startsWith('/')) return normalizeVfsPath(p);
  const cwd = ctx.cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cwd || cwd === '.' || cwd === '/') return normalizeVfsPath(p);
  return normalizeVfsPath(`${cwd}/${p}`);
}

function env(
  name: string,
  minArgs: number,
  maxArgs: number,
  signature: string,
  doc: string,
  fn: BuiltinMeta['fn'],
  status: BuiltinMeta['status'] = 'implemented',
): BuiltinMeta {
  return { name, namespace: 'PEBLEnvironment', category: 'Timing, Input & System', minArgs, maxArgs, status, signature, doc, fn };
}

function listOfStrings(v: PeblValue): string[] {
  if (v.kind === 'list') return v.items.map(toStringVal);
  return [toStringVal(v)];
}

function getLiveGamepads(): Array<Gamepad | null> {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
    return [];
  }
  try {
    return Array.from(navigator.getGamepads() ?? []);
  } catch {
    return [];
  }
}

function resolveGamepad(joystickVal: PeblValue): Gamepad | null {
  const gps = getLiveGamepads();
  if (gps.length === 0) return null;
  let idx = -1;
  if (joystickVal.kind === 'object' && joystickVal.obj instanceof PCustomObject) {
    idx = toInt(joystickVal.obj.getProperty('INDEX'));
  } else if (joystickVal.kind === 'int' || joystickVal.kind === 'float') {
    idx = toInt(joystickVal);
  }
  if (idx >= 0 && gps[idx]) return gps[idx];
  if (idx >= 1 && gps[idx - 1]) return gps[idx - 1];
  return null;
}

function clampUnit(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(-1, Math.min(1, n));
}

export const ENV_BUILTINS: BuiltinMeta[] = [
  // Timing
  env('GETTIME', 0, 0, 'GetTime()', 'Returns monotonic elapsed milliseconds since experiment start.', (_args, ctx) =>
    pInt(Math.round(ctx.events.now() - ctx.getStartTime())),
  ),
  env('GETTIMEHP', 0, 0, 'GetTimeHP()', 'Returns high-precision elapsed milliseconds (float).', (_args, ctx) =>
    pFloat(ctx.events.now() - ctx.getStartTime()),
  ),
  env('GETTIMEOFDAY', 0, 0, 'GetTimeOfDay()', 'Returns Unix epoch time in seconds.', () =>
    pFloat(Date.now() / 1000),
  ),
  env('WAIT', 1, 1, 'Wait(ms)', 'Asynchronously pauses execution for ms milliseconds.', async ([ms], ctx) => {
    await ctx.events.wait(toNumber(ms));
    return pInt(1);
  }),
  env('GETOBJECTTIME', 1, 1, 'GetObjectTime(widget)', 'Returns monotonic object creation timestamp.', ([wVal], ctx) => {
    if (wVal.kind === 'object' && wVal.obj instanceof PWidget) {
      return pInt(Math.round(wVal.obj.createdTime - ctx.getStartTime()));
    }
    return pInt(0);
  }),
  env('TIMESTAMP', 0, 0, 'TimeStamp()', 'Returns human-readable current date/time string.', () =>
    pStr(new Date().toString()),
  ),

  // Mouse & cursor
  env('SHOWCURSOR', 1, 1, 'ShowCursor(visible)', 'Shows or hides mouse cursor over experiment stage.', ([v], ctx) => {
    const vis = toInt(v) !== 0;
    ctx.events.setCursorVisible(vis);
    ctx.renderer.setCursorVisible?.(vis);
    return pInt(vis ? 1 : 0);
  }),
  env('SETMOUSECURSORPOSITION', 2, 2, 'SetMouseCursorPosition(x, y)', 'Updates logical tracked mouse position.', ([x, y], ctx) => {
    ctx.events.setMousePosition(toNumber(x), toNumber(y));
    return pInt(1);
  }),
  env('GETMOUSECURSORPOSITION', 0, 0, 'GetMouseCursorPosition()', 'Returns [x, y] mouse coordinates.', (_args, ctx) => {
    const [x, y] = ctx.events.getMousePosition();
    return pList([pInt(x), pInt(y)]);
  }),
  env('GETMOUSESTATE', 0, 0, 'GetMouseState()', 'Returns [x, y, b1, b2, b3] mouse state.', (_args, ctx) =>
    pList(ctx.events.getMouseState().map((n) => pInt(n))),
  ),
  env('WAITFORMOUSEBUTTON', 0, 1, 'WaitForMouseButton(timeout:0)', 'Waits for mouse button press; returns [x, y, button, "<pressed>"] or "<timeout>".', async (args, ctx) => {
    const timeout = args.length >= 1 && toNumber(args[0]) > 0 ? toNumber(args[0]) : undefined;
    const [x, y, btn, state] = await ctx.events.waitForMouseButton(timeout);
    if (state === '<timeout>') return pStr('<timeout>');
    return pList([pInt(x), pInt(y), pInt(btn), pStr(state)]);
  }),
  env('WAITFORMOUSEBUTTONWITHTIMEOUT', 1, 2, 'WaitForMouseButtonWithTimeout(timeout, filter:0)', 'Waits for mouse button press with timeout; returns [x, y, button, "<pressed>"] or "<timeout>".', async ([t], ctx) => {
    const [x, y, btn, state] = await ctx.events.waitForMouseButton(toNumber(t));
    if (state === '<timeout>') return pStr('<timeout>');
    return pList([pInt(x), pInt(y), pInt(btn), pStr(state)]);
  }),

  // Keyboard
  env('ISKEYDOWN', 1, 1, 'IsKeyDown(key)', 'Returns 1 if specified key is currently held down.', ([k], ctx) =>
    pBool(ctx.events.isKeyDown(toStringVal(k))),
  ),
  env('ISKEYUP', 1, 1, 'IsKeyUp(key)', 'Returns 1 if specified key is currently released.', ([k], ctx) =>
    pBool(!ctx.events.isKeyDown(toStringVal(k))),
  ),
  env('ISANYKEYDOWN', 0, 0, 'IsAnyKeyDown()', 'Returns 1 if any key is currently held down.', (_args, ctx) =>
    pBool(ctx.events.isAnyKeyDown()),
  ),
  env('WAITFORKEYDOWN', 1, 1, 'WaitForKeyDown(key)', 'Waits until key is pressed.', async ([k], ctx) =>
    pStr(await ctx.events.waitForKeyPress(toStringVal(k))),
  ),
  env('WAITFORANYKEYDOWN', 0, 0, 'WaitForAnyKeyDown()', 'Waits until any key is pressed.', async (_args, ctx) =>
    pStr(await ctx.events.waitForAnyKeyPress()),
  ),
  env('WAITFORKEYUP', 1, 1, 'WaitForKeyUp(key)', 'Waits until key is released.', async ([k], ctx) =>
    pStr(await ctx.events.waitForKeyRelease(toStringVal(k))),
  ),
  env('WAITFORKEYPRESS', 1, 1, 'WaitForKeyPress(key)', 'Waits for press of specific key.', async ([k], ctx) =>
    pStr(await ctx.events.waitForKeyPress(toStringVal(k))),
  ),
  env('WAITFORANYKEYPRESS', 0, 0, 'WaitForAnyKeyPress()', 'Waits for any key press and returns key string.', async (_args, ctx) =>
    pStr(await ctx.events.waitForAnyKeyPress()),
  ),
  env('WAITFORKEYRELEASE', 1, 1, 'WaitForKeyRelease(key)', 'Waits for release of specific key.', async ([k], ctx) =>
    pStr(await ctx.events.waitForKeyRelease(toStringVal(k))),
  ),
  env('WAITFORLISTKEYPRESS', 1, 1, 'WaitForListKeyPress(keyList)', 'Waits for press of any key in keyList.', async ([list], ctx) =>
    pStr(await ctx.events.waitForListKeyPress(listOfStrings(list))),
  ),
  env('WAITFORKEYLISTDOWN', 1, 1, 'WaitForKeyListDown(keyList)', 'Waits until any key in keyList is down.', async ([list], ctx) =>
    pStr(await ctx.events.waitForListKeyPress(listOfStrings(list))),
  ),
  env('WAITFORALLKEYSUP', 0, 0, 'WaitForAllKeysUp()', 'Waits until all keys are released.', async (_args, ctx) => {
    await ctx.events.waitForAllKeysUp();
    return pInt(1);
  }),
  env('WAITFORANYKEYDOWNWITHTIMEOUT', 1, 1, 'WaitForAnyKeyDownWithTimeout(timeoutMs)', 'Waits for any key press or timeout.', async ([t], ctx) =>
    pStr(await ctx.events.waitForAnyKeyPress(toNumber(t))),
  ),
  env('WAITFORANYKEYPRESSWITHTIMEOUT', 1, 1, 'WaitForAnyKeyPressWithTimeout(timeoutMs)', 'Waits for any key press or timeout.', async ([t], ctx) =>
    pStr(await ctx.events.waitForAnyKeyPress(toNumber(t))),
  ),
  env('WAITFORLISTKEYPRESSWITHTIMEOUT', 2, 3, 'WaitForListKeyPressWithTimeout(keys, timeoutMs, style:1)', 'Waits for key from list or returns "<timeout>".', async (args, ctx) =>
    pStr(await ctx.events.waitForListKeyPress(listOfStrings(args[0]), toNumber(args[1]))),
  ),

  // Event loop & dispatch
  env('REGISTEREVENT', 5, 6, 'RegisterEvent(device, target, val, comp, handler, args:[])', 'Registers an event callback for StartEventLoop().', (args, ctx) => {
    ctx.events.registerEvent({
      device: toStringVal(args[0]).toUpperCase(),
      target: args[1].kind === 'int' || args[1].kind === 'float' ? args[1].value : toStringVal(args[1]),
      value: toNumber(args[2]),
      comparator: toStringVal(args[3]).toUpperCase(),
      handler: toStringVal(args[4]),
      extraArgs: args.length >= 6 && args[5].kind === 'list' ? args[5].items : [],
    });
    return pInt(1);
  }),
  env('STARTEVENTLOOP', 0, 0, 'StartEventLoop()', 'Runs the registered event loop until stopped; returns string or [x,y,btn,state] list.', async (_args, ctx) => {
    const res = await ctx.events.startEventLoop(async (handlerName, extraArgs, eventArg) => {
      const converted: PeblValue[] = (extraArgs as PeblValue[]).slice();
      if (typeof eventArg === 'string') converted.push(pStr(eventArg));
      else converted.push(pList(eventArg.map((x) => (typeof x === 'number' ? pNum(x) : pStr(x)))));
      try {
        return await ctx.callFunction(handlerName, converted);
      } catch {
        return pInt(0);
      }
    });
    if (Array.isArray(res)) {
      return pList([pInt(res[0]), pInt(res[1]), pInt(res[2]), pStr(res[3])]);
    }
    return pStr(res);
  }),
  env('CLEAREVENTLOOP', 0, 0, 'ClearEventLoop()', 'Clears all registered event loop handlers.', (_args, ctx) => {
    ctx.events.clearEventLoop();
    return pInt(1);
  }),
  env('CALLFUNCTION', 2, 2, 'CallFunction(fnName, argList)', 'Invokes a PEBL function dynamically by name.', async ([name, argList], ctx) => {
    const fnName = toStringVal(name);
    const args = argList.kind === 'list' ? argList.items : [argList];
    return ctx.callFunction(fnName, args);
  }),
  env('GETINPUT', 2, 4, 'GetInput(textbox, exitKey, acceptEmpty:1, ...)', 'Interactive text entry inside a PTextBox widget.', async (args, ctx) => {
    const tb = args[0].kind === 'object' && args[0].obj instanceof PTextBox ? args[0].obj : null;
    const exitKey = toStringVal(args[1] ?? pStr('<return>'));
    const initial = tb ? tb.text : '';
    if (tb) tb.editable = true;
    const result = await ctx.events.readTextInput(initial, exitKey, async (text, cursor) => {
      if (tb) {
        tb.setProperty('TEXT', pStr(text));
        tb.cursorPos = cursor;
        await ctx.renderer.draw(ctx.getMainWindow() ?? undefined);
      }
    });
    if (tb) {
      tb.editable = false;
      tb.setProperty('TEXT', pStr(result));
      await ctx.renderer.draw(ctx.getMainWindow() ?? undefined);
    }
    return pStr(result);
  }),
  env('GETTEXTBOXCURSORFROMCLICK', 3, 3, 'GetTextBoxCursorFromClick(textbox, x, y)', 'Maps window click coordinates to textbox caret index.', ([tbVal, x, y], ctx) => {
    if (tbVal.kind === 'object' && tbVal.obj instanceof PTextBox) {
      const localX = toNumber(x) - tbVal.obj.x;
      const localY = toNumber(y) - tbVal.obj.y;
      return pInt(ctx.renderer.getCursorFromClick(tbVal.obj, localX, localY));
    }
    return pInt(0);
  }),

  // Lifecycle & errors
  env('SIGNALFATALERROR', 1, 1, 'SignalFatalError(msg)', 'Halts experiment immediately with an error message.', ([msg]) => {
    throw new PeblRuntimeError(toStringVal(msg));
  }),
  env('EXITQUIETLY', 1, 2, 'ExitQuietly(msg, code:0)', 'Terminates experiment cleanly.', (args) => {
    throw new PeblExitSignal(toStringVal(args[0]), args.length >= 2 ? toInt(args[1]) : 0);
  }),

  // Strings, keys, display metadata
  env('TRANSLATEKEYCODE', 1, 1, 'TranslateKeyCode(key)', 'Normalizes key identifier string.', ([k]) =>
    pStr(toStringVal(k).toLowerCase()),
  ),
  env('TRANSLATESTRING', 1, 1, 'TranslateString(text)', 'Returns string (identity hook for i18n).', ([s]) => s),
  env('GETCURRENTSCREENRESOLUTION', 0, 0, 'GetCurrentScreenResolution()', 'Returns [width, height] of viewport/screen.', () => {
    if (typeof window !== 'undefined') {
      return pList([pInt(window.screen?.width || 1280), pInt(window.screen?.height || 800)]);
    }
    return pList([pInt(1280), pInt(800)]);
  }),
  env('GETVIDEOMODES', 0, 1, 'GetVideoModes()', 'Returns supported logical video resolution pairs.', () =>
    pList([
      pList([pInt(1920), pInt(1080)]),
      pList([pInt(1440), pInt(900)]),
      pList([pInt(1280), pInt(800)]),
      pList([pInt(1024), pInt(768)]),
      pList([pInt(800), pInt(600)]),
    ]),
  ),
  env('GETDRIVERS', 0, 0, 'GetDrivers()', 'Returns active rendering backend driver names.', () =>
    pList([pStr('canvas2d'), pStr('webaudio')]),
  ),
  env('GETPEBLVERSION', 0, 0, 'GetPEBLVersion()', 'Returns PEBL Web version string.', () =>
    pStr('PEBL Version 2.4'),
  ),
  env('GETSYSTEMTYPE', 0, 0, 'GetSystemType()', 'Returns "EMSCRIPTEN" for full upstream web stdlib compatibility.', () =>
    pStr('EMSCRIPTEN'),
  ),
  env('GETEXECUTABLENAME', 0, 0, 'GetExecutableName()', 'Returns runtime identifier.', () => pStr('pebl-web')),
  env('VARIABLEEXISTS', 1, 1, 'VariableExists(name)', 'Checks whether global or local variable name is defined.', ([v], ctx) => {
    const n = toStringVal(v);
    return pBool(ctx.hasGlobal(n) || ctx.hasLocal(n));
  }),

  // Clipboard
  env('COPYTOCLIPBOARD', 1, 1, 'CopyToClipboard(text)', 'Writes text to browser clipboard when permitted.', ([v], ctx) => {
    const text = toStringVal(v);
    ctx.clipboard = text;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    return pInt(1);
  }),
  env('COPYFROMCLIPBOARD', 0, 0, 'CopyFromClipboard()', 'Returns cached clipboard string.', async (_args, ctx) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        return pStr(await navigator.clipboard.readText());
      } catch {
        return pStr(ctx.clipboard);
      }
    }
    return pStr(ctx.clipboard);
  }),

  // Virtual File System
  env('ISDIRECTORY', 1, 1, 'IsDirectory(path)', 'Returns 1 if path is a directory in VirtualFS.', ([p], ctx) =>
    pBool(ctx.vfs.isDirectory(resolveEnvPath(toStringVal(p), ctx))),
  ),
  env('FILEEXISTS', 1, 1, 'FileExists(path)', 'Returns 1 if path exists in VirtualFS.', ([p], ctx) =>
    pBool(ctx.vfs.exists(resolveEnvPath(toStringVal(p), ctx))),
  ),
  env('GETDIRECTORYLISTING', 1, 1, 'GetDirectoryListing(path)', 'Lists entries inside VirtualFS directory.', ([p], ctx) =>
    pList(ctx.vfs.listDirectory(resolveEnvPath(toStringVal(p), ctx)).map(pStr)),
  ),
  env('MAKEDIRECTORY', 1, 1, 'MakeDirectory(path)', 'Creates directory in VirtualFS.', ([p], ctx) => {
    ctx.vfs.mkdir(resolveEnvPath(toStringVal(p), ctx));
    return pInt(1);
  }),
  env('GETHOMEDIRECTORY', 0, 0, 'GetHomeDirectory()', 'Returns virtual home directory.', () => pStr('/')),
  env('GETWORKINGDIRECTORY', 0, 0, 'GetWorkingDirectory()', 'Returns virtual working directory.', (_args, ctx) =>
    pStr(ctx.cwd),
  ),
  env('SETWORKINGDIRECTORY', 1, 1, 'SetWorkingDirectory(path)', 'Sets virtual working directory.', ([p], ctx) => {
    ctx.cwd = normalizeVfsPath(toStringVal(p)) || '/';
    return pInt(1);
  }),
  env('DELETEFILE', 1, 1, 'DeleteFile(path)', 'Deletes file from VirtualFS.', ([p], ctx) =>
    pBool(ctx.vfs.deleteFile(resolveEnvPath(toStringVal(p), ctx))),
  ),

  // Type predicates (19 upstream predicates)
  env('ISTEXT', 1, 1, 'IsText(v)', 'Returns 1 if v is a string.', ([v]) => pBool(v.kind === 'string')),
  env('ISSTRING', 1, 1, 'IsString(v)', 'Returns 1 if v is a string.', ([v]) => pBool(v.kind === 'string')),
  env('ISNUMBER', 1, 1, 'IsNumber(v)', 'Returns 1 if v is an integer or float.', ([v]) =>
    pBool(v.kind === 'int' || v.kind === 'float'),
  ),
  env('ISINTEGER', 1, 1, 'IsInteger(v)', 'Returns 1 if v is an integer.', ([v]) => pBool(v.kind === 'int')),
  env('ISFLOAT', 1, 1, 'IsFloat(v)', 'Returns 1 if v is a float.', ([v]) => pBool(v.kind === 'float')),
  env('ISLIST', 1, 1, 'IsList(v)', 'Returns 1 if v is a list.', ([v]) => pBool(v.kind === 'list')),
  env('ISTEXTBOX', 1, 1, 'IsTextBox(v)', 'Returns 1 if v is a PTextBox.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PTextBox),
  ),
  env('ISCANVAS', 1, 1, 'IsCanvas(v)', 'Returns 1 if v is a PCanvas.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PCanvas),
  ),
  env('ISIMAGE', 1, 1, 'IsImage(v)', 'Returns 1 if v is a PImageBox.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PImageBox),
  ),
  env('ISLABEL', 1, 1, 'IsLabel(v)', 'Returns 1 if v is a PLabel.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PLabel),
  ),
  env('ISAUDIOOUT', 1, 1, 'IsAudioOut(v)', 'Returns 1 if v is a PAudioOut.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PAudioOut),
  ),
  env('ISFONT', 1, 1, 'IsFont(v)', 'Returns 1 if v is a PFont.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PFont),
  ),
  env('ISCOLOR', 1, 1, 'IsColor(v)', 'Returns 1 if v is a PColor.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PColor),
  ),
  env('ISFILESTREAM', 1, 1, 'IsFileStream(v)', 'Returns 1 if v is a PFileStream.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PFileStream),
  ),
  env('ISWIDGET', 1, 1, 'IsWidget(v)', 'Returns 1 if v is a PWidget.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PWidget),
  ),
  env('ISWINDOW', 1, 1, 'IsWindow(v)', 'Returns 1 if v is a PWindow.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PWindow),
  ),
  env('ISSHAPE', 1, 1, 'IsShape(v)', 'Returns 1 if v is a geometric PShape.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PShape),
  ),
  env('ISCUSTOMOBJECT', 1, 1, 'IsCustomObject(v)', 'Returns 1 if v is a PCustomObject.', ([v]) =>
    pBool(v.kind === 'object' && v.obj instanceof PCustomObject),
  ),
  env('ISPEBLOBJECT', 1, 1, 'IsPEBLObject(v)', 'Returns 1 if v is any PEBL object.', ([v]) =>
    pBool(v.kind === 'object'),
  ),

  // VirtualFS preview & movie playback; OS shell/process APIs are unsupported browser sandbox boundaries
  env('LAUNCHFILE', 1, 1, 'LaunchFile(path)', 'Opens a VirtualFS file in a new browser tab via Blob URL.', ([pathVal], ctx) => {
    const resolved = resolveEnvPath(toStringVal(pathVal), ctx);
    if (!ctx.vfs.exists(resolved)) return pInt(0);
    const lower = resolved.toLowerCase();
    const mime =
      lower.endsWith('.html') || lower.endsWith('.htm')
        ? 'text/html;charset=utf-8'
        : lower.endsWith('.csv')
          ? 'text/csv;charset=utf-8'
          : lower.endsWith('.json')
            ? 'application/json;charset=utf-8'
            : lower.endsWith('.wav')
              ? 'audio/wav'
              : lower.endsWith('.png')
                ? 'image/png'
                : 'text/plain;charset=utf-8';
    ctx.onFileLaunched?.(resolved, mime);
    if (typeof window !== 'undefined' && typeof Blob !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      const existingUrl = ctx.vfs.getBaseUrlForAsset?.(resolved);
      if (existingUrl) {
        window.open(existingUrl, '_blank', 'noopener,noreferrer');
      } else {
        const bin = ctx.vfs.readBinary(resolved);
        const blob = bin
          ? new Blob([new Uint8Array(bin)], { type: mime })
          : new Blob([ctx.vfs.readText(resolved)], { type: mime });
        const blobUrl = URL.createObjectURL(blob);
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      }
    }
    return pInt(1);
  }),
  env('SYSTEMCALL', 1, 2, 'SystemCall(cmd, args)', 'OS shell execution unavailable in browser sandbox.', () => pInt(0), 'unsupported'),
  env('SYSTEMCALLUPDATE', 1, 2, 'SystemCallUpdate(cmd, args)', 'OS shell execution unavailable in browser sandbox.', () => pInt(0), 'unsupported'),
  env('CHECKPROCESSSTATUS', 1, 1, 'CheckProcessStatus(pid)', 'OS process inspection unavailable in browser sandbox.', () => pInt(0), 'unsupported'),
  env('PLAYMOVIE', 1, 1, 'PlayMovie(movie)', 'Plays a PMovie video widget until completion (or abort).', async ([movieVal], ctx) => {
    if (movieVal.kind !== 'object' || !(movieVal.obj instanceof PMovie)) return pInt(0);
    ctx.renderer.notifyMoviePlayback?.();
    await movieVal.obj.waitUntilEnded(ctx.abortSignal);
    return pInt(1);
  }),
  env('GETNUMJOYSTICKS', 0, 0, 'GetNumJoysticks()', 'Returns number of connected gamepads via Web Gamepad API.', () =>
    pInt(getLiveGamepads().filter(Boolean).length),
  ),
  env('OPENJOYSTICK', 1, 1, 'OpenJoystick(idx)', 'Opens a connected Web Gamepad by 0-based (or 1-based fallback) index.', ([idxVal]) => {
    const gps = getLiveGamepads();
    const rawIdx = toInt(idxVal);
    let resolved = -1;
    if (rawIdx >= 0 && gps[rawIdx]) resolved = rawIdx;
    else if (rawIdx >= 1 && gps[rawIdx - 1]) resolved = rawIdx - 1;
    if (resolved < 0) return pInt(0);
    const obj = makeCustomObject('JOYSTICK');
    obj.setProperty('INDEX', pInt(resolved));
    obj.setProperty('ID', pStr(gps[resolved]?.id ?? ''));
    return pObj(obj);
  }),
  env('GETNUMJOYSTICKAXES', 1, 1, 'GetNumJoystickAxes(j)', 'Returns number of analog axes on the gamepad.', ([j]) => {
    const gp = resolveGamepad(j);
    return pInt(gp ? gp.axes.length : 0);
  }),
  env('GETNUMJOYSTICKBALLS', 1, 1, 'GetNumJoystickBalls(j)', 'Returns number of trackballs (always 0 on standard Web Gamepads).', () =>
    pInt(0),
  ),
  env('GETNUMJOYSTICKBUTTONS', 1, 1, 'GetNumJoystickButtons(j)', 'Returns number of buttons on the gamepad.', ([j]) => {
    const gp = resolveGamepad(j);
    return pInt(gp ? gp.buttons.length : 0);
  }),
  env('GETNUMJOYSTICKHATS', 1, 1, 'GetNumJoystickHats(j)', 'Returns 1 when standard D-pad hat buttons (12-15) are available.', ([j]) => {
    const gp = resolveGamepad(j);
    return pInt(gp && gp.buttons.length >= 16 ? 1 : 0);
  }),
  env('GETJOYSTICKBUTTONSTATE', 2, 2, 'GetJoystickButtonState(j, b)', 'Returns 1 if gamepad button is pressed, else 0 (1-based PEBL indexing with 0 fallback).', ([j, bVal]) => {
    const gp = resolveGamepad(j);
    if (!gp) return pInt(0);
    const raw = toInt(bVal);
    const idx = raw >= 1 ? raw - 1 : 0;
    return pInt(gp.buttons[idx]?.pressed ? 1 : 0);
  }),
  env('GETJOYSTICKAXISSTATE', 2, 2, 'GetJoystickAxisState(j, a)', 'Returns gamepad axis scaled to SDL signed 16-bit integer (-32767..32767).', ([j, aVal]) => {
    const gp = resolveGamepad(j);
    if (!gp) return pInt(0);
    const raw = toInt(aVal);
    const idx = raw >= 1 ? raw - 1 : 0;
    const axis = gp.axes[idx];
    return pInt(axis === undefined ? 0 : Math.round(clampUnit(axis) * 32767));
  }),
  env('GETJOYSTICKHATSTATE', 2, 2, 'GetJoystickHatState(j, h)', 'Maps standard D-pad buttons (12-15) to SDL hat bitmask (up=1, right=2, down=4, left=8).', ([j]) => {
    const gp = resolveGamepad(j);
    if (!gp || gp.buttons.length < 16) return pInt(0);
    let mask = 0;
    if (gp.buttons[12]?.pressed) mask |= 1;
    if (gp.buttons[15]?.pressed) mask |= 2;
    if (gp.buttons[13]?.pressed) mask |= 4;
    if (gp.buttons[14]?.pressed) mask |= 8;
    return pInt(mask);
  }),
  env('GETJOYSTICKBALLSTATE', 2, 2, 'GetJoystickBallState(j, b)', 'Returns [0, 0] trackball delta on Web Gamepads.', () =>
    pList([pInt(0), pInt(0)]),
  ),
];
