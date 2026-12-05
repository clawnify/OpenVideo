import { describe, expect, it } from "vitest";
import { validateEdl } from "../src/server/edl";
import { envelopeGain } from "../src/shared/volume-envelope";

const points = [{ time: 2, gain: 1 }, { time: 3, gain: 0.25 }, { time: 6, gain: 0.25 }, { time: 8, gain: 1 }];
const cut = {
  version: 1, output: { width: 1280, height: 720, fps: 30 },
  main: { elements: [{ id: "wide", type: "video", src: "asset:wide", duration: 10 }] },
};
const withPoints = (envelope: typeof points) => ({
  ...cut, audio: [{ id: "music", elements: [{ id: "song", type: "audio", src: "asset:score", startTime: 2, trimStart: 14, envelope }] }],
});

describe("music volume points", () => {
  it("holds the original level, dips under a sound and comes back up", () => {
    expect(envelopeGain(undefined, 4)).toBe(1);
    expect([0, 2.5, 5, 7, 9].map(time => envelopeGain(points, time))).toEqual([1, 0.625, 0.25, 0.625, 1]);
    expect(envelopeGain([{ time: 3, gain: 0 }], 0)).toBe(0);
  });
  it("keeps clip-relative points on save and rejects points the renderer cannot place", () => {
    expect(validateEdl(withPoints(points))).toHaveProperty("edl.audio.0.elements.0.envelope", points);
    for (const invalid of [[...points].reverse(), [{ time: 0, gain: 1 }, { time: 0.0004, gain: 0 }], [{ time: 0, gain: -1 }]]) {
      expect(validateEdl(withPoints(invalid))).toHaveProperty("invalid");
    }
  });
});
