import { fftRadix2InPlace } from "./linkseg/fft-radix2";

// Source seconds throughout. An excerpt's offset belongs to its placement on
// the timeline; moving or trimming it must never move the recording's map.
export interface SongSegment { start: number; end: number; label: string }

export interface MusicMap {
  version: 1 | 2 | 3;
  /** Model-detected bar starts matched to audible beats. */
  downbeats?: number[];
  /** Functional sections inferred from the recording. Absent on legacy beat maps. */
  segments?: SongSegment[];
  timebase: "source_seconds";
  duration: number;
  bpm: number | null;
  beats: number[];
  cues: { at: number; kind: "pulse_enters" | "pulse_returns" }[];
  sections: { start: number; end: number; energy: "quiet" | "moderate" | "high" }[];
}

// Small, fixed-duration time bins let the same measurement run in a browser
// worker or against decoded PCM in an editor's automation.
const HOP = 0.01;
export const MAX_MUSIC_SECONDS = 600;
const round = (n: number) => Math.round(n * 1000) / 1000;

function quantile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)] ?? 0;
}

function sections(power: number[], duration: number): MusicMap["sections"] {
  const width = Math.round(1 / HOP);
  const levels: number[] = [];
  for (let i = 0; i < power.length; i += width) {
    const window = power.slice(i, i + width);
    levels.push(Math.sqrt(window.reduce((s, energy) => s + energy, 0) / window.length));
  }
  const reference = quantile(levels, 0.85);
  const labels = levels.map((level) => level < 0.0001 || level < reference * 0.4 ? "quiet" : level < reference * 0.75 ? "moderate" : "high");
  const parts: MusicMap["sections"] = [];
  for (let i = 0; i < labels.length; i++) {
    // Bridge isolated one-second dips/spikes; sustained changes stay visible.
    const energy = i > 0 && labels[i - 1] === labels[i + 1] ? labels[i - 1] : labels[i];
    const end = Math.min(i + 1, duration);
    const previous = parts.at(-1);
    if (previous?.energy === energy) previous.end = end;
    else parts.push({ start: i, end, energy });
  }
  return parts;
}

/** Period in 10 ms bins, or zero when no tempo stands out between 60 and 200 BPM. */
function pulsePeriod(centered: number[]): number {
  let best = 0, lag = 0;
  const correlations: number[] = [];
  for (let k = 30; k <= 100; k++) {
    let dot = 0, left = 0, right = 0;
    for (let j = k; j < centered.length; j++) {
      const x = centered[j - k], y = centered[j];
      dot += x * y;
      left += x * x;
      right += y * y;
    }
    const quality = dot / (Math.sqrt(left * right) || 1);
    correlations[k] = quality;
    // A repeated pattern also peaks at twice its period. Prefer the
    // earlier peak when it supports essentially the same pulse.
    if (quality > best + 0.025) {
      best = quality;
      lag = k;
    }
  }
  if (best < 0.29) return 0;
  const half = Math.round(lag / 2);
  if (half >= 30 && correlations[half] >= Math.max(0.27, best * 0.55)) lag = half;
  return lag;
}

/** Find locally repeating attacks. A tempo estimate alone never adds a marker
 * in silence. Short windows allow a song to change tempo between sections. */
function pulse(attacks: number[]) {
  const beats: number[] = [];
  const windowSize = 800, stride = 400;
  for (let start = 0; start < attacks.length; start += stride) {
    const from = Math.max(0, Math.min(start - 200, attacks.length - windowSize));
    const a = attacks.slice(from, from + windowSize);
    if (a.length < 240) continue;
    const mean = a.reduce((s, x) => s + x, 0) / a.length;
    const centered = a.map(x => x - mean);
    const lag = pulsePeriod(centered);
    if (!lag) continue;
    const threshold = Math.max(mean * 1.5, quantile(a, 0.85), 0.02);
    // Allow fractional-bin periods to avoid phase drift on e.g. 113 BPM.
    const peaks: number[] = [];
    for (let j = 1; j + 1 < a.length; j++) {
      if (a[j] >= threshold && a[j] > a[j - 1] && a[j] >= a[j + 1]) peaks.push(j);
    }
    let winning: number[] = [], score = 0;
    for (const seed of new Set(peaks.map(j => j % lag))) {
      const chain: number[] = [];
      let sum = 0, expected = seed;
      while (expected < a.length) {
        const mid = Math.round(expected);
        let hit = -1;
        for (let j = Math.max(0, mid - 3); j <= Math.min(a.length - 1, mid + 3); j++) {
          if (a[j] >= threshold && (hit < 0 || a[j] > a[hit])) hit = j;
        }
        if (hit >= 0) {
          chain.push(hit);
          sum += a[hit];
        }
        expected = (hit >= 0 ? hit : expected) + lag;
      }
      // A section may start or stop halfway through this window. Require
      // six matching attacks across its audible span, including gaps inside it.
      const span = chain.length ? 1 + (chain[chain.length - 1] - chain[0]) / lag : 0;
      if (chain.length >= Math.max(6, span * 0.6) && sum > score) {
        winning = chain;
        score = sum;
      }
    }
    for (const hit of winning) {
      const bin = from + hit;
      if (bin >= start && bin < start + stride && (!beats.length || bin * HOP - beats[beats.length - 1] > 0.2)) beats.push(round(bin * HOP));
    }
  }
  // Adjacent windows can each contribute isolated impacts. Establish the
  // pulse on the emitted markers before offering a tempo for the recording.
  let run = 0, lastGap = 0, sustained = false;
  for (let i = 1; i < beats.length; i++) {
    const gap = beats[i] - beats[i - 1];
    run = gap >= 0.29 && gap <= 1.03 ? (Math.abs(gap - lastGap) <= 0.06 ? run + 1 : 1) : 0;
    if (run >= 4) { sustained = true; break; }
    lastGap = gap;
  }
  if (!sustained) return { bpm: null, beats: [] };
  const gaps = beats.slice(1).map((b, i) => b - beats[i]).filter(g => g >= 0.29 && g <= 1.03);
  if (!gaps.length) return { bpm: null, beats: [] };
  return { bpm: Math.round(60 / quantile(gaps, 0.5)), beats };
}

// A compressed mix can have steady overall loudness even when snares and
// cymbals mark the pulse. Measure the positive change at each frequency,
// then require the same locally repeating, audible attacks as for bass.
function spectralAttacks(samples: Float32Array, sampleRate: number): number[] {
  const size = 1024;
  const frame = new Float32Array(size * 2);
  const window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
  const previous = new Float32Array(size / 2);
  const attacks: number[] = [];
  for (let bin = 0; Math.round(bin * sampleRate * HOP) < samples.length; bin++) {
    const start = Math.round(bin * sampleRate * HOP) - size / 2;
    frame.fill(0);
    for (let i = 0; i < size; i++) frame[2 * i] = (samples[start + i] ?? 0) * window[i];
    fftRadix2InPlace(frame, size);
    let change = 0;
    for (let k = 1; k < previous.length; k++) {
      const level = Math.log1p(Math.hypot(frame[2 * k], frame[2 * k + 1]));
      change += Math.max(0, level - previous[k]);
      previous[k] = level;
    }
    attacks.push(change / previous.length);
  }
  // Level the onset envelope over one second. A loud stretch of voice or
  // wind otherwise correlates with itself across a wide range of tempos.
  const sums = [0];
  for (const onset of attacks) sums.push(sums[sums.length - 1] + onset);
  const leveled = attacks.map((onset, i) => {
    const start = Math.max(0, i - 50), end = Math.min(attacks.length, i + 51);
    const average = (sums[end] - sums[start]) / (end - start);
    return (onset - average) / (average + 0.01);
  });
  const mean = leveled.reduce((sum, onset) => sum + onset, 0) / leveled.length;
  return pulsePeriod(leveled.map(onset => onset - mean)) ? attacks : [];
}

export function analyzeMusic(samples: Float32Array, sampleRate: number): MusicMap {
  const duration = samples.length / sampleRate;
  if (!Number.isFinite(duration) || sampleRate < 1000 || duration <= 0 || duration > MAX_MUSIC_SECONDS) throw new Error("Choose an audio recording up to 10 minutes long.");
  const power: number[] = [], attacks: number[] = [];
  const alpha = 1 - Math.exp(-2 * Math.PI * 135 / sampleRate);
  let low = 0, lastBass = 0, lastFull = 0;
  for (let bin = 0; Math.round(bin * sampleRate * HOP) < samples.length; bin++) {
    const start = Math.round(bin * sampleRate * HOP);
    const end = Math.min(samples.length, Math.round((bin + 1) * sampleRate * HOP));
    let full = 0, bass = 0;
    for (let j = start; j < end; j++) {
      const x = samples[j];
      low += alpha * (x - low);
      full += x * x;
      bass += low * low;
    }
    power.push(full / (end - start));
    const bassLevel = Math.log1p(40 * Math.sqrt(bass / (end - start)));
    const fullLevel = Math.log1p(40 * Math.sqrt(full / (end - start)));
    attacks.push(Math.max(0, bassLevel - lastBass) + 0.45 * Math.max(0, fullLevel - lastFull));
    lastBass = bassLevel;
    lastFull = fullLevel;
  }
  let rhythm = pulse(attacks);
  if (rhythm.bpm === null && power.some(value => value > 0.0001)) rhythm = pulse(spectralAttacks(samples, sampleRate));
  const cues: MusicMap["cues"] = [];
  if (rhythm.bpm !== null) {
    const gap = 3 * 60 / rhythm.bpm;
    rhythm.beats.forEach((at, i) => {
      if (i === 0) cues.push({ at, kind: "pulse_enters" });
      else if (at - rhythm.beats[i - 1] > gap) cues.push({ at, kind: "pulse_returns" });
    });
  }
  return { version: 1, timebase: "source_seconds", duration, ...rhythm, cues, sections: sections(power, duration) };
}

export function placedBeats(map: MusicMap, clip: { startTime: number; trimStart?: number; trimEnd?: number; duration?: number }, total: number, fps: number): number[] {
  const from = clip.trimStart ?? 0;
  const remaining = map.duration - from;
  const window = clip.duration ?? remaining - (clip.trimEnd ?? 0);
  const end = from + Math.min(remaining, window, total - clip.startTime);
  const frames = map.beats.filter(b => b >= from && b < end)
    .map(b => Math.round((clip.startTime + b - from) * fps) / fps);
  return [...new Set(frames)].filter(t => t < total && t >= 0);
}

export interface MusicGuide { time: number; kind: "section" | "downbeat" | "beat" }
type AudioPlacement = Parameters<typeof placedBeats>[1];

export function placedGuides(map: MusicMap, clip: AudioPlacement, total: number, fps: number): MusicGuide[] {
  const put = (times: number[], kind: MusicGuide["kind"]) => placedBeats({ ...map, beats: times }, clip, total, fps).map(time => ({time, kind}));
  return [...put(map.beats, "beat"), ...put(map.downbeats ?? [], "downbeat"),
    ...put((map.segments ?? []).slice(1).map(s => s.start), "section")];
}

export function mergeGuides(guides: MusicGuide[]): MusicGuide[] {
  const priority = { section: 3, downbeat: 2, beat: 1 };
  const at = new Map<number, MusicGuide>();
  for (const guide of guides) {
    const existing = at.get(guide.time);
    if (!existing || priority[guide.kind] > priority[existing.kind]) at.set(guide.time, guide);
  }
  return [...at.values()].sort((a,b) => a.time-b.time);
}

// Keep strong boundaries readable at low zoom. Snapping and AI still use all times.
export function visibleGuides(guides: MusicGuide[], pixelsPerSecond: number): MusicGuide[] {
  const spacing = 6 / pixelsPerSecond;
  return guides.filter((g, i) => g.kind !== "beat" ||
    Math.min(g.time - (guides[i-1]?.time ?? -Infinity), (guides[i+1]?.time ?? Infinity) - g.time) >= spacing);
}

/** Snap only near the requested cut; the editor keeps a full trick on screen
 * simply by leaving the intervening beats alone. */
export function nearBeat(time: number, beats: number[], tolerance: number): number {
  let nearest = time, distance = tolerance;
  for (const beat of beats) {
    const d = Math.abs(time - beat);
    if (d <= distance) {
      nearest = beat;
      distance = d;
    }
  }
  return nearest;
}
