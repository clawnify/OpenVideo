import { describe, expect, it } from "vitest";
import { isHighlight, marksIn, trimSnapper } from "../src/shared/highlight-marks";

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

describe("trimSnapper", () => {
  // One highlight, 20 to 30 s: its zones reach 1 s either side of each edge.
  const opts = { minZone: 0.2, maxZone: 2, detent: 0.2 };
  const drag = (start: number, path: number[]) => {
    const snap = trimSnapper([[20, 30]], start, opts);
    return path.map((p) => Math.round(snap(p) * 100) / 100);
  };

  it("snaps coming into the zone and holds while the pointer approaches", () => {
    expect(drag(15, [17, 19.2, 19.6, 19.9, 20.1])).toEqual([17, 20, 20, 20, 20]);
  });

  it("lets go once carried past, then follows the pointer finely both ways", () => {
    // Past by the detent it lets go without a jump, then moves with the pointer.
    expect(drag(15, [19.2, 20.2, 20.5, 20.7, 19.9, 19.6])).toEqual([20, 20, 20.3, 20.5, 19.7, 19.4]);
  });

  it("snaps again after leaving the zone and coming back", () => {
    expect(drag(15, [19.5, 20.4, 22, 20.8])).toEqual([20, 20.2, 22, 20]);
  });

  it("lets a drag that starts in a zone move freely until it leaves it", () => {
    expect(drag(20, [20.1, 19.8, 20])).toEqual([20.1, 19.8, 20]);
    expect(drag(20, [20.3, 21.5, 20.5])).toEqual([20.3, 21.5, 20]);
  });

  it("backing out on the side it came from lets go at once", () => {
    expect(drag(15, [19.5, 18.5, 18])).toEqual([20, 18.5, 18]);
  });

  it("keeps a zone between its bounds", () => {
    const short = trimSnapper([[5, 6]], 0, opts); // 10% is 0.1 s, under minZone
    expect(short(4.85)).toBe(5);
    const long = trimSnapper([[0, 100]], 50, opts); // 10% is 10 s, over maxZone
    expect(long(97)).toBe(97);
    expect(long(98.5)).toBe(100);
  });

  it("leaves the edge alone with no highlights", () => {
    expect(trimSnapper([], 0, opts)(13)).toBe(13);
  });
});
