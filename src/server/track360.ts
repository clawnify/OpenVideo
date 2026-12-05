import { BAR_BASE, BAR_BYTES, BAR_CHUNK, BAR_FRONT, BAR_FRONT_SHA, BAR_PARTS, barFile } from "../shared/bar-model";
import { Hono } from "hono";
import { SECTION_MODEL } from "../shared/section-model";
import { TRACK_MODEL as MODEL, TRACK_RUNTIME as RUNTIME } from "../shared/track-files";

// The files the editor follows someone through a 360 clip with
// (src/client/track360.ts): a person and object detector (RF-DETR Nano,
// Apache 2.0, in the 4-bit form published for browsers) and the runtime that
// runs it on the graphics card (ONNX Runtime Web, MIT). They are too big to
// ship in the app (25 and 29 MB), so this app fetches each from where it is
// published, at a pinned version, and serves it from its own address: the
// browser never asks a third party for anything, and nothing of the person's
// request is passed on. A file whose bytes aren't the ones pinned here is
// refused, so a changed upstream can't put other code in the editor.

const FILES: Record<string, { url: string; sha256: string; type: string; range?: string; size?: number }> = {
  [BAR_FRONT]: { url: BAR_BASE + "/frontend.json", sha256: BAR_FRONT_SHA, type: "application/json" },
  ...Object.fromEntries(BAR_PARTS.map((sha256, i) => {
    const start = i * BAR_CHUNK, end = Math.min(start + BAR_CHUNK, BAR_BYTES);
    return [barFile(i), { url: BAR_BASE + "/beat-this-final0.onnx?part=" + i, sha256,
      type: "application/octet-stream", range: `bytes=${start}-${end-1}`, size: end - start }];
  })),
  [SECTION_MODEL.file]: { url: SECTION_MODEL.url, sha256: SECTION_MODEL.sha256, type: "application/octet-stream" },
  [MODEL]: {
    url: "https://huggingface.co/onnx-community/rfdetr_nano-ONNX/resolve/eae21cee0687a91bcf9fa071605c48d7705d2d91/onnx/model_q4.onnx",
    sha256: "cfd630912e69c2f1ba83643a004035243bbe477d721f3b1894fdca68b55d9946",
    type: "application/octet-stream",
  },
  // The bundle finds its wasm beside itself (new URL(..., import.meta.url)).
  [`${RUNTIME}/ort.webgpu.bundle.min.mjs`]: {
    url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs",
    sha256: "c90275ffcd0e74e8929f527840ce9339399bfd45f11a74887e4b81a893907b70",
    type: "text/javascript; charset=utf-8",
  },
  [`${RUNTIME}/ort-wasm-simd-threaded.asyncify.wasm`]: {
    url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.asyncify.wasm",
    sha256: "ca319e9539cd0f1e291cf56074760121eaf39650f5dbf84b6e52c07f4b2944ec",
    type: "application/wasm",
  },
};

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export const track360 = new Hono();

track360.get("/api/track360/*", async (c) => {
  const name = new URL(c.req.url).pathname.slice("/api/track360/".length);
  const file = FILES[name];
  if (!file) return c.json({ error: "not_found", detail: "No such file." }, 404);
  const res = await fetch(file.url, file.range ? { headers: { Range: file.range } } : {}).catch(() => null);
  if (file.range && (res?.status !== 206 || Number(res.headers.get("content-length")) !== file.size)) return c.json({ error: "invalid_model_range" }, 502);
  const bytes = res?.ok ? await res.arrayBuffer().catch(() => null) : null;
  if (!bytes) return c.json({ error: "unavailable", detail: "The file couldn't be fetched from where it is published. Try again in a moment." }, 502);
  if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== file.sha256) {
    return c.json({ error: "mismatch", detail: "The file fetched isn't the version this app expects, so it wasn't used." }, 502);
  }
  // The name pins the version, so the browser keeps it.
  return new Response(bytes, { headers: { "Content-Type": file.type, "Cache-Control": "public, max-age=31536000, immutable" } });
});
