import { describe, expect, it } from "vitest";
import { analyzeMusic, nearBeat, placedBeats } from "../src/shared/music-map";

const rate = 8000;
function drums(period: number, offset = 0.19) {
  const pcm = new Float32Array(14 * rate);
  for (let t = offset; t < 13; t += period) {
    for (let j = 0; j < rate / 10; j++) pcm[Math.round(t * rate) + j] = Math.sin(j * 2 * Math.PI * 80 / rate) * Math.exp(-j / 180);
  }
  return pcm;
}
describe("recording-relative music structure", () => {
  for (const bpm of [91, 113, 125, 150]) {
    it(`measures audible attacks at ${bpm} BPM after a pickup`, () => {
      const interval = 60 / bpm;
      const map = analyzeMusic(drums(interval), rate);
      expect(Math.abs(map.bpm! - bpm)).toBeLessThan(3);
      expect(map.beats.length).toBeGreaterThan(12);
      for (const b of map.beats) {
        expect(Math.abs((b - 0.19) - Math.round((b - 0.19) / interval) * interval)).toBeLessThan(0.026);
      }
    });
  }
  it("finds rhythmic changes of timbre in a level mix", () => {
    const pcm = new Float32Array(14 * rate);
    let phase = 0;
    for (let i = 0; i < pcm.length; i++) {
      const t = i / rate;
      // The note's loudness is fixed. The attack changes its frequency content.
      const frequency = t % 0.5 < 0.08 ? 2700 : 1100;
      phase += 2 * Math.PI * frequency / rate;
      pcm[i] = 0.6 * Math.sin(phase);
    }
    const result = analyzeMusic(pcm, rate);
    expect(result.bpm).toBe(120);
    expect(result.beats.length).toBeGreaterThan(20);
  });
  it("keeps irregular room noise and silence unsnapped", () => {
    const pcm = new Float32Array(rate * 14);
    expect(analyzeMusic(pcm, rate)).toMatchObject({ bpm: null, beats: [], sections: [{ start: 0, end: 14, energy: "quiet" }] });
    let rng = 43, wind = 0;
    for (let i = 0; i < pcm.length; i++) {
      rng = (1664525 * rng + 1013904223) >>> 0;
      wind = 0.97 * wind + (rng / 2 ** 32 - 0.5) * 0.03;
      pcm[i] = wind;
    }
    expect(analyzeMusic(pcm, rate).beats).toEqual([]);
  });
  it("requires a sustained pulse before calling a handful of impacts music", () => {
    const pcm = new Float32Array(16 * rate);
    for (const t of [3.2, 3.7, 4.2, 4.7, 11.15, 11.62, 12.22]) {
      for (let j = 0; j < rate / 10; j++) pcm[Math.round(t * rate) + j] = Math.sin(j * 2 * Math.PI * 80 / rate) * Math.exp(-j / 180);
    }
    expect(analyzeMusic(pcm, rate)).toMatchObject({ bpm: null, beats: [], cues: [] });
  });
  it("leaves a silent breakdown empty and marks the change in energy", () => {
    const pcm = drums(0.48);
    pcm.fill(0, 4 * rate, 8 * rate);
    const map = analyzeMusic(pcm, rate);
    expect(map.beats.filter(b => b >= 4 && b < 8)).toEqual([]);
    expect(map.sections).toContainEqual({ start: 4, end: 8, energy: "quiet" });
    expect(map.cues).toContainEqual({ at: 8.35, kind: "pulse_returns" });
  });
  it("places a trimmed and moved excerpt on output frames without adding cuts", () => {
    const map = { ...analyzeMusic(drums(0.48), rate), beats: [0.2, 1.37, 1.85, 2.33, 2.81] };
    const placed = placedBeats(map, { startTime: 3, trimStart: 1.3, duration: 1.1 }, 4, 30);
    expect(placed).toEqual([92/30, 107/30]);
    expect(nearBeat(3.08, placed, 0.075)).toBe(92/30);
    expect(nearBeat(3.33, placed, 0.075)).toBe(3.33);
  });
});
