import { MAX_MUSIC_SECONDS, type MusicMap } from "../shared/music-map";

interface Result { map: MusicMap | null }
const pending = new Map<string, Promise<MusicMap>>();

async function readOrMeasure(id: string, duration?: number | null, size?: number): Promise<MusicMap> {
  const path = `/api/assets/${encodeURIComponent(id)}`;
  const existing = await fetch(path + "/music-map");
  if (!existing.ok) throw new Error("Could not read the recording’s music map.");
  const saved = await existing.json() as Result;
  if (saved.map?.version === 3) return saved.map;
  if ((duration ?? 0) > MAX_MUSIC_SECONDS) throw new Error("Choose an excerpt up to 10 minutes long.");
  // Browser decoders need the complete compressed file in memory. The CLI
  // streams larger or unrecognized recordings through FFmpeg instead.
  if ((size ?? 0) > 128 * 1024 * 1024) throw new Error("Use the music-map CLI for recordings over 128 MB.");
  const source = await fetch(path + "/source");
  if (!source.ok) throw new Error("Could not load this recording.");
  const context = new OfflineAudioContext(1, 1, 22050);
  const audio = await context.decodeAudioData(await source.arrayBuffer());
  if (audio.duration > MAX_MUSIC_SECONDS) throw new Error("Choose an excerpt up to 10 minutes long.");
  const mono = new Float32Array(audio.length);
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    const channel = audio.getChannelData(ch);
    for (let j = 0; j < mono.length; j++) mono[j] += channel[j] / audio.numberOfChannels;
  }
  const worker = new Worker(new URL("./music-worker.ts", import.meta.url), { type: "module" });
  let map: MusicMap;
  try {
    map = await new Promise<MusicMap>((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.map);
      worker.onerror = () => reject(new Error("Could not analyze this recording."));
      worker.postMessage({ pcm: mono, saved: saved.map }, [mono.buffer]);
    });
  } finally { worker.terminate(); }
  const response = await fetch(path + "/music-map", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(map) });
  if (!response.ok) throw new Error("Could not save this recording’s music map.");
  return ((await response.json()) as { map: MusicMap }).map;
}

export function musicFor(id: string, duration?: number | null, size?: number): Promise<MusicMap> {
  const running = pending.get(id);
  if (running) return running;
  const result = readOrMeasure(id, duration, size).finally(() => pending.delete(id));
  pending.set(id, result);
  return result;
}
