import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PCanvas,
  PColor,
  PFont,
  PLabel,
  PShape,
  PTextBox,
  PWindow,
} from '../objects/peblObjects.js';
import {
  Canvas2DRenderer,
  layoutFormattedLines,
  wrapTextLines,
} from '../renderer/canvas2dRenderer.js';
import { pInt, pList, pNum, pObj, pStr, toInt } from '../runtime/value.js';

interface MockCtxCallLog {
  fillRects: Array<[number, number, number, number, string]>;
  clearRects: Array<[number, number, number, number]>;
  putImageDatas: Array<{ dx: number; dy: number; dirtyX?: number; dirtyY?: number; dirtyW?: number; dirtyH?: number; w: number; h: number }>;
  measureTextCalls: string[];
  fillTextCalls: Array<{ text: string; x: number; y: number; font: string; fillStyle: string; textAlign: string }>;
  saveCount: number;
  restoreCount: number;
  strokeCalls: number;
}

function createMockCtx(): { ctx: CanvasRenderingContext2D; log: MockCtxCallLog } {
  const log: MockCtxCallLog = {
    fillRects: [],
    clearRects: [],
    putImageDatas: [],
    measureTextCalls: [],
    fillTextCalls: [],
    saveCount: 0,
    restoreCount: 0,
    strokeCalls: 0,
  };

  let currentFont = '16px sans-serif';
  let currentFill = '#000000';
  let currentStroke = '#000000';
  let currentAlign = 'left';
  let currentBaseline = 'alphabetic';
  let currentAlpha = 1;

  const parseFontPx = (fontStr: string): number => {
    const m = fontStr.match(/(\d+(?:\.\d+)?)px/);
    return m ? Number(m[1]) : 16;
  };

  const mock: Record<string, unknown> = {
    get font() { return currentFont; },
    set font(v: string) { currentFont = v; },
    get fillStyle() { return currentFill; },
    set fillStyle(v: string) { currentFill = v; },
    get strokeStyle() { return currentStroke; },
    set strokeStyle(v: string) { currentStroke = v; },
    get textAlign() { return currentAlign; },
    set textAlign(v: string) { currentAlign = v; },
    get textBaseline() { return currentBaseline; },
    set textBaseline(v: string) { currentBaseline = v; },
    get globalAlpha() { return currentAlpha; },
    set globalAlpha(v: number) { currentAlpha = v; },
    lineWidth: 1,
    lineCap: 'butt',
    save() { log.saveCount++; },
    restore() { log.restoreCount++; },
    setTransform() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    ellipse() {},
    fill() {},
    stroke() { log.strokeCalls++; },
    strokeRect() {},
    drawImage() {},
    fillRect(x: number, y: number, w: number, h: number) {
      log.fillRects.push([x, y, w, h, currentFill]);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      log.clearRects.push([x, y, w, h]);
    },
    fillText(text: string, x: number, y: number) {
      log.fillTextCalls.push({ text, x, y, font: currentFont, fillStyle: currentFill, textAlign: currentAlign });
    },
    measureText(text: string) {
      log.measureTextCalls.push(text);
      const px = parseFontPx(currentFont);
      const boldScale = currentFont.includes('bold') ? 1.08 : 1;
      return { width: text.length * px * 0.6 * boldScale };
    },
    createImageData(w: number, h: number) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(img: { width: number; height: number }, dx: number, dy: number, dirtyX?: number, dirtyY?: number, dirtyW?: number, dirtyH?: number) {
      log.putImageDatas.push({ dx, dy, dirtyX, dirtyY, dirtyW, dirtyH, w: img.width, h: img.height });
    },
  };

  return { ctx: mock as unknown as CanvasRenderingContext2D, log };
}

function createMockCanvas(rect = { left: 100, top: 50, width: 640, height: 400 }) {
  const { ctx, log } = createMockCtx();
  let rectCalls = 0;
  let currentRect = { ...rect };
  const canvas = {
    width: 1280,
    height: 800,
    style: { cursor: 'default' },
    parentElement: null,
    getContext() { return ctx; },
    getBoundingClientRect() {
      rectCalls++;
      return {
        ...currentRect,
        right: currentRect.left + currentRect.width,
        bottom: currentRect.top + currentRect.height,
        x: currentRect.left,
        y: currentRect.top,
        toJSON() { return this; },
      };
    },
  };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ctx,
    log,
    getRectCalls: () => rectCalls,
    setRect: (next: { left: number; top: number; width: number; height: number }) => { currentRect = { ...next }; },
  };
}

describe('PColor & PWidget cached fields', () => {
  it('caches PColor r/g/b/a and toCss() and updates on setProperty() and props.set()', () => {
    const c = new PColor(10, 20, 30, 255);
    assert.equal(c.r, 10);
    assert.equal(c.g, 20);
    assert.equal(c.b, 30);
    assert.equal(c.a, 255);
    assert.equal(c.toCss(), 'rgb(10, 20, 30)');

    const v0 = c._version;
    c.setProperty('red', pInt(200));
    assert.equal(c.r, 200);
    assert.equal(c.toCss(), 'rgb(200, 20, 30)');
    assert.ok(c._version > v0);

    c.setProperty('ALPHA', pInt(128));
    assert.equal(c.a, 128);
    assert.equal(c.toCss(), `rgba(200, 20, 30, ${(128 / 255).toFixed(3)})`);

    // Direct props.set() must also update cached fields & clamp out-of-range values
    c.props.set('BLUE', pInt(999));
    c.props.set('GREEN', pInt(-50));
    c.props.set('ALPHA', pInt(0));
    assert.equal(c.b, 255);
    assert.equal(c.g, 0);
    assert.equal(c.a, 0);
    assert.equal(c.toCss(), 'rgba(200, 0, 255, 0.000)');
  });

  it('keeps PFont, PWidget, PShape, PLabel, PTextBox cached getters in sync across setProperty and props.set', () => {
    const fg = new PColor(255, 255, 255);
    const bg = new PColor(10, 20, 30);
    const font = new PFont('DejaVuSans.ttf', 1, fg, bg, 20, 0);
    assert.equal(font.bold, true);
    assert.equal(font.italic, false);
    assert.equal(font.antiAliased, false);
    assert.equal(font.size, 20);

    font.props.set('SIZE', pNum(28));
    font.setProperty('italic', pInt(1));
    assert.equal(font.size, 28);
    assert.equal(font.italic, true);

    const shape = new PShape('<CIRCLE>', 50, 60, fg, true);
    shape.props.set('R', pNum(25));
    shape.setProperty('x', pNum(120));
    shape.setProperty('visible', pInt(0));
    assert.equal(shape.radius, 25);
    assert.equal(shape.x, 120);
    assert.equal(shape.visible, false);
    assert.equal(shape.filled, true);

    const tb = new PTextBox('hello', font, 300, 150);
    tb.props.set('FORMATTED', pInt(1));
    tb.setProperty('justify', pStr('center'));
    assert.equal(tb.formatted, true);
    assert.equal(tb.justify, 'CENTER');
  });
});

describe('PCanvas lazy buffer, GPU clear/pixel sync, reset, resize & readback', () => {
  it('allocates pixel buffer lazily and serves uniform getPixel without allocating', () => {
    const bg = new PColor(128, 64, 32, 255);
    const canv = new PCanvas(1920, 1080, bg);
    assert.equal(canv.hasPixelBuffer, false);

    const px = canv.getPixel(500, 500);
    assert.deepEqual([px.r, px.g, px.b, px.a], [128, 64, 32, 255]);
    assert.equal(canv.hasPixelBuffer, false, 'Uniform getPixel should not allocate 8.3MB buffer');

    // Out-of-bounds returns transparent black
    const oob = canv.getPixel(-1, 50);
    assert.deepEqual([oob.r, oob.g, oob.b, oob.a], [0, 0, 0, 0]);
    assert.equal(canv.hasPixelBuffer, false);
  });

  it('uses GPU fillRect/clearRect for clears & sparse setPixel without putImageData, and promotes >512 writes to dirty-rect upload', () => {
    const bg = new PColor(40, 50, 60, 255);
    const red = new PColor(255, 0, 0, 255);
    const transp = new PColor(0, 0, 0, 0);
    const semi = new PColor(10, 20, 30, 128);
    const canv = new PCanvas(200, 200, bg);

    // 1. Initial sync uses single fillRect, zero putImageData, zero pixel buffer allocation
    const { ctx, log } = createMockCtx();
    canv.syncToContext2D(ctx, 200, 200, true, () => null);
    assert.equal(canv.hasPixelBuffer, false);
    assert.equal(log.putImageDatas.length, 0);
    assert.equal(log.fillRects.length, 1);
    assert.deepEqual(log.fillRects[0], [0, 0, 200, 200, 'rgb(40, 50, 60)']);

    // 2. Sparse setPixel (10 pixels) uses 1x1 fillRect (and clearRect for transparent/semi) with zero putImageData
    log.fillRects.length = 0;
    log.clearRects.length = 0;
    for (let i = 0; i < 8; i++) canv.setPixel(10 + i, 20, red);
    canv.setPixel(30, 30, transp);
    canv.setPixel(31, 31, semi);
    assert.equal(canv.hasPixelBuffer, false);
    canv.syncToContext2D(ctx, 200, 200, false, () => null);
    assert.equal(canv.hasPixelBuffer, false);
    assert.equal(log.putImageDatas.length, 0);
    assert.equal(log.fillRects.length, 9); // 8 opaque + 1 semi-transparent
    assert.equal(log.clearRects.length, 2); // 1 transparent + 1 semi-transparent clear-before-fill

    // 3. Reset to semi-transparent bgcolor uses clearRect + fillRect
    log.fillRects.length = 0;
    log.clearRects.length = 0;
    canv.setProperty('BGCOLOR', pObj(semi));
    canv.syncToContext2D(ctx, 200, 200, false, () => null);
    assert.equal(log.clearRects.length, 1);
    assert.equal(log.fillRects.length, 1);
    assert.equal(log.putImageDatas.length, 0);

    // 4. Dense write (>512 pixels in a 30x30 sub-region) promotes to pixel buffer & uploads only dirty rect!
    canv.setProperty('BGCOLOR', pObj(bg));
    canv.syncToContext2D(ctx, 200, 200, false, () => null);
    log.putImageDatas.length = 0;
    log.fillRects.length = 0;
    for (let y = 50; y < 80; y++) {
      for (let x = 60; x < 90; x++) {
        canv.setPixel(x, y, red);
      }
    }
    assert.equal(canv.hasPixelBuffer, true);
    canv.syncToContext2D(ctx, 200, 200, false, () => null);
    assert.equal(log.putImageDatas.length, 1);
    const up = log.putImageDatas[0];
    // Dirty rect covers x=[60..89], y=[50..79] -> 30x30!
    if (up.dirtyW !== undefined) {
      assert.deepEqual([up.dirtyX, up.dirtyY, up.dirtyW, up.dirtyH], [60, 50, 30, 30]);
    } else {
      assert.deepEqual([up.dx, up.dy, up.w, up.h], [60, 50, 30, 30]);
    }
  });

  it('maintains setPixel/getPixel accuracy across reset, resize, and GPU readback sync', () => {
    const blue = new PColor(0, 0, 255, 255);
    const green = new PColor(0, 255, 0, 255);
    const yellow = new PColor(255, 255, 0, 255);
    const canv = new PCanvas(40, 40, blue);

    canv.setPixel(5, 7, yellow);
    let p = canv.getPixel(5, 7);
    assert.deepEqual([p.r, p.g, p.b, p.a], [255, 255, 0, 255]);
    p = canv.getPixel(0, 0);
    assert.deepEqual([p.r, p.g, p.b, p.a], [0, 0, 255, 255]);

    // Reset clears previously written pixels (using fast Uint32Array fill when pixel buffer already allocated)
    canv.setProperty('BGCOLOR', pObj(green));
    p = canv.getPixel(5, 7);
    assert.deepEqual([p.r, p.g, p.b, p.a], [0, 255, 0, 255]);
    canv.setPixel(10, 10, yellow);
    p = canv.getPixel(10, 10);
    assert.deepEqual([p.r, p.g, p.b, p.a], [255, 255, 0, 255]);
    p = canv.getPixel(5, 7);
    assert.deepEqual([p.r, p.g, p.b, p.a], [0, 255, 0, 255]);

    // Resize clears buffer and enforces new bounds
    canv.setProperty('WIDTH', pNum(20));
    canv.setProperty('HEIGHT', pNum(20));
    assert.equal(canv.hasPixelBuffer, false);
    assert.deepEqual([canv.getPixel(25, 25).a], [0]); // out of new 20x20 bounds
    assert.deepEqual([canv.getPixel(10, 10).g], [255]); // reset to green bg

    // Simulate GPU vector draw + readback hook + subsequent sparse setPixel
    const fakeGpu = new Uint8ClampedArray(20 * 20 * 4);
    for (let i = 0; i < fakeGpu.length; i += 4) {
      fakeGpu[i] = 12; fakeGpu[i + 1] = 34; fakeGpu[i + 2] = 56; fakeGpu[i + 3] = 255;
    }
    let readbacks = 0;
    canv.markGpuWritten(() => {
      readbacks++;
      return fakeGpu;
    });
    canv.setPixel(3, 4, yellow);
    const pVec = canv.getPixel(1, 1);
    const pPix = canv.getPixel(3, 4);
    assert.equal(readbacks, 1, 'GPU readback should happen once and cache into CPU buffer');
    assert.deepEqual([pVec.r, pVec.g, pVec.b, pVec.a], [12, 34, 56, 255]);
    assert.deepEqual([pPix.r, pPix.g, pPix.b, pPix.a], [255, 255, 0, 255]);
  });
});

describe('Text wrapping, formatted span coalescing, and adaptive binary search parity', () => {
  it('wraps plain text accurately without double measureText(remaining) calls', () => {
    const { ctx, log } = createMockCtx();
    ctx.font = '16px sans-serif';

    // Short paragraph that fits in one line should measureText(remaining) ONCE, not twice!
    const shortLines = wrapTextLines(ctx, 'Hello world', 500, true);
    assert.equal(shortLines.length, 1);
    assert.equal(shortLines[0].text, 'Hello world');
    assert.equal(log.measureTextCalls.length, 1);

    // Multi-line word & hyphen wrap
    const longText = 'Alpha beta gamma delta-epsilon zeta eta theta iota kappa lambda';
    const wrapped = wrapTextLines(ctx, longText, 140, true);
    assert.ok(wrapped.length >= 4);
    for (const line of wrapped) {
      assert.ok(line.width <= 140 + 1e-6, `Line "${line.text}" exceeded maxWidth (${line.width})`);
    }
    // Reconstructing wrapped text preserves every word
    assert.equal(wrapped.map((l) => l.text).join(' ').replace(/- /g, '-'), longText);
  });

  it('coalesces adjacent formatted tokens with identical styles while preserving style boundaries and widths', () => {
    const { ctx } = createMockCtx();
    const font = new PFont('DejaVuSans.ttf', 0, new PColor(255, 255, 255), new PColor(0, 0, 0, 0), 16, 1);
    const rich =
      '<p>Press <b>LEFT</b> if the central arrow points <color=green>left</color>, or <b>RIGHT</b> if it points <color=red>right</color>.</p>' +
      '<li>Ignore flanking distractors around the central target stimulus during every trial.</li>';

    const lines = layoutFormattedLines(ctx, font, 16, rich, 340, true);
    assert.ok(lines.length >= 3);

    // Every line with plain words must coalesce consecutive same-style tokens into a single segment!
    const bulletLine = lines.find((l) => l.segments.some((s) => s.text.includes('Ignore')));
    assert.ok(bulletLine, 'Expected bullet line');
    assert.equal(
      bulletLine.segments.length,
      1,
      `Expected uniform bullet line to coalesce into 1 segment, got ${bulletLine.segments.length}`,
    );

    // Verify style transitions stay distinct (bold, color) and total text is intact
    const firstLine = lines[0];
    assert.ok(firstLine.segments.some((s) => s.bold && s.text.includes('LEFT')));
    assert.ok(firstLine.segments.some((s) => !s.bold && s.text.includes('Press ')));

    // Verify every line's width equals sum of its segment widths
    for (const line of lines) {
      const segSum = line.segments.reduce((s, seg) => s + seg.width, 0);
      assert.ok(Math.abs(line.width - segSum) < 1e-6);
    }
  });

  it('matches linear fontSize-=1 search identically for ISADAPTIVE=1 across plain and formatted textboxes', () => {
    const mock = createMockCanvas();
    const renderer = new Canvas2DRenderer(mock.canvas);
    const white = new PColor(255, 255, 255);
    const grey = new PColor(40, 40, 40);

    const referenceLinearPlain = (text: string, startSize: number, w: number, h: number): { size: number; numLines: number; complete: number } => {
      const padX = 4;
      const padY = 3;
      const innerW = Math.max(10, Math.max(1, w) - padX * 2);
      let fontSize = startSize;
      let lineH = Math.ceil(fontSize * 1.18);
      mock.ctx.font = `${fontSize}px sans-serif`;
      let lines = wrapTextLines(mock.ctx, text, innerW, true);
      if (h > 20) {
        let guard = 0;
        while (lines.length * lineH + padY * 2 > h && fontSize > 10 && guard < 30) {
          fontSize -= 1;
          lineH = Math.ceil(fontSize * 1.18);
          mock.ctx.font = `${fontSize}px sans-serif`;
          lines = wrapTextLines(mock.ctx, text, innerW, true);
          guard++;
        }
      }
      const visibleLines = Math.max(1, Math.floor((h - padY * 2) / lineH));
      return { size: fontSize, numLines: lines.length, complete: lines.length <= visibleLines ? 1 : 0 };
    };

    const referenceLinearFormatted = (text: string, startSize: number, w: number, h: number): { size: number; numLines: number; complete: number } => {
      const padX = 4;
      const padY = 3;
      const innerW = Math.max(10, Math.max(1, w) - padX * 2);
      const f = new PFont('DejaVuSans.ttf', 0, white, grey, startSize, 1);
      let fontSize = startSize;
      let fLines = layoutFormattedLines(mock.ctx, f, fontSize, text, innerW, true);
      let totalH = fLines.reduce((s, l) => s + l.height, 0);
      if (h > 20) {
        let guard = 0;
        while (totalH + padY * 2 > h && fontSize > 10 && guard < 30) {
          fontSize -= 1;
          fLines = layoutFormattedLines(mock.ctx, f, fontSize, text, innerW, true);
          totalH = fLines.reduce((s, l) => s + l.height, 0);
          guard++;
        }
      }
      return { size: fontSize, numLines: fLines.length, complete: totalH + padY * 2 <= h ? 1 : 0 };
    };

    const para =
      'In this cognitive task you will see a sequence of visual stimuli presented across the grid. Respond quickly and accurately on every trial.';
    const rich =
      '<h2>Instructions</h2><p>Press <b>LEFT</b> or <b>RIGHT</b> when the <color=green>target</color> appears.</p><li>Stay focused on the center.</li><li>Respond as <i>fast</i> as possible.</li>';

    const plainCases: Array<[string, number, number, number]> = [
      ['Short text', 24, 300, 120],                 // Fits immediately at startSize
      [para, 36, 400, 180],                         // Intermediate fit
      [para, 36, 300, 160],                         // Smaller intermediate fit
      [para, 50, 260, 100],                         // Hits 30-step guard (50 -> 20)
      [(para + ' ').repeat(5), 36, 320, 120],       // Clamps at floor size 10 (overflows)
      [para, 18, 400, 60],                          // Tight height
      [para, 10, 200, 50],                          // Already at minimum size 10
    ];

    for (const [txt, startSize, w, h] of plainCases) {
      const expected = referenceLinearPlain(txt, startSize, w, h);
      const f = new PFont('DejaVuSans.ttf', 0, white, grey, startSize, 1);
      const tb = new PTextBox(txt, f, w, h);
      tb.props.set('ISADAPTIVE', pInt(1));
      renderer.measureTextBox(tb);
      assert.equal(f.size, expected.size, `Plain adaptive size mismatch for start=${startSize} ${w}x${h}`);
      assert.equal(toInt(tb.getProperty('NUMTEXTLINES')), expected.numLines);
      assert.equal(toInt(tb.getProperty('TEXTCOMPLETE')), expected.complete);
    }

    const richCases: Array<[string, number, number, number]> = [
      ['<p>Short</p>', 24, 300, 120],
      [rich, 36, 400, 220],
      [rich, 36, 320, 160],
      [rich, 48, 280, 120],
      [(rich + ' ').repeat(4), 36, 300, 140],
    ];

    for (const [txt, startSize, w, h] of richCases) {
      const expected = referenceLinearFormatted(txt, startSize, w, h);
      const f = new PFont('DejaVuSans.ttf', 0, white, grey, startSize, 1);
      const tb = new PTextBox(txt, f, w, h);
      tb.props.set('ISADAPTIVE', pInt(1));
      tb.props.set('FORMATTED', pInt(1));
      renderer.measureTextBox(tb);
      assert.equal(f.size, expected.size, `Formatted adaptive size mismatch for start=${startSize} ${w}x${h}`);
      assert.equal(toInt(tb.getProperty('NUMTEXTLINES')), expected.numLines);
      assert.equal(toInt(tb.getProperty('TEXTCOMPLETE')), expected.complete);
    }

    renderer.dispose();
  });
});

describe('Canvas2DRenderer DOMRect cache, aa=0 label fast path & Bezier cache', () => {
  it('caches getBoundingClientRect in clientToWindow, skips 0x0 rects, and invalidates on resize/attachWindow', () => {
    const mock = createMockCanvas({ left: 100, top: 50, width: 640, height: 400 });
    const renderer = new Canvas2DRenderer(mock.canvas);
    const win = new PWindow(new PColor(0, 0, 0), 1280, 800);
    renderer.attachWindow(win);

    // 100 calls should invoke getBoundingClientRect() only ONCE
    for (let i = 0; i < 100; i++) {
      const [wx, wy] = renderer.clientToWindow(420, 250);
      assert.deepEqual([wx, wy], [640, 400]);
    }
    assert.equal(mock.getRectCalls(), 1);

    // Explicit invalidation picks up updated rect
    mock.setRect({ left: 0, top: 0, width: 1280, height: 800 });
    renderer.invalidateCanvasRect();
    assert.deepEqual(renderer.clientToWindow(320, 200), [320, 200]);
    assert.equal(mock.getRectCalls(), 2);

    // Zero-size rect must never poison the cache
    mock.setRect({ left: 0, top: 0, width: 0, height: 0 });
    renderer.invalidateCanvasRect();
    assert.deepEqual(renderer.clientToWindow(100, 100), [0, 0]);
    mock.setRect({ left: 0, top: 0, width: 1280, height: 800 });
    assert.deepEqual(renderer.clientToWindow(100, 100), [100, 100]);

    renderer.dispose();
  });

  it('skips measureText and save/restore for aa=0 plain labels and caches Bezier evaluation', async () => {
    const mock = createMockCanvas();
    const renderer = new Canvas2DRenderer(mock.canvas);
    const win = new PWindow(new PColor(0, 0, 0), 1280, 800);
    const f = new PFont('DejaVuSans.ttf', 0, new PColor(255, 255, 255), new PColor(0, 0, 0, 0), 18, 0);
    for (let i = 0; i < 20; i++) {
      const lbl = new PLabel(`Item ${i}`, f);
      lbl.setProperty('X', pNum(100 + i * 20));
      lbl.setProperty('Y', pNum(100));
      win.addChild(lbl);
    }
    const bez = new PShape('<BEZIER>', 400, 400, new PColor(0, 255, 0), false);
    bez.props.set('XPOINTS', pList([-40, -10, 20, 50].map(pNum)));
    bez.props.set('YPOINTS', pList([10, -30, 30, -10].map(pNum)));
    bez.props.set('STEPS', pInt(24));
    win.addChild(bez);

    renderer.attachWindow(win);
    mock.log.measureTextCalls.length = 0;
    mock.log.saveCount = 0;
    mock.log.strokeCalls = 0;

    // Headless Node environment has no requestAnimationFrame so draw() completes synchronously
    await renderer.draw(win);
    assert.equal(mock.log.measureTextCalls.length, 0, 'aa=0 labels must not call measureText');
    // 1 save for renderWindowImmediate + 1 save for Bezier (0 saves for the 20 aa=0 labels!)
    assert.equal(mock.log.saveCount, 2);
    assert.equal(mock.log.fillTextCalls.length, 20);
    assert.equal(mock.log.strokeCalls, 1);

    // Updating Bezier control points invalidates cache and still renders cleanly
    bez.props.set('XPOINTS', pList([-50, 0, 30, 60].map(pNum)));
    await renderer.draw(win);
    assert.equal(mock.log.strokeCalls, 2);

    renderer.dispose();
  });
});
