export type PeblEventKind = 'key_press' | 'key_release' | 'mouse_button' | 'mouse_move';

export interface PeblInputEvent {
  kind: PeblEventKind;
  key?: string;
  x?: number;
  y?: number;
  button?: number; // 1=left, 2=middle, 3=right
  pressed?: boolean;
  timestamp: number;
}

export interface RegisteredEvent {
  device: string;
  target: string | number;
  value: number;
  comparator: string;
  handler: string;
  extraArgs: unknown[];
  fired?: boolean;
}

export type EventLoopCallback = (
  handlerName: string,
  extraArgs: unknown[],
  eventArg: string | Array<string | number>,
) => Promise<unknown>;

export function normalizeBrowserKey(e: KeyboardEvent): string {
  const k = e.key;
  switch (k) {
    case ' ':
      return ' ';
    case 'Enter':
      return '<return>';
    case 'Escape':
      return '<esc>';
    case 'Backspace':
      return '<backspace>';
    case 'Tab':
      return '<tab>';
    case 'Delete':
      return '<delete>';
    case 'ArrowLeft':
      return '<left>';
    case 'ArrowRight':
      return '<right>';
    case 'ArrowUp':
      return '<up>';
    case 'ArrowDown':
      return '<down>';
    case 'Home':
      return '<home>';
    case 'End':
      return '<end>';
    case 'PageUp':
      return '<pageup>';
    case 'PageDown':
      return '<pagedown>';
    case 'Shift':
      return e.code === 'ShiftRight' ? '<rshift>' : '<lshift>';
    case 'Control':
      return e.code === 'ControlRight' ? '<rctrl>' : '<lctrl>';
    case 'Alt':
      return e.code === 'AltRight' ? '<ralt>' : '<lalt>';
    case 'Meta':
      return e.code === 'MetaRight' ? '<rsuper>' : '<lsuper>';
    case 'CapsLock':
      return '<capslock>';
  }
  if (/^F([1-9]|1[0-2])$/.test(k)) {
    return `<${k.toLowerCase()}>`;
  }
  if (e.code?.startsWith('Numpad') && /^Numpad[0-9]$/.test(e.code)) {
    return `<kp_${e.code.slice(6)}>`;
  }
  if (k.length === 1) {
    return k.toLowerCase();
  }
  return k.toLowerCase();
}

export function keysMatch(actual: string, expected: string): boolean {
  const a = actual.toLowerCase();
  const b = expected.toLowerCase();
  if (a === b) return true;
  if (b === '<anykey>') return true;
  if (b === '<space>' && a === ' ') return true;
  if (a === '<space>' && b === ' ') return true;
  if ((b === '<return>' || b === '<enter>') && (a === '<return>' || a === '\r' || a === '\n')) return true;
  if ((b === '<esc>' || b === '<escape>') && a === '<esc>') return true;
  // Preserve distinct <lshift> vs <rshift> physical identity! Only generic <shift> matches either.
  if (b === '<shift>' && (a === '<lshift>' || a === '<rshift>')) return true;
  if (b === '<ctrl>' && (a === '<lctrl>' || a === '<rctrl>')) return true;
  if (b === '<alt>' && (a === '<lalt>' || a === '<ralt>')) return true;
  if ((b === '<left>' || b === 'left') && a === '<left>') return true;
  if ((b === '<right>' || b === 'right') && a === '<right>') return true;
  if ((b === '<up>' || b === 'up') && a === '<up>') return true;
  if ((b === '<down>' || b === 'down') && a === '<down>') return true;
  return false;
}

function evalComparator(current: number, comparator: string, target: number): boolean {
  switch (comparator.toUpperCase()) {
    case '<GT>':
      return current > target;
    case '<LT>':
      return current < target;
    case '<LEQ>':
      return current <= target;
    case '<EQUAL>':
    case '<EQ>':
      return Math.abs(current - target) < 2;
    case '<NEQ>':
      return Math.abs(current - target) >= 2;
    case '<GEQ>':
    default:
      return current >= target;
  }
}

export interface EventControllerOptions {
  abortSignal?: AbortSignal;
  autoReplyForTests?: boolean;
  scriptedEvents?: PeblInputEvent[];
  maxWaitMs?: number;
  onEmergencyAbort?: () => void;
}

export class EventController {
  private readonly pressedKeys = new Set<string>();
  private mouseX = 640;
  private mouseY = 400;
  private mouseButtons = [0, 0, 0];
  private queue: PeblInputEvent[] = [];
  private waiters: Array<(ev: PeblInputEvent | null) => void> = [];
  private registeredEvents: RegisteredEvent[] = [];
  private abortSignal?: AbortSignal;
  private scriptedQueue: PeblInputEvent[] = [];
  private autoReplyForTests = false;
  private autoKeyCycle = 0;
  private virtualClockMs: number | null = null;
  private startTimeMs = 0;
  private cleanupFns: Array<() => void> = [];
  private cursorVisible = true;
  private eventLoopRunning = false;
  private onEmergencyAbort?: () => void;
  private timerCallbackDispatcher?: EventLoopCallback;
  private onAbortWake?: () => void;

  constructor(opts: EventControllerOptions = {}) {
    this.abortSignal = opts.abortSignal;
    this.autoReplyForTests = opts.autoReplyForTests ?? false;
    this.onEmergencyAbort = opts.onEmergencyAbort;
    if (opts.scriptedEvents) {
      this.scriptedQueue = [...opts.scriptedEvents];
    }
    if (this.abortSignal) {
      this.onAbortWake = () => {
        this.wakeAll(null);
      };
      this.abortSignal.addEventListener('abort', this.onAbortWake);
    }
  }

  setStartTime(ms: number): void {
    this.startTimeMs = ms;
  }

  setTimerCallbackDispatcher(cb: EventLoopCallback): void {
    this.timerCallbackDispatcher = cb;
  }

  now(): number {
    if (this.virtualClockMs !== null) return this.virtualClockMs;
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  /** Experiment-relative monotonic clock in ms — identical to PEBL GetTime(). */
  elapsedNow(): number {
    return this.now() - this.startTimeMs;
  }

  attachToDom(
    canvas: HTMLCanvasElement,
    clientToWindow: (cx: number, cy: number) => [number, number],
  ): void {
    this.detachDom();
    const onKeyDown = (e: KeyboardEvent) => {
      // Emergency abort shortcut (WCAG No Keyboard Trap escape hatch)
      if (e.shiftKey && e.key === 'Escape') {
        e.preventDefault();
        this.onEmergencyAbort?.();
        return;
      }
      if (e.metaKey && ['r', 'l', 'w', 't', 'k', 'i'].includes(e.key.toLowerCase())) return;
      // Preserve Tab navigation for accessibility; only prevent Space/Arrow scrolling during runs.
      if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault();
        }
      }
      if (e.repeat) return;
      const key = normalizeBrowserKey(e);
      this.pressedKeys.add(key);
      this.pushEvent({ kind: 'key_press', key, timestamp: this.now() });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const key = normalizeBrowserKey(e);
      this.pressedKeys.delete(key);
      this.pushEvent({ kind: 'key_release', key, timestamp: this.now() });
    };

    const onPointerMove = (e: PointerEvent) => {
      const [x, y] = clientToWindow(e.clientX, e.clientY);
      this.mouseX = x;
      this.mouseY = y;
      this.pushEvent({ kind: 'mouse_move', x, y, timestamp: this.now() });
    };

    const onPointerDown = (e: PointerEvent) => {
      if (typeof document === 'undefined' || document.activeElement !== canvas) {
        canvas.focus({ preventScroll: true });
      }
      const [x, y] = clientToWindow(e.clientX, e.clientY);
      this.mouseX = x;
      this.mouseY = y;
      const button = e.button === 2 ? 3 : e.button === 1 ? 2 : 1;
      this.mouseButtons[button - 1] = 1;
      this.pushEvent({ kind: 'mouse_button', button, x, y, pressed: true, timestamp: this.now() });
    };

    const onPointerUp = (e: PointerEvent) => {
      const [x, y] = clientToWindow(e.clientX, e.clientY);
      this.mouseX = x;
      this.mouseY = y;
      const button = e.button === 2 ? 3 : e.button === 1 ? 2 : 1;
      this.mouseButtons[button - 1] = 0;
      this.pushEvent({ kind: 'mouse_button', button, x, y, pressed: false, timestamp: this.now() });
    };

    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('pointermove', onPointerMove, { passive: true });
    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    canvas.addEventListener('contextmenu', onContextMenu);

    this.cleanupFns.push(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
    });
  }

  detachDom(): void {
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
  }

  injectEvent(ev: Omit<PeblInputEvent, 'timestamp'>): void {
    const full: PeblInputEvent = { ...ev, timestamp: this.now() };
    if (full.kind === 'key_press' && full.key) this.pressedKeys.add(full.key.toLowerCase());
    if (full.kind === 'key_release' && full.key) this.pressedKeys.delete(full.key.toLowerCase());
    if (full.x !== undefined) this.mouseX = full.x;
    if (full.y !== undefined) this.mouseY = full.y;
    if (full.kind === 'mouse_button' && full.button) {
      this.mouseButtons[full.button - 1] = full.pressed ? 1 : 0;
    }
    this.pushEvent(full);
  }

  private pushEvent(ev: PeblInputEvent): void {
    if (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      waiter(ev);
    } else {
      this.queue.push(ev);
      if (this.queue.length > 512) this.queue.shift();
    }
  }

  private wakeAll(ev: PeblInputEvent | null): void {
    while (this.waiters.length > 0) {
      const w = this.waiters.shift()!;
      w(ev);
    }
  }

  private pullScripted(predicate: (ev: PeblInputEvent) => boolean): PeblInputEvent | null {
    for (let i = 0; i < this.scriptedQueue.length; i++) {
      const ev = this.scriptedQueue[i];
      if (predicate(ev)) {
        this.scriptedQueue.splice(i, 1);
        return ev;
      }
    }
    return null;
  }

  private nextEvent(timeoutMs?: number): Promise<PeblInputEvent | null> {
    if (this.abortSignal?.aborted) return Promise.resolve(null);
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift()!);
    }
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const wrapped = (ev: PeblInputEvent | null) => {
        if (timer) clearTimeout(timer);
        resolve(ev);
      };
      this.waiters.push(wrapped);
      if (timeoutMs !== undefined && timeoutMs >= 0) {
        timer = setTimeout(() => {
          const idx = this.waiters.indexOf(wrapped);
          if (idx >= 0) this.waiters.splice(idx, 1);
          resolve(null);
        }, timeoutMs);
      }
    });
  }

  private checkAborted(): void {
    if (this.abortSignal?.aborted) {
      throw new DOMException('Experiment aborted', 'AbortError');
    }
  }

  clearQueue(): void {
    this.queue = [];
  }

  /** Discard events queued strictly before cutoffMs (prevents stale pre-stimulus key presses). */
  private discardBefore(cutoffMs: number): void {
    this.queue = this.queue.filter((ev) => ev.timestamp >= cutoffMs);
  }

  private combineWaitMs(a: number | undefined, b: number | undefined): number | undefined {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return Math.min(a, b);
  }

  private computeTimerDelayMs(elapsed: number, reg: RegisteredEvent): number | undefined {
    const diff = reg.value - elapsed;
    if (diff > 0) return Math.max(0, diff);
    const cmp = reg.comparator.toUpperCase();
    if (diff === 0 && (cmp === '<GT>' || cmp === '<NEQ>')) return 1;
    return undefined;
  }

  /**
   * Pump any registered `<TIMER>` callbacks that are due against the experiment-relative clock.
   * Returns `undefined` when no unfired `<TIMER>` events are pending so idle waits schedule
   * zero background `setTimeout` polls.
   */
  private async pumpRegisteredTimers(): Promise<number | undefined> {
    if (this.registeredEvents.length === 0) return undefined;
    const elapsed = this.elapsedNow();
    let nextWaitMs: number | undefined;
    let anyTimerFired = false;
    for (const reg of [...this.registeredEvents]) {
      if (reg.device !== '<TIMER>' || reg.fired) continue;
      if (evalComparator(elapsed, reg.comparator, reg.value)) {
        if (reg.handler && this.timerCallbackDispatcher) {
          reg.fired = true;
          anyTimerFired = true;
          await this.timerCallbackDispatcher(reg.handler, reg.extraArgs, '<timeout>');
        }
      } else {
        nextWaitMs = this.combineWaitMs(nextWaitMs, this.computeTimerDelayMs(elapsed, reg));
      }
    }
    if (anyTimerFired) {
      const nowElapsed = this.elapsedNow();
      nextWaitMs = undefined;
      for (const reg of this.registeredEvents) {
        if (reg.device !== '<TIMER>' || reg.fired) continue;
        if (evalComparator(nowElapsed, reg.comparator, reg.value)) {
          nextWaitMs = 0;
          break;
        }
        nextWaitMs = this.combineWaitMs(nextWaitMs, this.computeTimerDelayMs(nowElapsed, reg));
      }
    }
    return nextWaitMs;
  }

  async wait(ms: number): Promise<void> {
    this.checkAborted();
    if (this.autoReplyForTests) {
      if (this.virtualClockMs === null) this.virtualClockMs = this.now();
      this.virtualClockMs += Math.max(0, ms);
      await this.pumpRegisteredTimers();
      return;
    }
    if (ms <= 0) return;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        this.abortSignal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(t);
        reject(new DOMException('Experiment aborted', 'AbortError'));
      };
      this.abortSignal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  isKeyDown(key: string): boolean {
    const target = key.toLowerCase();
    for (const k of this.pressedKeys) {
      if (keysMatch(k, target)) return true;
    }
    return false;
  }

  isAnyKeyDown(): boolean {
    return this.pressedKeys.size > 0;
  }

  getMousePosition(): [number, number] {
    return [this.mouseX, this.mouseY];
  }

  setMousePosition(x: number, y: number): void {
    this.mouseX = x;
    this.mouseY = y;
  }

  getMouseState(): [number, number, number, number, number] {
    return [this.mouseX, this.mouseY, this.mouseButtons[0], this.mouseButtons[1], this.mouseButtons[2]];
  }

  setCursorVisible(v: boolean): void {
    this.cursorVisible = v;
  }

  isCursorVisible(): boolean {
    return this.cursorVisible;
  }

  async waitForAllKeysUp(): Promise<void> {
    this.checkAborted();
    if (this.autoReplyForTests) {
      this.pressedKeys.clear();
      return;
    }
    while (this.pressedKeys.size > 0) {
      const nextTimerMs = await this.pumpRegisteredTimers();
      const ev = await this.nextEvent(nextTimerMs);
      this.checkAborted();
      if (!ev) continue;
    }
  }

  async waitForAnyKeyPress(timeoutMs?: number): Promise<string> {
    this.checkAborted();
    if (this.autoReplyForTests) {
      const s = this.pullScripted((e) => e.kind === 'key_press');
      if (s?.key) return s.key;
      return ' ';
    }
    const startTs = this.now();
    this.discardBefore(startTs);
    const deadline = timeoutMs !== undefined ? startTs + timeoutMs : Infinity;
    while (true) {
      const nextTimerMs = await this.pumpRegisteredTimers();
      const remaining = Number.isFinite(deadline) ? deadline - this.now() : undefined;
      if (remaining !== undefined && remaining <= 0) return '<timeout>';
      const waitSlice = this.combineWaitMs(remaining, nextTimerMs);
      const ev = await this.nextEvent(waitSlice);
      this.checkAborted();
      if (!ev) continue;
      if (ev.timestamp < startTs) continue;
      if (ev.kind === 'key_press' && ev.key) return ev.key;
    }
  }

  async waitForKeyPress(targetKey: string, timeoutMs?: number): Promise<string> {
    this.checkAborted();
    if (this.autoReplyForTests) {
      const s = this.pullScripted((e) => e.kind === 'key_press' && keysMatch(e.key ?? '', targetKey));
      if (s?.key) return s.key;
      return targetKey;
    }
    const startTs = this.now();
    this.discardBefore(startTs);
    const deadline = timeoutMs !== undefined ? startTs + timeoutMs : Infinity;
    while (true) {
      const nextTimerMs = await this.pumpRegisteredTimers();
      const remaining = Number.isFinite(deadline) ? deadline - this.now() : undefined;
      if (remaining !== undefined && remaining <= 0) return '<timeout>';
      const waitSlice = this.combineWaitMs(remaining, nextTimerMs);
      const ev = await this.nextEvent(waitSlice);
      this.checkAborted();
      if (!ev) continue;
      if (ev.timestamp < startTs) continue;
      if (ev.kind === 'key_press' && ev.key && keysMatch(ev.key, targetKey)) {
        return ev.key;
      }
    }
  }

  async waitForKeyRelease(targetKey: string): Promise<string> {
    this.checkAborted();
    if (this.autoReplyForTests) return targetKey;
    while (true) {
      const nextTimerMs = await this.pumpRegisteredTimers();
      const ev = await this.nextEvent(nextTimerMs);
      this.checkAborted();
      if (!ev) continue;
      if (ev.kind === 'key_release' && ev.key && keysMatch(ev.key, targetKey)) {
        return ev.key;
      }
    }
  }

  async waitForListKeyPress(keys: string[], timeoutMs?: number): Promise<string> {
    this.checkAborted();
    if (this.autoReplyForTests) {
      const s = this.pullScripted(
        (e) => e.kind === 'key_press' && keys.some((k) => keysMatch(e.key ?? '', k)),
      );
      if (s?.key) {
        const matched = keys.find((k) => keysMatch(s.key!, k));
        return matched ?? s.key;
      }
      if (keys.length === 0) return ' ';
      const chosen = keys[this.autoKeyCycle % keys.length];
      this.autoKeyCycle++;
      return chosen;
    }
    const startTs = this.now();
    this.discardBefore(startTs);
    const deadline = timeoutMs !== undefined ? startTs + timeoutMs : Infinity;
    while (true) {
      const nextTimerMs = await this.pumpRegisteredTimers();
      const remaining = Number.isFinite(deadline) ? deadline - this.now() : undefined;
      if (remaining !== undefined && remaining <= 0) return '<timeout>';
      const waitSlice = this.combineWaitMs(remaining, nextTimerMs);
      const ev = await this.nextEvent(waitSlice);
      this.checkAborted();
      if (!ev) continue;
      if (ev.timestamp < startTs) continue;
      if (ev.kind === 'key_press' && ev.key) {
        for (const k of keys) {
          if (keysMatch(ev.key, k)) return k;
        }
      }
    }
  }

  async waitForMouseButton(timeoutMs?: number): Promise<[number, number, number, string]> {
    this.checkAborted();
    if (this.autoReplyForTests) {
      const s = this.pullScripted((e) => e.kind === 'mouse_button' && e.pressed !== false);
      if (s) return [s.x ?? 640, s.y ?? 400, s.button ?? 1, '<pressed>'];
      return [640, 400, 1, '<pressed>'];
    }
    const startTs = this.now();
    this.discardBefore(startTs);
    const deadline = timeoutMs !== undefined ? startTs + timeoutMs : Infinity;
    while (true) {
      const nextTimerMs = await this.pumpRegisteredTimers();
      const remaining = Number.isFinite(deadline) ? deadline - this.now() : undefined;
      if (remaining !== undefined && remaining <= 0) return [this.mouseX, this.mouseY, 0, '<timeout>'];
      const waitSlice = this.combineWaitMs(remaining, nextTimerMs);
      const ev = await this.nextEvent(waitSlice);
      this.checkAborted();
      if (!ev) continue;
      if (ev.timestamp < startTs) continue;
      if (ev.kind === 'mouse_button' && ev.pressed) {
        return [ev.x ?? this.mouseX, ev.y ?? this.mouseY, ev.button ?? 1, '<pressed>'];
      }
    }
  }

  registerEvent(ev: RegisteredEvent): void {
    this.registeredEvents.push({ ...ev, fired: false });
  }

  clearEventLoop(): void {
    this.registeredEvents = [];
    this.eventLoopRunning = false;
  }

  stopEventLoop(): void {
    this.eventLoopRunning = false;
  }

  private matchesMouseReg(reg: RegisteredEvent, ev: PeblInputEvent): boolean {
    if (ev.kind !== 'mouse_button') return false;
    if (reg.device === '<MOUSE_BUTTON_PRESS>' && !ev.pressed) return false;
    if (reg.device === '<MOUSE_BUTTON_RELEASE>' && ev.pressed) return false;
    if (
      reg.device !== '<MOUSE_BUTTON>' &&
      reg.device !== '<MOUSE_BUTTON_PRESS>' &&
      reg.device !== '<MOUSE_BUTTON_RELEASE>'
    ) {
      return false;
    }
    if (reg.target === '<ANYBUTTON>' || reg.target === 0) return true;
    const btnMatch = String(reg.target) === String(ev.button ?? 1);
    if (reg.device === '<MOUSE_BUTTON>') {
      return btnMatch || (reg.value === 1 && Boolean(ev.pressed)) || (reg.value === 0 && !ev.pressed);
    }
    return btnMatch;
  }

  async startEventLoop(
    dispatchCallback: EventLoopCallback,
    onTimerCheck?: (reg: RegisteredEvent) => boolean,
  ): Promise<string | [number, number, number, string]> {
    this.checkAborted();
    this.eventLoopRunning = true;

    if (this.autoReplyForTests) {
      const s = this.pullScripted(() => true);
      if (s?.kind === 'key_press' && s.key) return s.key;
      if (s?.kind === 'mouse_button') {
        return [s.x ?? 640, s.y ?? 400, s.button ?? 1, s.pressed === false ? '<released>' : '<pressed>'];
      }
      const keyRegs = this.registeredEvents.filter((r) => r.device === '<KEY_PRESS>');
      if (keyRegs.length > 0) {
        const chosen = keyRegs[this.autoKeyCycle % keyRegs.length];
        this.autoKeyCycle++;
        return chosen.target === '<ANYKEY>' ? ' ' : String(chosen.target);
      }
      const mouseReg = this.registeredEvents.find(
        (r) =>
          r.device === '<MOUSE_BUTTON_PRESS>' ||
          r.device === '<MOUSE_BUTTON_RELEASE>' ||
          r.device === '<MOUSE_BUTTON>',
      );
      if (mouseReg) {
        const st = mouseReg.device === '<MOUSE_BUTTON_RELEASE>' ? '<released>' : '<pressed>';
        return [this.mouseX, this.mouseY, 1, st];
      }
      const firstTimer = this.registeredEvents.find((r) => r.device === '<TIMER>');
      if (firstTimer) {
        const targetAbs = this.startTimeMs + firstTimer.value;
        if (this.virtualClockMs === null) this.virtualClockMs = this.now();
        this.virtualClockMs = Math.max(this.virtualClockMs, targetAbs);
        if (firstTimer.handler) {
          await dispatchCallback(firstTimer.handler, firstTimer.extraArgs, '<timeout>');
        }
        return '<timeout>';
      }
      return '<timeout>';
    }

    while (this.eventLoopRunning) {
      this.checkAborted();
      const elapsed = this.elapsedNow();
      let nextTimerMs: number | undefined;
      let anyTimerFired = false;

      for (const reg of [...this.registeredEvents]) {
        if (reg.device === '<TIMER>' && !reg.fired) {
          const hit = onTimerCheck
            ? onTimerCheck(reg)
            : evalComparator(elapsed, reg.comparator, reg.value);
          if (hit) {
            reg.fired = true;
            anyTimerFired = true;
            if (reg.handler) {
              await dispatchCallback(reg.handler, reg.extraArgs, '<timeout>');
              if (!this.eventLoopRunning) return '<timeout>';
            } else {
              this.eventLoopRunning = false;
              return '<timeout>';
            }
          } else {
            const delay = onTimerCheck
              ? (reg.value > elapsed ? Math.max(0, reg.value - elapsed) : 50)
              : this.computeTimerDelayMs(elapsed, reg);
            nextTimerMs = this.combineWaitMs(nextTimerMs, delay);
          }
        }
      }

      if (anyTimerFired) {
        const nowElapsed = this.elapsedNow();
        nextTimerMs = undefined;
        for (const reg of this.registeredEvents) {
          if (reg.device === '<TIMER>' && !reg.fired) {
            const hit = onTimerCheck
              ? onTimerCheck(reg)
              : evalComparator(nowElapsed, reg.comparator, reg.value);
            if (hit) {
              nextTimerMs = 0;
              break;
            }
            const delay = onTimerCheck
              ? (reg.value > nowElapsed ? Math.max(0, reg.value - nowElapsed) : 50)
              : this.computeTimerDelayMs(nowElapsed, reg);
            nextTimerMs = this.combineWaitMs(nextTimerMs, delay);
          }
        }
      }

      const ev = await this.nextEvent(nextTimerMs);
      this.checkAborted();
      if (!ev) continue;

      for (const reg of [...this.registeredEvents]) {
        if (reg.device === '<KEY_PRESS>' && ev.kind === 'key_press' && ev.key) {
          if (keysMatch(ev.key, String(reg.target))) {
            if (reg.handler) {
              await dispatchCallback(reg.handler, reg.extraArgs, ev.key);
            } else {
              this.eventLoopRunning = false;
              return ev.key;
            }
          }
        } else if (reg.device === '<KEY_RELEASE>' && ev.kind === 'key_release' && ev.key) {
          if (keysMatch(ev.key, String(reg.target))) {
            if (reg.handler) {
              await dispatchCallback(reg.handler, reg.extraArgs, ev.key);
            } else {
              this.eventLoopRunning = false;
              return ev.key;
            }
          }
        } else if (this.matchesMouseReg(reg, ev)) {
          const stateStr = ev.pressed ? '<pressed>' : '<released>';
          const payload: [number, number, number, string] = [
            ev.x ?? this.mouseX,
            ev.y ?? this.mouseY,
            ev.button ?? 1,
            stateStr,
          ];
          if (reg.handler) {
            await dispatchCallback(reg.handler, reg.extraArgs, payload);
          } else {
            this.eventLoopRunning = false;
            return payload;
          }
        } else if (reg.device === '<MOUSE_MOVEMENT>' && ev.kind === 'mouse_move') {
          if (reg.handler) {
            await dispatchCallback(reg.handler, reg.extraArgs, [ev.x ?? this.mouseX, ev.y ?? this.mouseY]);
          }
        }
      }
    }
    return '<timeout>';
  }

  async readTextInput(
    initialText: string,
    exitKey: string,
    onUpdate: (text: string, cursor: number) => Promise<void>,
  ): Promise<string> {
    this.checkAborted();
    if (this.autoReplyForTests) {
      const s = this.pullScripted((e) => e.kind === 'key_press' && !!e.key);
      return s?.key === '<return>' ? '101' : initialText || '101';
    }
    let text = initialText;
    let cursor = text.length;
    await onUpdate(text, cursor);

    while (true) {
      const ev = await this.nextEvent(520);
      this.checkAborted();
      if (!ev) {
        await onUpdate(text, cursor);
        continue;
      }
      if (ev.kind === 'key_press' && ev.key) {
        const k = ev.key;
        if (keysMatch(k, exitKey) || k === '<return>') {
          return text;
        }
        if (k === '<backspace>') {
          if (cursor > 0) {
            text = text.slice(0, cursor - 1) + text.slice(cursor);
            cursor--;
          }
        } else if (k === '<delete>') {
          if (cursor < text.length) {
            text = text.slice(0, cursor) + text.slice(cursor + 1);
          }
        } else if (k === '<left>') {
          cursor = Math.max(0, cursor - 1);
        } else if (k === '<right>') {
          cursor = Math.min(text.length, cursor + 1);
        } else if (k === '<home>') {
          cursor = 0;
        } else if (k === '<end>') {
          cursor = text.length;
        } else if (k.length === 1) {
          text = text.slice(0, cursor) + k + text.slice(cursor);
          cursor++;
        }
        await onUpdate(text, cursor);
      }
    }
  }

  dispose(): void {
    this.detachDom();
    if (this.abortSignal && this.onAbortWake) {
      this.abortSignal.removeEventListener('abort', this.onAbortWake);
      this.onAbortWake = undefined;
    }
    this.eventLoopRunning = false;
    this.wakeAll(null);
    this.timerCallbackDispatcher = undefined;
    this.onEmergencyAbort = undefined;
    this.registeredEvents = [];
    this.queue = [];
    this.scriptedQueue = [];
    this.pressedKeys.clear();
  }
}
