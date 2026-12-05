// Run from the template checkout with Node 22.6+ and FFmpeg.
import { execFileSync } from "node:child_process";
import { analyzeMusic, MAX_MUSIC_SECONDS } from "../src/shared/music-map.ts";

const file = process.argv[2];
if (!file || process.argv.length !== 3) {
  console.error("Usage: node music-map.mjs recording");
  process.exit(2);
}
const rate = 16000;
const pcm = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-t", String(MAX_MUSIC_SECONDS + 1), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(rate), "-f", "f32le", "pipe:1"], { maxBuffer: (MAX_MUSIC_SECONDS + 2) * rate * 4 });
console.log(JSON.stringify(analyzeMusic(new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4), rate)));
