import type { PLabel, PTextBox, PWidget, PWindow } from '../objects/peblObjects.js';
import { pNum } from '../runtime/value.js';

export interface FrameTelemetry {
  fps: number;
  meanFrameMs: number;
  lastFrameMs: number;
  droppedFrames: number;
  drawCalls: number;
  lastDrawTimestamp: number;
}

export interface IRenderer {
  attachWindow(win: PWindow): void;
  measureLabel(label: PLabel): void;
  measureTextBox(tb: PTextBox): void;
  draw(win?: PWindow): Promise<number>;
  drawToCanvas?(widget: PWidget): void;
  getCursorFromClick(tb: PTextBox, localX: number, localY: number): number;
  loadImage?(url: string): Promise<{ width: number; height: number; data: unknown } | null>;
  exportPng?(widget: PWidget, range?: [number, number, number, number]): string | null;
  setCursorVisible?(visible: boolean): void;
  notifyMoviePlayback?(): void;
  getTelemetry(): FrameTelemetry;
  clientToWindow?(clientX: number, clientY: number): [number, number];
  dispose(): void;
}

export class HeadlessRenderer implements IRenderer {
  private currentWindow: PWindow | null = null;
  private drawCalls = 0;

  attachWindow(win: PWindow): void {
    this.currentWindow = win;
  }

  measureLabel(label: PLabel): void {
    const size = label.font.size;
    const text = label.text;
    const lines = text.split(/\r?\n/);
    const maxLen = lines.reduce((m, l) => Math.max(m, l.length), 0);
    label.props.set('WIDTH', pNum(Math.max(1, Math.round(maxLen * size * 0.6))));
    label.props.set('HEIGHT', pNum(Math.max(size, Math.round(lines.length * size * 1.25))));
  }

  measureTextBox(tb: PTextBox): void {
    const size = tb.font.size;
    const lineH = Math.max(size * 1.25, 10);
    const charW = Math.max(4, size * 0.58);
    const maxChars = Math.max(1, Math.floor((tb.width - 8) / charW));
    const breaks: number[] = [];
    let numLines = 0;
    const text = tb.text;
    const paragraphs = text.split(/\n/);
    let offset = 0;
    for (const para of paragraphs) {
      if (para.length === 0) {
        breaks.push(offset);
        numLines++;
        offset += 1;
        continue;
      }
      let pos = 0;
      while (pos < para.length) {
        breaks.push(offset + pos);
        pos += maxChars;
        numLines++;
      }
      offset += para.length + 1;
    }
    tb.lineBreaks = breaks;
    const visibleLines = Math.max(1, Math.floor(tb.height / lineH));
    tb.props.set('NUMTEXTLINES', pNum(numLines));
    tb.props.set('TEXTCOMPLETE', pNum(numLines <= visibleLines ? 1 : 0));
  }

  async draw(win?: PWindow): Promise<number> {
    this.drawCalls++;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const target = win ?? this.currentWindow;
    if (target) target.lastDrawTime = now;
    return now;
  }

  getCursorFromClick(tb: PTextBox, localX: number, localY: number): number {
    const size = tb.font.size;
    const lineH = Math.max(size * 1.25, 10);
    const charW = Math.max(4, size * 0.58);
    const lineIdx = Math.max(0, Math.floor(localY / lineH));
    const colIdx = Math.max(0, Math.round(localX / charW));
    const lines = tb.text.split('\n');
    const clampedLine = Math.min(lineIdx, Math.max(0, lines.length - 1));
    let pos = 0;
    for (let i = 0; i < clampedLine; i++) pos += lines[i].length + 1;
    pos += Math.min(colIdx, lines[clampedLine]?.length ?? 0);
    return pos;
  }

  getTelemetry(): FrameTelemetry {
    return {
      fps: 60,
      meanFrameMs: 16.67,
      lastFrameMs: 16.67,
      droppedFrames: 0,
      drawCalls: this.drawCalls,
      lastDrawTimestamp: 0,
    };
  }

  dispose(): void {
    this.currentWindow = null;
  }
}
