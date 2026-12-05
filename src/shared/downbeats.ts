import { fftRadix2InPlace } from "./linkseg/fft-radix2";

export interface BarFrontend { window: number[]; mel_filters: number[][] }
const BANDS = 128;
const HOP = 441;

// The model takes 50 log-mel frames per second from mono audio at 22,050 Hz.
export function barFeatures(pcm: Float32Array, front: BarFrontend) {
  const size = front.window.length;
  const frame = new Float32Array(2 * size), magnitude = new Float32Array(size / 2 + 1);
  const filters = front.mel_filters.map(row => row.flatMap((w, i) => w ? [[i, w]] : []));
  const frames = 1 + Math.floor(pcm.length / HOP);
  const output = new Float32Array(frames * BANDS);
  for (let t = 0; t < frames; t++) {
    frame.fill(0);
    for (let k = 0; k < size; k++) {
      const i = Math.abs(t * HOP + k - size / 2);
      frame[2 * k] = pcm[i < pcm.length ? i : 2 * pcm.length - 2 - i] * front.window[k];
    }
    fftRadix2InPlace(frame, size);
    for (let k = 0; k < magnitude.length; k++) magnitude[k] = Math.hypot(frame[2*k], frame[2*k+1]) / Math.sqrt(size);
    for (let b = 0; b < BANDS; b++) {
      let sum = 0;
      for (const [k, w] of filters[b]) sum += w * magnitude[k];
      output[t * BANDS + b] = Math.log1p(1000 * sum);
    }
  }
  return output;
}

// Six frames of context at each edge, as in the published model's inference.
export async function barLogits(features: Float32Array, predict: (chunk: Float32Array, frames: number) => Promise<Float32Array>) {
  const frames = features.length / BANDS, scores = new Float32Array(frames);
  const starts: number[] = [];
  for (let start = -6; start < frames - 6; start += 1488) starts.push(start);
  if (frames > 1488) starts[starts.length-1] = frames - 1494;
  for (const start of starts.reverse()) {
    const from = Math.max(0, start), to = Math.min(start + 1500, frames);
    const left = from - start, right = Math.min(6, Math.max(0, start + 1500 - frames));
    const length = to - from + left + right;
    const chunk = new Float32Array(length * BANDS);
    chunk.set(features.subarray(from * BANDS, to * BANDS), left * BANDS);
    const result = await predict(chunk, length);
    scores.set(result.subarray(6, length - 6), start + 6);
  }
  return scores;
}

// A predicted bar start must coincide with an audible beat in this recording.
export function audibleDownbeats(scores: Float32Array, beats: number[]): number[] {
  const result = new Set<number>();
  let b = 0;
  for (let f = 0; f < scores.length && beats.length; f++) {
    if (scores[f] <= 0) continue;
    if (scores.subarray(Math.max(0,f-3), f+4).some(v => v > scores[f])) continue;
    const time = f / 50;
    while (b + 1 < beats.length && Math.abs(beats[b+1]-time) < Math.abs(beats[b]-time)) b++;
    if (Math.abs(beats[b]-time) <= 0.075) result.add(beats[b]);
  }
  return [...result];
}
