import { describe, expect, it } from "vitest";
import { isHighlight, marksIn } from "../src/shared/highlight-marks";

describe("marksIn", () => {
  it("places highlights along the whole video", () => {
    expect(marksIn([[10, 20], [50, 60]], 0, 100)).toEqual([
      { left: 0.1, width: 0.1 },
      { left: 0.5, width: 0.1 },
    ]);
  });

  it("cuts a highlight at a clip's ends and leaves out one it does not play", () => {
    // A clip playing 15 to 35 s: the first highlight runs past its start, the
    // second past its end, the third is after it.
    const marks = marksIn([[10, 20], [30, 40], [50, 60]], 15, 35);
    expect(marks).toHaveLength(2);
    expect(marks[0].left).toBeCloseTo(0);
    expect(marks[0].width).toBeCloseTo(0.25);
    expect(marks[1].left).toBeCloseTo(0.75);
    expect(marks[1].width).toBeCloseTo(0.25);
  });

  it("marks nothing on a strip with no length, as a video whose length is not known yet", () => {
    expect(marksIn([[1, 2]], 0, 0)).toEqual([]);
    expect(marksIn([[1, 2]], 0, Number.NaN)).toEqual([]);
  });
});

describe("isHighlight", () => {
  it("is a clip trimmed to a highlight, a frame either way", () => {
    expect(isHighlight([[12.4, 18.9]], 12.4, 18.9, 1 / 30)).toBe(true);
    expect(isHighlight([[12.4, 18.9]], 12.4, 18.9 + 1 / 60, 1 / 30)).toBe(true);
  });

  it("is not a clip trimmed past a highlight, or one only inside it", () => {
    expect(isHighlight([[12.4, 18.9]], 12.4, 19.5, 1 / 30)).toBe(false);
    expect(isHighlight([[12.4, 18.9]], 13, 18, 1 / 30)).toBe(false);
    expect(isHighlight([], 0, 1, 1 / 30)).toBe(false);
  });
});
