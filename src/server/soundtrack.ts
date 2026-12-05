import { query } from "./db";
import type { Edl } from "./edl";
import { placedBeats, type MusicMap } from "../shared/music-map";
type Recording = { name: string; map: MusicMap };
export type Soundtracks = Map<string, Recording>;

export async function savedSoundtracks(edl: Edl): Promise<Soundtracks> {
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

/** All times shown to the planner are on the picture timeline, including when a song is trimmed or repeated. */
export function soundtrackBrief(edl: Edl, recordings: Soundtracks): string {
  const lines: string[] = [];
  let remaining = 12000;
  for (const track of edl.audio ?? []) {
    if (track.muted) continue;
    for (const clip of track.elements) {
      const recording = recordings.get(clip.src);
      if (!recording || clip.volume === 0 || remaining <= 0) continue;
      const { name, map } = recording;
      const from = clip.trimStart ?? 0;
      const end = Math.min(map.duration, from + (clip.duration ?? map.duration - from - (clip.trimEnd ?? 0)));
      const at = (t: number) => +(clip.startTime + t - from).toFixed(3);
      const segments = (map.segments ?? []).filter(s => s.end > from && s.start < end)
        .map(s => ({start: at(Math.max(from, s.start)), end: at(Math.min(end, s.end)), label: s.label}));
      const beats = placedBeats(map, clip, at(end), edl.output.fps).map(b => +b.toFixed(3));
      const info = JSON.stringify({ recording: name, start: clip.startTime, end: at(end), bpm: map.bpm, segments, beats });
      if (info.length <= remaining) { lines.push(info); remaining -= info.length; }
      else {
        const summary = JSON.stringify({ recording: name, start: clip.startTime, end: at(end), bpm: map.bpm, segments: segments.slice(0,40), firstBeats: beats.slice(0,40) });
        if (summary.length <= remaining) { lines.push(summary); remaining -= summary.length; }
      }
    }
  }
  return lines.length ? "\n\nSoundtrack on the output timeline, in seconds. Use musical sections to pace new edits and measured beats to place angle changes. Keep an action or a spoken phrase intact across beats. Respect explicit timing and freely timed edits. Empty beat or section lists mean no reliable evidence for that feature.\n" + lines.join("\n") : "";
}
