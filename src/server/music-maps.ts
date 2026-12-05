import { Hono } from "hono";
import { z } from "zod";
import { bodyLimit } from "hono/body-limit";
import { get, run } from "./db";
import { MAX_MUSIC_SECONDS } from "../shared/music-map";

const seconds = z.number().finite().min(0).max(MAX_MUSIC_SECONDS);
const mapSchema = z.object({
  version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  segments: z.array(z.object({ start: seconds, end: seconds, label: z.enum(["start","end","silence","intro","verse","chorus","bridge","instrumental","outro","break","solo","unknown"]) })).max(600).optional(),
  timebase: z.literal("source_seconds"),
  duration: seconds.positive(),
  bpm: z.number().int().min(50).max(220).nullable(),
  downbeats: z.array(seconds).max(MAX_MUSIC_SECONDS * 5).optional(),
  beats: z.array(seconds).max(MAX_MUSIC_SECONDS * 5),
  cues: z.array(z.object({ at: seconds, kind: z.enum(["pulse_enters", "pulse_returns"]) })).max(MAX_MUSIC_SECONDS),
  sections: z.array(z.object({ start: seconds, end: seconds, energy: z.enum(["quiet", "moderate", "high"]) })).min(1).max(MAX_MUSIC_SECONDS),
}).refine(m => m.beats.every((t, i) => t < m.duration && (i === 0 || t > m.beats[i - 1]))
  && (m.version === 3 ? m.downbeats !== undefined && m.downbeats.every((t,i) => m.beats.includes(t) && (!i || t > m.downbeats![i-1])) : m.downbeats === undefined)
  && (m.bpm === null ? m.beats.length === 0 : m.beats.length >= 4)
  && m.cues.every((c, i) => m.beats.includes(c.at) && (i === 0 || c.at > m.cues[i - 1].at))
  && m.sections.every((s, i) => s.start === (i ? m.sections[i - 1].end : 0) && s.end > s.start)
  && m.sections.at(-1)?.end === m.duration
  && (m.version === 1 ? m.segments === undefined : m.segments !== undefined &&
    (m.segments.length === 0 || (m.segments.every((s, i) => s.start === (i ? m.segments![i - 1].end : 0) && s.end > s.start)
      && m.segments.at(-1)?.end === m.duration))));

const routes = new Hono();
routes.get("/:id/music-map", async c => {
  const row = await get<{ result: string | null }>(
    "SELECT m.result FROM assets a LEFT JOIN music_maps m ON m.asset_id = a.id WHERE a.id = ? AND a.deleting = 0 AND a.content_type LIKE 'audio/%'", [c.req.param("id")]);
  if (!row) return c.json({ error: "audio_not_found" }, 404);
  return c.json({ map: row.result ? JSON.parse(row.result) : null });
});

routes.put("/:id/music-map", bodyLimit({ maxSize: 128 * 1024 }), async c => {
  const parsed = mapSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_music_map", detail: "Use ordered source times within the recording." }, 422);
  const id = c.req.param("id");
  // An uploaded audio recording is immutable. A concurrent analysis can finish
  // twice; the first complete result wins and both readers get the saved map.
  await run("INSERT INTO music_maps (asset_id, result) SELECT id, ? FROM assets WHERE id = ? AND deleting = 0 AND content_type LIKE 'audio/%' ON CONFLICT(asset_id) DO UPDATE SET result = excluded.result WHERE json_extract(excluded.result, '$.version') > json_extract(music_maps.result, '$.version')", [JSON.stringify(parsed.data), id]);
  const row = await get<{ result: string }>("SELECT result FROM music_maps WHERE asset_id = ?", [id]);
  if (!row) return c.json({ error: "audio_not_found" }, 404);
  return c.json({ map: JSON.parse(row.result) });
});
export default routes;
