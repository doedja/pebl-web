function initPcm16WavBuffer(sampleCount: number, sampleRate: number): { buffer: ArrayBuffer; view: DataView } {
  const rate = Math.max(8000, Math.round(sampleRate));
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (rate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataBytes = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  return { buffer, view };
}

function writePcm16Slice(
  view: DataView,
  byteOffset: number,
  samples: Float32Array,
  start: number,
  end: number,
): number {
  let offset = byteOffset;
  for (let i = start; i < end; i++) {
    const s = samples[i];
    const clamped = s < -1 ? -1 : s > 1 ? 1 : s;
    const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, pcm, true);
    offset += 2;
  }
  return offset;
}

export function encodePcm16Wav(samples: Float32Array, sampleRate: number): Uint8Array {
  const { buffer, view } = initPcm16WavBuffer(samples.length, sampleRate);
  writePcm16Slice(view, 44, samples, 0, samples.length);
  return new Uint8Array(buffer);
}

export function encodePcm16WavRing(
  ring: Float32Array,
  writeIndex: number,
  filledCount: number,
  sampleRate: number,
): Uint8Array {
  const cap = ring.length;
  const count = Math.min(Math.max(0, filledCount), cap);
  const { buffer, view } = initPcm16WavBuffer(count, sampleRate);
  if (count === 0) return new Uint8Array(buffer);
  if (count < cap || writeIndex === 0) {
    writePcm16Slice(view, 44, ring, 0, count);
  } else {
    const nextOffset = writePcm16Slice(view, 44, ring, writeIndex, cap);
    writePcm16Slice(view, nextOffset, ring, 0, writeIndex);
  }
  return new Uint8Array(buffer);
}

export function computeAudioStats(
  samples: Float32Array,
  sampleRate: number,
  windowMs: number,
): [number, number, number] {
  if (samples.length === 0) return [0, 0, 0];
  const windowCount =
    windowMs > 0
      ? Math.min(samples.length, Math.max(1, Math.round((sampleRate * windowMs) / 1000)))
      : samples.length;
  const start = samples.length - windowCount;

  let sumSq = 0;
  let signChanges = 0;
  let prev = samples[start];
  sumSq += prev * prev;
  for (let i = start + 1; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
    if ((prev < 0 && s >= 0) || (prev >= 0 && s < 0)) {
      signChanges++;
    }
    prev = s;
  }

  const energy = sumSq / windowCount;
  const rms = Math.sqrt(energy);
  return [energy, rms, signChanges];
}

export function computeAudioStatsRing(
  ring: Float32Array,
  writeIndex: number,
  filledCount: number,
  sampleRate: number,
  windowMs: number,
): [number, number, number] {
  const cap = ring.length;
  const count = Math.min(Math.max(0, filledCount), cap);
  if (count === 0) return [0, 0, 0];
  const windowCount =
    windowMs > 0
      ? Math.min(count, Math.max(1, Math.round((sampleRate * windowMs) / 1000)))
      : count;

  const end = writeIndex === 0 ? cap : writeIndex;
  let sumSq = 0;
  let signChanges = 0;

  if (end >= windowCount) {
    const start = end - windowCount;
    let prev = ring[start];
    sumSq += prev * prev;
    for (let i = start + 1; i < end; i++) {
      const s = ring[i];
      sumSq += s * s;
      if ((prev < 0 && s >= 0) || (prev >= 0 && s < 0)) {
        signChanges++;
      }
      prev = s;
    }
  } else {
    // Trailing window wraps around physical buffer end -> 0
    const tailLen = windowCount - end;
    const tailStart = cap - tailLen;
    let prev = ring[tailStart];
    sumSq += prev * prev;
    for (let i = tailStart + 1; i < cap; i++) {
      const s = ring[i];
      sumSq += s * s;
      if ((prev < 0 && s >= 0) || (prev >= 0 && s < 0)) {
        signChanges++;
      }
      prev = s;
    }
    for (let i = 0; i < end; i++) {
      const s = ring[i];
      sumSq += s * s;
      if ((prev < 0 && s >= 0) || (prev >= 0 && s < 0)) {
        signChanges++;
      }
      prev = s;
    }
  }

  const energy = sumSq / windowCount;
  const rms = Math.sqrt(energy);
  return [energy, rms, signChanges];
}

export function computeFrameRmsRingInto(
  ring: Float32Array,
  baseOffset: number,
  frameSize: number,
  startFrame: number,
  endFrame: number,
  out: Float32Array,
): void {
  const cap = ring.length;
  for (let f = startFrame; f < endFrame; f++) {
    let physStart = baseOffset + f * frameSize;
    if (physStart >= cap) physStart -= cap;
    let sumSq = 0;
    const physEnd = physStart + frameSize;
    if (physEnd <= cap) {
      for (let i = physStart; i < physEnd; i++) {
        const s = ring[i];
        sumSq += s * s;
      }
    } else {
      for (let i = physStart; i < cap; i++) {
        const s = ring[i];
        sumSq += s * s;
      }
      const rem = physEnd - cap;
      for (let i = 0; i < rem; i++) {
        const s = ring[i];
        sumSq += s * s;
      }
    }
    out[f] = Math.sqrt(sumSq / frameSize);
  }
}

export function detectVocalOnset(
  samples: Float32Array,
  sampleRate: number,
  threshold: number,
  sustainMs: number,
): [number, number, number] {
  const totalMs = Math.round((samples.length / Math.max(1, sampleRate)) * 1000);
  if (samples.length === 0) return [0, 0, 0];

  const frameSize = Math.max(1, Math.round(sampleRate * 0.01)); // 10ms analysis frame
  const requiredFrames = Math.max(1, Math.ceil(Math.max(1, sustainMs) / 10));
  const numFrames = Math.floor(samples.length / frameSize);

  let runStart = -1;
  let runLen = 0;
  let triggeredFrame = -1;
  for (let f = 0; f < numFrames; f++) {
    let sumSq = 0;
    const base = f * frameSize;
    const end = base + frameSize;
    for (let i = base; i < end; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.fround(Math.sqrt(sumSq / frameSize));
    if (rms >= threshold) {
      if (runStart < 0) runStart = f;
      runLen++;
      if (runLen >= requiredFrames) {
        triggeredFrame = runStart;
        break;
      }
    } else {
      runStart = -1;
      runLen = 0;
    }
  }

  if (triggeredFrame < 0) {
    return [totalMs, totalMs, 0];
  }

  const offsetThreshold = threshold * 0.7;
  let endFrame = triggeredFrame + requiredFrames;
  while (endFrame < numFrames) {
    let sumSq = 0;
    const base = endFrame * frameSize;
    const end = base + frameSize;
    for (let i = base; i < end; i++) {
      const s = samples[i];
      sumSq += s * s;
    }
    if (Math.fround(Math.sqrt(sumSq / frameSize)) < offsetThreshold) break;
    endFrame++;
  }
  const onsetMs = Math.round(((triggeredFrame * frameSize) / sampleRate) * 1000);
  const offsetMs = Math.round(((endFrame * frameSize) / sampleRate) * 1000);
  return [onsetMs, Math.max(onsetMs, offsetMs), 1];
}
