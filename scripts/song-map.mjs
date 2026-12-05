// Downloaded as one bundled module. Node, FFmpeg and Python with onnxruntime run locally.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeMusic, MAX_MUSIC_SECONDS } from "../src/shared/music-map.ts";
import { songSegments, SECTION_RATE } from "../src/shared/song-segments.ts";
import { SECTION_MODEL } from "../src/shared/section-model.ts";

import { BAR_BASE, BAR_FRONT_SHA, BAR_MODEL_SHA } from "../src/shared/bar-model.ts";
import { audibleDownbeats, barFeatures, barLogits } from "../src/shared/downbeats.ts";

async function verifiedFile(local, url, hash) {
  let bytes;
  if (local) bytes = readFileSync(local);
  else {
    const response = await fetch(url);
    if (!response.ok) throw new Error("Could not load music analysis file: " + response.status);
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error("Music analysis file checksum mismatch.");
  return bytes;
}

const file = process.argv[2];
if (!file || process.argv.length > 4) {
  console.error("Usage: node song-map.mjs recording [previous-music-map.json]");
  process.exit(2);
}
const pcm = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-t", String(MAX_MUSIC_SECONDS + 1), "-map", "0:a:0", "-ac", "1", "-ar", String(SECTION_RATE), "-f", "f32le", "pipe:1"], { maxBuffer: (MAX_MUSIC_SECONDS + 2) * SECTION_RATE * 4 });
const audio = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
if (audio.length / SECTION_RATE > MAX_MUSIC_SECONDS) throw new Error("Choose a recording up to 10 minutes long.");
const saved = process.argv[3] && JSON.parse(readFileSync(process.argv[3], "utf8"));
const previous = saved?.map ?? saved;
const map = previous ?? analyzeMusic(audio, SECTION_RATE);
if (Math.abs(map.duration - audio.length / SECTION_RATE) > 0.1) throw new Error("The supplied map belongs to a different recording.");
const dir = mkdtempSync(join(tmpdir(), "openvideo-sections-"));
try {
  const segments = map.segments ?? await songSegments(audio, map.beats, async mel => {
    const model = await verifiedFile(process.env.OPENVIDEO_SECTION_MODEL, SECTION_MODEL.url, SECTION_MODEL.sha256);
    const path = join(dir, "model.onnx");
    writeFileSync(path, model);
    const script = [
      "import json, sys, numpy as np, onnxruntime as rt",
      "opt = rt.SessionOptions(); opt.intra_op_num_threads = 2; opt.inter_op_num_threads = 1",
      "session = rt.InferenceSession(sys.argv[1], opt, providers=['CPUExecutionProvider'])",
      "mel = np.frombuffer(sys.stdin.buffer.read(), dtype='<f4').reshape(-1, 1, 64, 64)",
      "out = session.run(['bound', 'label'], {'mel': mel})",
      "print(json.dumps([a.ravel().tolist() for a in out]))",
    ].join("\n");
    const result = execFileSync(process.env.PYTHON || "python3", ["-c", script, path], { input: Buffer.from(mel.buffer), maxBuffer: 4 * 1024 * 1024 });
    const [bound, label] = JSON.parse(result.toString());
    return { bound: new Float32Array(bound), label: new Float32Array(label) };
  });
  if (segments.length) segments[segments.length - 1].end = map.duration;
  let downbeats = map.downbeats ?? [];
  if (!map.downbeats && map.beats.length) {
    const front = await verifiedFile(process.env.OPENVIDEO_BAR_FRONTEND, BAR_BASE + "/frontend.json", BAR_FRONT_SHA);
    const weights = await verifiedFile(process.env.OPENVIDEO_BAR_MODEL, BAR_BASE + "/beat-this-final0.onnx", BAR_MODEL_SHA);
    const path = join(dir, "bars.onnx");
    writeFileSync(path, weights);
    const features = barFeatures(audio, JSON.parse(new TextDecoder().decode(front)));
    const script = [
      "import sys, numpy as np, onnxruntime as rt",
      "opt = rt.SessionOptions(); opt.intra_op_num_threads = 2; opt.inter_op_num_threads = 1",
      "session = rt.InferenceSession(sys.argv[1], opt, providers=['CPUExecutionProvider'])",
      "mel = np.frombuffer(sys.stdin.buffer.read(), dtype='<f4').reshape(1,-1,128)",
      "sys.stdout.buffer.write(session.run(['downbeat'], {'spectrogram':mel})[0].astype('<f4').tobytes())",
    ].join("\n");
    const scores = await barLogits(features, async chunk => {
      const out = execFileSync(process.env.PYTHON || "python3", ["-c", script, path], { input: Buffer.from(chunk.buffer) });
      return new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length));
    });
    downbeats = audibleDownbeats(scores, map.beats);
  }
  console.log(JSON.stringify({ ...map, version: 3, segments, downbeats }));
} finally { rmSync(dir, {recursive: true, force: true}); }
