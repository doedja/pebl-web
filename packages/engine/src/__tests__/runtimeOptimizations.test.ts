import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Canvas2DRenderer,
  EventController,
  HeadlessRenderer,
  MemoryFS,
  PAudioIn,
  PAudioOut,
  PColor,
  PMovie,
  PWindow,
  TsPeblRuntime,
  WebAudioBackend,
  computeAudioStats,
  detectVocalOnset,
  encodePcm16Wav,
} from '../index.js';

function makeSine(sampleRate: number, freq: number, amp: number, len: number, phaseOffset = 0): Float32Array {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * (i + phaseOffset)) / sampleRate);
  }
  return out;
}

describe('PAudioIn Zero-Copy Ring Buffer & Incremental Vocal Onset', () => {
  it('matches reference computeAudioStats, detectVocalOnset, and encodePcm16Wav across empty, partial, exact, and wrapped states', () => {
    const sr = 44100;
    const buf = new PAudioIn(1000, sr); // 44,100 samples

    // Empty state
    assert.deepEqual(buf.computeStats(50), [0, 0, 0]);
    assert.deepEqual(buf.detectVocalOnset(0.1, 40), [0, 0, 0]);
    assert.equal(buf.encodeWav().byteLength, 44);

    // Partial non-wrapped fill with silence + tone
    buf.pushSamples(new Float32Array(4410)); // 100ms silence
    buf.pushSamples(makeSine(sr, 440, 0.4, 8820)); // 200ms tone
    buf.pushSamples(new Float32Array(2205)); // 50ms trailing silence

    const checkParity = (label: string) => {
      const ordered = buf.getOrderedSamples();
      for (const winMs of [0, 1, 10, 50, 200, 1000, 5000]) {
        const ref = computeAudioStats(ordered, sr, winMs);
        const act = buf.computeStats(winMs);
        assert.ok(Math.abs(ref[0] - act[0]) < 1e-9, `${label} energy mismatch win=${winMs}`);
        assert.ok(Math.abs(ref[1] - act[1]) < 1e-9, `${label} rms mismatch win=${winMs}`);
        assert.equal(act[2], ref[2], `${label} signChanges mismatch win=${winMs}`);
      }
      for (const [thresh, sustain] of [
        [0.05, 10],
        [0.15, 40],
        [0.25, 80],
        [0.9, 30],
      ]) {
        const ref = detectVocalOnset(ordered, sr, thresh, sustain);
        const act = buf.detectVocalOnset(thresh, sustain);
        assert.deepEqual(act, ref, `${label} onset mismatch thresh=${thresh} sustain=${sustain}`);
      }
      const refWav = encodePcm16Wav(ordered, sr);
      const actWav = buf.encodeWav();
      assert.deepEqual(actWav, refWav, `${label} WAV byte mismatch`);
    };

    checkParity('partial');

    // Fill to exact capacity (writeIndex === 0, totalWritten === cap)
    const remainingToFull = 44100 - buf.filledSamples;
    buf.pushSamples(makeSine(sr, 660, 0.2, remainingToFull));
    assert.equal(buf.filledSamples, 44100);
    checkParity('exact-full');

    // Wrap by an odd non-frame-multiple offset so frames & stats windows straddle the wrap seam
    const seamChunk = new Float32Array(1379);
    for (let i = 0; i < seamChunk.length; i++) {
      // Force alternating signs across seam boundary
      seamChunk[i] = (i % 2 === 0 ? 1 : -1) * 0.35;
    }
    buf.pushSamples(seamChunk);
    checkParity('wrapped-odd-seam');

    // Push multiple chunks including one larger than capacity
    buf.pushSamples(new Float32Array(12000));
    buf.pushSamples(makeSine(sr, 330, 0.6, 5500));
    checkParity('wrapped-multi');

    const huge = new Float32Array(60000);
    huge.set(makeSine(sr, 500, 0.5, 10000), 25000);
    buf.pushSamples(huge);
    assert.equal(buf.filledSamples, 44100);
    checkParity('chunk-larger-than-cap');

    // Clear must reset incremental caches completely
    buf.clear();
    assert.equal(buf.filledSamples, 0);
    assert.deepEqual(buf.computeStats(50), [0, 0, 0]);
    assert.deepEqual(buf.detectVocalOnset(0.1, 40), [0, 0, 0]);
  });

  it('maintains exact onset/offset parity during repeated incremental polling (GetVocalResponseTime pattern)', () => {
    const sr = 44100;
    const buf = new PAudioIn(2000, sr);
    const silenceChunk = new Float32Array(441); // 10ms
    const loudChunk = makeSine(sr, 440, 0.5, 441); // 10ms, rms ~0.353

    // 1. 100ms silence polled incrementally -> never triggers
    for (let i = 0; i < 10; i++) {
      buf.pushSamples(silenceChunk);
      const act = buf.detectVocalOnset(0.2, 50);
      const ref = detectVocalOnset(buf.getOrderedSamples(), sr, 0.2, 50);
      assert.deepEqual(act, ref);
      assert.equal(act[2], 0);
    }

    // 2. 40ms of tone (4 frames < 5 required for 50ms sustain) -> still no trigger
    for (let i = 0; i < 4; i++) {
      buf.pushSamples(loudChunk);
      const act = buf.detectVocalOnset(0.2, 50);
      const ref = detectVocalOnset(buf.getOrderedSamples(), sr, 0.2, 50);
      assert.deepEqual(act, ref);
      assert.equal(act[2], 0);
    }

    // 3. 5th loud frame triggers at onset=100ms, offset=150ms
    buf.pushSamples(loudChunk);
    let act = buf.detectVocalOnset(0.2, 50);
    let ref = detectVocalOnset(buf.getOrderedSamples(), sr, 0.2, 50);
    assert.deepEqual(act, ref);
    assert.deepEqual(act, [100, 150, 1]);

    // 4. Subsequent loud frames extend offsetMs incrementally!
    buf.pushSamples(loudChunk);
    buf.pushSamples(loudChunk);
    act = buf.detectVocalOnset(0.2, 50);
    ref = detectVocalOnset(buf.getOrderedSamples(), sr, 0.2, 50);
    assert.deepEqual(act, ref);
    assert.deepEqual(act, [100, 170, 1]);

    // 5. Trailing silence stops offset extension at 170ms even if more silence/tone arrives later
    buf.pushSamples(silenceChunk);
    buf.pushSamples(loudChunk);
    act = buf.detectVocalOnset(0.2, 50);
    ref = detectVocalOnset(buf.getOrderedSamples(), sr, 0.2, 50);
    assert.deepEqual(act, ref);
    assert.deepEqual(act, [100, 170, 1]);
  });
});

describe('WebAudioBackend.dispose() & AbortSignal Non-Hanging Teardown', () => {
  it('immediately resolves pending PlayForeground() promises on dispose() and disconnects nodes', async () => {
    const prevWin = (globalThis as unknown as { window?: unknown }).window;
    let ctxClosed = false;
    let oscStopped = 0;
    let oscDisconnected = 0;
    let gainDisconnected = 0;
    let pannerDisconnected = 0;

    class MockAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      resume() { return Promise.resolve(); }
      close() {
        ctxClosed = true;
        this.state = 'closed';
        // Mirror Chromium: AudioContext.close() does NOT invoke osc.onended
        return Promise.resolve();
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
          disconnect() { oscDisconnected++; },
          start() {},
          stop() { oscStopped++; },
          onended: null as (() => void) | null,
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
          connect() {},
          disconnect() { gainDisconnected++; },
        };
      }
      createStereoPanner() {
        return {
          pan: { value: 0 },
          connect() {},
          disconnect() { pannerDisconnected++; },
        };
      }
    }

    (globalThis as unknown as { window: unknown }).window = { AudioContext: MockAudioContext };
    try {
      const backend = new WebAudioBackend();
      const snd = new PAudioOut({ type: 'sine', freq: 440, durationMs: 8000, amplitude: 0.1 });
      const vfs = new MemoryFS();

      const playPromise = backend.play(snd, true, vfs);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(typeof snd.stopHandle, 'function');

      backend.dispose();
      const settled = await Promise.race([
        playPromise.then(() => 'resolved'),
        new Promise<string>((r) => setTimeout(() => r('hung'), 250)),
      ]);
      assert.equal(settled, 'resolved');
      assert.equal(ctxClosed, true);
      assert.equal(snd.stopHandle, undefined);
      assert.ok(oscStopped >= 2); // scheduled stop + dispose stop
      assert.equal(oscDisconnected, 1);
      assert.equal(gainDisconnected, 1);
      assert.equal(pannerDisconnected, 1);
    } finally {
      if (prevWin === undefined) delete (globalThis as unknown as { window?: unknown }).window;
      else (globalThis as unknown as { window?: unknown }).window = prevWin;
    }
  });

  it('aborts pending PlayForeground() via AbortSignal including in-flight file fetch errors', async () => {
    const prevWin = (globalThis as unknown as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;
    let fetchAborted = false;

    class MockAudioContext {
      state = 'running';
      currentTime = 0;
      destination = {};
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
          onended: null as (() => void) | null,
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
          connect() {},
          disconnect() {},
        };
      }
      createStereoPanner() {
        return { pan: { value: 0 }, connect() {}, disconnect() {} };
      }
    }

    (globalThis as unknown as { window: unknown }).window = { AudioContext: MockAudioContext };
    globalThis.fetch = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          fetchAborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      })) as typeof fetch;

    try {
      const backend = new WebAudioBackend();
      const vfs = new MemoryFS();
      vfs.registerAssetUrl('tone.wav', 'https://example.test/tone.wav');
      const fileSnd = new PAudioOut({ type: 'file', path: 'tone.wav' });
      const ac = new AbortController();
      const warnings: string[] = [];

      const p = backend.play(fileSnd, true, vfs, (m) => warnings.push(m), ac.signal);
      await new Promise((r) => setTimeout(r, 10));
      ac.abort();
      const outcome = await Promise.race([
        p.then(() => 'resolved'),
        new Promise<string>((r) => setTimeout(() => r('hung'), 250)),
      ]);
      assert.equal(outcome, 'resolved');
      assert.equal(fetchAborted, true);
      assert.deepEqual(warnings, []); // Silent on user abort, no spurious audio warning
      backend.dispose();
    } finally {
      globalThis.fetch = prevFetch;
      if (prevWin === undefined) delete (globalThis as unknown as { window?: unknown }).window;
      else (globalThis as unknown as { window?: unknown }).window = prevWin;
    }
  });
});

describe('EventController Zero Idle Polling, <TIMER> Accuracy & Disposal', () => {
  it('schedules 0 idle setTimeouts across unbounded wait APIs and 1 exact setTimeout for bounded waits', async () => {
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let count = 0;

    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      count++;
      return origSetTimeout(...args);
    }) as typeof setTimeout;

    const measure = async (fn: (ec: EventController) => Promise<unknown>): Promise<number> => {
      count = 0;
      const ac = new AbortController();
      const ec = new EventController({ abortSignal: ac.signal, autoReplyForTests: false });
      ec.setStartTime(ec.now());
      const abortTimer = origSetTimeout(() => ac.abort(), 160);
      try {
        await fn(ec);
      } catch {
        // expected AbortError
      } finally {
        origClearTimeout(abortTimer);
        ec.dispose();
      }
      return count;
    };

    try {
      assert.equal(await measure((ec) => ec.waitForAnyKeyPress()), 0);
      assert.equal(await measure((ec) => ec.waitForKeyPress(' ')), 0);
      assert.equal(await measure((ec) => ec.waitForListKeyPress(['a', 'b'])), 0);
      assert.equal(await measure((ec) => ec.waitForMouseButton()), 0);
      assert.equal(await measure((ec) => ec.waitForKeyRelease(' ')), 0);
      assert.equal(
        await measure((ec) => {
          ec.injectEvent({ kind: 'key_press', key: ' ' });
          return ec.waitForAllKeysUp();
        }),
        0,
      );
      assert.equal(
        await measure((ec) => {
          ec.registerEvent({
            device: '<KEY_PRESS>',
            target: 'x',
            value: 1,
            comparator: '<EQUAL>',
            handler: '',
            extraArgs: [],
          });
          return ec.startEventLoop(async () => {});
        }),
        0,
      );
      // Bounded waits schedule ONLY 1 timer instead of polling every 50ms!
      assert.equal(await measure((ec) => ec.waitForAnyKeyPress(5000)), 1);
      assert.equal(
        await measure((ec) => {
          ec.registerEvent({
            device: '<TIMER>',
            target: 1,
            value: 5000,
            comparator: '<GEQ>',
            handler: '',
            extraArgs: [],
          });
          return ec.startEventLoop(async () => {});
        }),
        1,
      );
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  it('fires chained <TIMER> callbacks accurately and clears queues/callbacks on dispose()', async () => {
    const ec = new EventController({ autoReplyForTests: false });
    const start = ec.now();
    ec.setStartTime(start);

    const fired: string[] = [];
    ec.registerEvent({
      device: '<TIMER>',
      target: 1,
      value: 30,
      comparator: '<GEQ>',
      handler: 'first',
      extraArgs: [],
    });

    const res = await ec.startEventLoop(async (handler) => {
      fired.push(handler);
      if (handler === 'first') {
        // Dynamically register a chained second timer without a handler to exit the loop
        ec.registerEvent({
          device: '<TIMER>',
          target: 2,
          value: 65,
          comparator: '<GEQ>',
          handler: '',
          extraArgs: [],
        });
      }
    });

    const elapsed = ec.now() - start;
    assert.equal(res, '<timeout>');
    assert.deepEqual(fired, ['first']);
    assert.ok(elapsed >= 60 && elapsed < 180, `unexpected timer elapsed: ${elapsed}ms`);

    // Inject queued events and verify dispose clears internal state cleanly
    ec.injectEvent({ kind: 'key_press', key: 'a' });
    assert.equal(ec.isKeyDown('a'), true);
    ec.dispose();
    assert.equal(ec.isAnyKeyDown(), false);
    const internals = ec as unknown as {
      timerCallbackDispatcher?: unknown;
      registeredEvents: unknown[];
      queue: unknown[];
    };
    assert.equal(internals.timerCallbackDispatcher, undefined);
    assert.equal(internals.registeredEvents.length, 0);
    assert.equal(internals.queue.length, 0);
  });
});

describe('TsPeblRuntime Post-Run Disposal & Canvas2DRenderer Auto-Pausing Monitor', () => {
  it('releases internal runtime references after run() while preserving getWrittenFiles() and getTelemetry()', async () => {
    const rt = new TsPeblRuntime();
    const res = await rt.run({
      entryScript: 'dispose-check.pbl',
      entrySource: `
define Start(p)
{
  gWin <- MakeWindow("black")
  gCanv <- MakeCanvas(128, 128, MakeColor("blue"))
  AddObject(gCanv, gWin)
  Draw()
  f <- FileOpenWrite("data/check.csv")
  FilePrint(f, "trial,rt")
  FilePrint(f, "1,350")
  FileClose(f)
}
`,
      headless: true,
      autoReplyForTests: true,
    });

    assert.equal(res.exitCode, 0);
    assert.equal(rt.getWrittenFiles().length, 1);
    assert.equal(rt.getWrittenFiles()[0].path, 'data/check.csv');
    assert.equal(rt.getTelemetry().drawCalls, 1);

    const internals = rt as unknown as {
      activeRenderer: unknown;
      activeVfs: unknown;
      activeEvents: unknown;
      activeAudio: unknown;
      abortController: unknown;
    };
    assert.equal(internals.activeRenderer, null);
    assert.equal(internals.activeVfs, null);
    assert.equal(internals.activeEvents, null);
    assert.equal(internals.activeAudio, null);
    assert.equal(internals.abortController, null);

    // Calling stop() after completion remains safe and preserves snapshots
    rt.stop();
    assert.equal(rt.getWrittenFiles().length, 1);
    assert.equal(rt.getTelemetry().drawCalls, 1);

    // HeadlessRenderer.dispose() releases currentWindow
    const hr = new HeadlessRenderer();
    hr.attachWindow(new PWindow(new PColor(0, 0, 0), 640, 480));
    hr.dispose();
    assert.equal((hr as unknown as { currentWindow: unknown }).currentWindow, null);
  });

  it('auto-pauses Canvas2DRenderer monitor RAF when idle, restarts on draw/movie, throttles telemetry, and cleans up on dispose()', async () => {
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCaf = globalThis.cancelAnimationFrame;
    const prevDoc = (globalThis as unknown as { document?: unknown }).document;
    const prevWin = (globalThis as unknown as { window?: unknown }).window;
    const prevPerfNow = performance.now.bind(performance);

    let nextRafId = 1;
    const rafQueue = new Map<number, (ts: number) => void>();
    const pendingRafs = () => rafQueue.size;
    let fakeNow = 1000;
    performance.now = () => fakeNow;

    globalThis.requestAnimationFrame = ((cb: (ts: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafQueue.delete(id);
    }) as typeof cancelAnimationFrame;
    (globalThis as unknown as { document: unknown }).document = { hidden: false };
    (globalThis as unknown as { window: unknown }).window = { devicePixelRatio: 1 };

    const flushFrame = (dtMs = 16.67) => {
      fakeNow += dtMs;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(fakeNow);
    };

    const mockCtx = {
      setTransform() {},
      save() {},
      restore() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      measureText: () => ({ width: 10 }),
      beginPath() {},
      rect() {},
      clip() {},
      translate() {},
      rotate() {},
      scale() {},
      drawImage() {},
      fillStyle: '',
      strokeStyle: '',
      font: '',
      textAlign: 'left',
      textBaseline: 'top',
    };
    const mockCanvas = {
      width: 640,
      height: 480,
      style: { cursor: 'default' },
      getContext: () => mockCtx,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }),
    } as unknown as HTMLCanvasElement;

    const telemetryCalls: number[] = [];
    const renderer = new Canvas2DRenderer(mockCanvas, {
      onTelemetry: (t) => telemetryCalls.push(t.drawCalls),
    });

    try {
      const win = new PWindow(new PColor(0, 0, 0), 640, 480);
      renderer.attachWindow(win);

      // 1. Calibration runs for ~20 samples (21 RAF ticks including initial timestamp), then auto-pauses!
      assert.equal(pendingRafs(), 1);
      for (let i = 0; i < 25; i++) {
        if (pendingRafs() === 0) break;
        flushFrame(16.67);
      }
      assert.equal(pendingRafs(), 0, 'display monitor RAF must pause cleanly after calibration when idle');
      assert.equal(telemetryCalls.length, 1, 'calibration completion should emit 1 telemetry update');
      assert.equal(renderer.getTelemetry().fps, 60);

      // 2. Rapid draws restart monitor and throttle onTelemetry (not firing on every draw!)
      const beforeDraws = telemetryCalls.length;
      for (let i = 0; i < 10; i++) {
        const p = renderer.draw(win);
        flushFrame(16.67);
        await p;
      }
      assert.ok(
        telemetryCalls.length - beforeDraws <= 2,
        `expected throttled telemetry <=2 calls for 10 rapid draws, got ${telemetryCalls.length - beforeDraws}`,
      );

      // 3. After >300ms idle with no draws, monitor pauses again (0 RAFs!)
      for (let i = 0; i < 30; i++) {
        if (pendingRafs() === 0) break;
        flushFrame(16.67);
      }
      assert.equal(pendingRafs(), 0, 'monitor RAF must pause again after drawing stops');

      // 4. Playing movie wakes monitor via notifyMoviePlayback() and keeps running until paused
      const movie = new PMovie('clip.mp4', 320, 240, null);
      win.addChild(movie);
      await movie.play();
      renderer.notifyMoviePlayback();
      assert.equal(pendingRafs(), 1);
      flushFrame(16.67);
      assert.equal(pendingRafs(), 1, 'monitor stays active while movie is playing');
      movie.pause();

      // 5. Circular buffer wraps cleanly past 90 samples and detects dropped frames
      for (let i = 0; i < 100; i++) {
        renderer.notifyMoviePlayback();
        flushFrame(i === 50 ? 45 : 16.67);
      }
      assert.ok(renderer.getTelemetry().droppedFrames >= 1);
      assert.ok(renderer.getTelemetry().fps >= 55 && renderer.getTelemetry().fps <= 65);

      // 6. dispose() cancels active RAFs, clears currentWindow/onTelemetry, and flushes final telemetry once
      const callsBeforeDispose = telemetryCalls.length;
      renderer.dispose();
      assert.equal(pendingRafs(), 0);
      assert.equal(telemetryCalls.length, callsBeforeDispose + 1);
      assert.equal((renderer as unknown as { currentWindow: unknown }).currentWindow, null);
      assert.equal((renderer as unknown as { onTelemetry: unknown }).onTelemetry, undefined);
      // Idempotent second dispose
      renderer.dispose();
      assert.equal(telemetryCalls.length, callsBeforeDispose + 1);
    } finally {
      performance.now = prevPerfNow;
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCaf;
      if (prevDoc === undefined) delete (globalThis as unknown as { document?: unknown }).document;
      else (globalThis as unknown as { document?: unknown }).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as unknown as { window?: unknown }).window;
      else (globalThis as unknown as { window?: unknown }).window = prevWin;
    }
  });
});
