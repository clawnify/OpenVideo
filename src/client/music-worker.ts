import { analyzeMusic, type MusicMap } from "../shared/music-map";
import { songSegments, SECTION_RATE, type InferSections } from "../shared/song-segments";
import { SECTION_MODEL } from "../shared/section-model";
import { TRACK_FILES } from "../shared/track-files";

const infer: InferSections = async (mel, count) => {
  const ort = await import(/* @vite-ignore */ new URL(TRACK_FILES.runtime, self.location.href).href);
  ort.env.wasm.numThreads = 1;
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
    const map = data.saved?.beats.length ? data.saved : analyzeMusic(data.pcm, SECTION_RATE);
    try {
      const segments = await songSegments(data.pcm, map.beats, infer);
      if (segments.length) segments[segments.length - 1].end = map.duration;
      self.postMessage({ map: { ...map, version: 2, segments } });
    } catch {
      // The measured beats remain usable offline. A v1 result lets the
      // next visit retry the model without replacing an earlier measurement.
      self.postMessage({ map });
    }
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : "Could not measure this recording." });
  }
};
