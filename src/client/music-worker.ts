import { BAR_BYTES, BAR_CHUNK, BAR_FRONT, BAR_PARTS, barFile } from "../shared/bar-model";
import { audibleDownbeats, barFeatures, barLogits } from "../shared/downbeats";
import { analyzeMusic, type MusicMap } from "../shared/music-map";
import { songSegments, SECTION_RATE, type InferSections } from "../shared/song-segments";
import { SECTION_MODEL } from "../shared/section-model";
import { TRACK_FILES } from "../shared/track-files";

async function runtime() {
  const ort = await import(/* @vite-ignore */ new URL(TRACK_FILES.runtime, self.location.href).href);
  ort.env.wasm.numThreads = 1;
  return ort;
}

async function downbeats(pcm: Float32Array, beats: number[]) {
  if (!beats.length) return [];
  const ort = await runtime();
  const base = "/api/track360/";
  const response = await fetch(base + BAR_FRONT);
  if (!response.ok) throw new Error("Could not load downbeat analysis.");
  const features = barFeatures(pcm, await response.json());
  const weights = new Uint8Array(BAR_BYTES);
  for (let i = 0; i < BAR_PARTS.length; i++) {
    const part = await fetch(base + barFile(i));
    if (!part.ok) throw new Error("Could not load downbeat model.");
    weights.set(new Uint8Array(await part.arrayBuffer()), i * BAR_CHUNK);
  }
  const session = await ort.InferenceSession.create(weights, { executionProviders: ["wasm"] });
  try {
    const scores = await barLogits(features, async (chunk, frames) => {
      const result = await session.run({ spectrogram: new ort.Tensor("float32", chunk, [1, frames, 128]) }, ["downbeat"]);
      return result.downbeat.data;
    });
    return audibleDownbeats(scores, beats);
  } finally { await session.release(); }
}

const infer: InferSections = async (mel, count) => {
  const ort = await runtime();
  const response = await fetch("/api/track360/" + SECTION_MODEL.file);
  if (!response.ok) throw new Error("The song structure model could not be loaded.");
  const session = await ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), { executionProviders: ["wasm"] });
  try {
    const result = await session.run({ mel: new ort.Tensor("float32", mel, [count, 1, 64, 64]) }, ["bound", "label"]);
    return { bound: result.bound.data, label: result.label.data };
  } finally { await session.release(); }
};

self.onmessage = async ({ data }: MessageEvent<{ pcm: Float32Array; saved?: MusicMap }>) => {
  try {
    // Keep an existing recording's chosen timing when enriching its old map.
    let map = data.saved ?? analyzeMusic(data.pcm, SECTION_RATE);
    try {
      if (map.version === 1) {
        const segments = await songSegments(data.pcm, map.beats, infer);
        if (segments.length) segments[segments.length - 1].end = map.duration;
        map = { ...map, version: 2, segments };
      }
      map = { ...map, version: 3, downbeats: await downbeats(data.pcm, map.beats) };
    } catch { /* Keep the completed measurements and retry the missing model on another visit. */ }
    self.postMessage({ map });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : "Could not measure this recording." });
  }
};
