// Where the editor loads what it follows someone with: this app's own address,
// which fetches each file at a pinned version (src/server/track360.ts).
export const TRACK_MODEL = "rfdetr-nano-q4-eae21ce.onnx";
export const TRACK_RUNTIME = "ort-1.31.1";

export const TRACK_FILES = {
  model: `/api/track360/${TRACK_MODEL}`,
  runtime: `/api/track360/${TRACK_RUNTIME}/ort.webgpu.bundle.min.mjs`,
};
