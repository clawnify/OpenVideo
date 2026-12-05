import { query } from "./db";
import type { Edl } from "./edl";
import { layOut } from "../shared/transition";
import { parseVtt } from "../shared/transcript";
import { placedBeats, type MusicMap } from "../shared/music-map";
type Recording = { name: string; map: MusicMap };
type Soundtracks = Map<string, Recording>;

async function savedSoundtracks(edl: Edl): Promise<Soundtracks> {
  const sources = [...new Set((edl.audio ?? []).filter(t => !t.muted).flatMap(t => t.elements.filter(c => c.volume !== 0 && c.src.startsWith("asset:")).map(c => c.src.slice(6))))];
  const found: Soundtracks = new Map();
  for (let i = 0; i < sources.length; i += 80) {
    const ids = sources.slice(i, i + 80);
    const rows = await query<{ id: string; name: string; result: string }>(
      `SELECT a.id,a.name,m.result FROM assets a JOIN music_maps m ON m.asset_id=a.id WHERE a.deleting=0 AND a.id IN (${ids.map(() => "?").join(",")})`, ids);
    for (const row of rows) found.set("asset:" + row.id, { name: row.name, map: JSON.parse(row.result) });
  }
  return found;
}

/** Existing source captions tell the planner which part of the picture carries words.
 * Project caption visibility has no bearing on whether the original audio plays. */
async function pictureAudio(edl: Edl) {
  const elements = edl.main.elements;
  const ids = [...new Set(elements.filter(e => e.type === "video" && e.src.startsWith("asset:")).map(e => e.src.slice(6)))];
  const info = new Map<string, { duration: number | null; cues: ReturnType<typeof parseVtt> }>();
  for (let i = 0; i < ids.length; i += 80) {
    const batch = ids.slice(i, i + 80);
    const rows = await query<{ id: string; duration: number | null; transcript: string | null }>(
      `SELECT id, duration, transcript FROM assets WHERE deleting = 0 AND id IN (${batch.map(() => "?").join(",")})`, batch);
    for (const row of rows) info.set("asset:" + row.id, { duration: row.duration, cues: row.transcript ? parseVtt(row.transcript) : [] });
  }
  const lengths: number[] = [];
  for (const el of elements) {
    const source = info.get(el.src)?.duration;
    const length = el.duration ?? (source == null ? undefined : source - (el.trimStart ?? 0) - (el.trimEnd ?? 0));
    if (length === undefined) break; // Later picture placements have no known output time.
    lengths.push(Math.max(0, length));
  }
  const { placed, total } = layOut(lengths, elements.map(e => e.transition), edl.output.fps, elements.map(e => e.gapBefore));
  const pictureEnd = elements.length && lengths.length === elements.length ? total : undefined;
  const ranges: { clip: number; start: number; end: number }[] = [];
  for (const [i, place] of placed.entries()) {
    const el = elements[i];
    if (el.type !== "video" || el.sourceAudio === false || el.volume === 0) continue;
    const from = el.trimStart ?? 0;
    for (const cue of info.get(el.src)?.cues ?? []) {
      const start = Math.max(from, cue.start), end = Math.min(from + place.dur, cue.end);
      if (end <= start) continue;
      if (ranges.length === 100) return { ranges, total: pictureEnd, truncated: true };
      ranges.push({ clip: i, start: +(place.start + start - from).toFixed(3), end: +(place.start + end - from).toFixed(3) });
    }
  }
  return { ranges, total: pictureEnd, truncated: false };
}

/** Placed events use the picture clock. Sections outside an excerpt use the explicitly labeled source clock. */
export async function soundtrackBrief(edl: Edl): Promise<string> {
  const recordings = await savedSoundtracks(edl);
  if (!recordings.size) return "";
  const picture = await pictureAudio(edl);
  const lines: string[] = [];
  let remaining = 12000;
  const excerptSources = new Set<string>();
  for (const track of edl.audio ?? []) {
    if (track.muted) continue;
    for (const clip of track.elements) {
      const recording = recordings.get(clip.src);
      if (!recording || clip.volume === 0 || remaining <= 0) continue;
      const { name, map } = recording;
      const from = clip.trimStart ?? 0;
      const remainingPicture = picture.total === undefined ? Infinity : picture.total - clip.startTime;
      const end = Math.min(map.duration, from + remainingPicture, from + (clip.duration ?? map.duration - from - (clip.trimEnd ?? 0)));
      if (end <= from) continue;
      const at = (t: number) => +(clip.startTime + t - from).toFixed(3);
      const segments = (map.segments ?? []).filter(s => s.end > from && s.start < end)
        .map(s => ({start: at(Math.max(from, s.start)), end: at(Math.min(end, s.end)), label: s.label}));
      const energy = map.sections.filter(s => s.end > from && s.start < end)
        .map(s => ({ start: at(Math.max(from, s.start)), end: at(Math.min(end, s.end)), level: s.energy }));
      const cues = map.cues.filter(cue => cue.at >= from && cue.at < end)
        .map(cue => ({ at: at(cue.at), kind: cue.kind }));
      const beats = placedBeats(map, clip, at(end), edl.output.fps).map(b => +b.toFixed(3));
      const downbeats = placedBeats({ ...map, beats: map.downbeats ?? [] }, clip, at(end), edl.output.fps).map(b => +b.toFixed(3));
      if (from > 0 || end < map.duration) excerptSources.add(clip.src);
      const placement = { recording: name, source: clip.src, sourceIn: from, sourceOut: end, start: clip.startTime, end: at(end), volume: clip.volume ?? 1, bpm: map.bpm };
      const info = JSON.stringify({ ...placement, segments, beats, downbeats, cues, energy });
      if (info.length <= remaining) { lines.push(info); remaining -= info.length; }
      else {
        const summary = JSON.stringify({ ...placement, segments: segments.slice(0, 40), firstBeats: beats.slice(0, 40), firstDownbeats: downbeats.slice(0, 40),
          firstCues: cues.slice(0, 40), firstEnergyRanges: energy.slice(0, 40), truncated: true });
        if (summary.length <= remaining) { lines.push(summary); remaining -= summary.length; }
      }
    }
  }
  if (!lines.length) return "";
  // Keep the source ending visible when a music bed has been shortened to picture.
  // Repeated placements share one outline, including when they use different in-points.
  let sourceBudget = 6000;
  for (const src of excerptSources) {
    const { map } = recordings.get(src)!;
    const sections = map.segments ?? [];
    const truncated = sections.length > 40;
    const source = JSON.stringify({ source: src, timebase: map.timebase, duration: map.duration,
      segments: truncated ? [...sections.slice(0, 20), ...sections.slice(-20)] : sections, truncated });
    if (source.length <= sourceBudget) { lines.push(source); sourceBudget -= source.length; }
  }
  if (picture.ranges.length) lines.push(JSON.stringify({ audibleSourceTranscriptRanges: picture.ranges, truncated: picture.truncated }));
  return "\n\nSoundtrack on the output timeline, in seconds. Source outlines use seconds from the start of the recording. When fitting music to a finished picture, consider preserving its opening and ending and shortening a middle passage. Section labels suggest joins. Their musical fit needs listening, and measured downbeats identify the starts of bars. Where downbeats are missing, the bar phase is unknown. Preserve complete actions, speech and important location sound even when they cross beats. Use the available footage analysis if the source sound matters and has not been identified. Respect explicit timing and freely timed edits. Empty beat or section lists mean no reliable evidence for that feature.\n" + lines.join("\n");
}
