import { analyzeMusic } from "../shared/music-map";

self.onmessage = ({ data }: MessageEvent<Float32Array>) => {
  try {
    self.postMessage({ map: analyzeMusic(data, 16000) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : "Could not measure this recording." });
  }
};
