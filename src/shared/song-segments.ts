import { buildLinkSegWindows } from "./linkseg/windows";
import { melForWindows } from "./linkseg/mel";
import { linksegDecode } from "./linkseg/decode";
import type { SongSegment } from "./music-map";

export type InferSections = (mel: Float32Array, count: number) => Promise<{ bound: Float32Array; label: Float32Array }>;
export const SECTION_RATE = 22050;

export async function songSegments(pcm: Float32Array, beats: number[], infer: InferSections): Promise<SongSegment[]> {
  if (beats.length < 4) return [];
  const { beatTimes, windows } = buildLinkSegWindows(beats, pcm);
  const { bound, label } = await infer(melForWindows(windows), windows.length);
  const duration = pcm.length / SECTION_RATE;
  const raw = linksegDecode(bound, label, beatTimes, duration);
  const segments: SongSegment[] = [];
  for (const [i, prediction] of raw.labels.entries()) {
    const start = segments.at(-1)?.end ?? 0;
    const end = i === raw.labels.length - 1 ? duration : Math.min(duration, Math.round(raw.times[i + 1] * 1000) / 1000);
    if (end <= start) continue;
    const label = prediction === "inst" ? "instrumental" : prediction;
    if (segments.length && segments[segments.length - 1].label === label) segments[segments.length - 1].end = end;
    else segments.push({ start, end, label });
  }
  return segments;
}
