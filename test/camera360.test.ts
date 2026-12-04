import { describe, expect, it } from "vitest";
import {
  angles,
  direction,
  drawPanorama,
  drawView,
  frameOutline,
  framePoint,
  layoutOf,
  levelRoll,
  onLens,
  panoramaAngles,
  pictureUp,
  viewAngles,
  viewMatrix,
  viewSpot,
  type Pixels,
  type View,
} from "../src/shared/camera360";

// [yaw, pitch, lens, x, y]: where reframe360 0.2.0 (b49f181) projects each
// direction, with the calibration camera360.ts carries (read from an X-series
// .insv on 2026-12-03 with its mei_project).
const REFERENCE: Array<[number, number, 0 | 1, number, number]> = [
  [-180, -80, 1, 0.4936, 0.9139],
  [-180, -45, 1, 0.4967, 0.7243],
  [-180, 0, 1, 0.5000, 0.5008],
  [-180, 30, 1, 0.5018, 0.3552],
  [-180, 60, 1, 0.5036, 0.1963],
  [-150, -80, 1, 0.5305, 0.9197],
  [-150, -45, 1, 0.6139, 0.7371],
  [-150, 0, 1, 0.6455, 0.5027],
  [-150, 30, 1, 0.6355, 0.3480],
  [-150, 60, 1, 0.5946, 0.1866],
  [-120, -80, 1, 0.5596, 0.9350],
  [-120, -45, 1, 0.7288, 0.7727],
  [-120, 0, 1, 0.8041, 0.5046],
  [-120, 30, 1, 0.7749, 0.3221],
  [-120, 60, 1, 0.6777, 0.1550],
  [-90, -80, 1, 0.5732, 0.9565],
  [-90, -45, 1, 0.8215, 0.8312],
  [-90, 0, 1, 0.9605, 0.5062],
  [-90, 30, 1, 0.9014, 0.2748],
  [-90, 60, 0, 0.2691, 0.1014],
  [-60, -80, 0, 0.4283, 0.9330],
  [-60, -45, 0, 0.2632, 0.7683],
  [-60, 0, 0, 0.1935, 0.4996],
  [-60, 30, 0, 0.2259, 0.3181],
  [-60, 60, 0, 0.3256, 0.1534],
  [-30, -80, 0, 0.4577, 0.9183],
  [-30, -45, 0, 0.3792, 0.7348],
  [-30, 0, 0, 0.3528, 0.5007],
  [-30, 30, 0, 0.3653, 0.3467],
  [-30, 60, 0, 0.4084, 0.1865],
  [0, -80, 0, 0.4946, 0.9132],
  [0, -45, 0, 0.4965, 0.7243],
  [0, 0, 0, 0.4983, 0.5015],
  [0, 30, 0, 0.4989, 0.3564],
  [0, 60, 0, 0.4991, 0.1980],
  [30, -80, 0, 0.5313, 0.9187],
  [30, -45, 0, 0.6132, 0.7361],
  [30, 0, 0, 0.6432, 0.5023],
  [30, 30, 0, 0.6320, 0.3483],
  [30, 60, 0, 0.5898, 0.1876],
  [60, -80, 0, 0.5604, 0.9337],
  [60, -45, 0, 0.7279, 0.7707],
  [60, 0, 0, 0.8009, 0.5031],
  [60, 30, 0, 0.7705, 0.3214],
  [60, 60, 0, 0.6723, 0.1555],
  [90, -80, 1, 0.4126, 0.9544],
  [90, -45, 0, 0.8204, 0.8283],
  [90, 0, 0, 0.9565, 0.5035],
  [90, 30, 0, 0.8960, 0.2733],
  [90, 60, 0, 0.7287, 0.1043],
  [120, -80, 1, 0.4270, 0.9332],
  [120, -45, 1, 0.2625, 0.7665],
  [120, 0, 1, 0.1948, 0.4964],
  [120, 30, 1, 0.2288, 0.3147],
  [120, 60, 1, 0.3301, 0.1503],
  [150, -80, 1, 0.4566, 0.9187],
  [150, -45, 1, 0.3790, 0.7339],
  [150, 0, 1, 0.3542, 0.4987],
  [150, 30, 1, 0.3681, 0.3444],
  [150, 60, 1, 0.4127, 0.1841],
];

function pixels(width: number, height: number, fill?: (x: number, y: number) => [number, number, number]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  if (fill) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...fill(x, y), 255], (y * width + x) * 4);
  return { data, width, height };
}
const at = (p: Pixels, x: number, y: number) => Array.from(p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 3));

describe("onLens", () => {
  it("puts every direction where reframe360 does, to a tenth of a percent of the lens", () => {
    for (const [yaw, pitch, lens, x, y] of REFERENCE) {
      const spot = onLens(direction(yaw, pitch));
      expect(spot, `${yaw} ${pitch}`).not.toBeNull();
      expect(spot!.lens, `${yaw} ${pitch}`).toBe(lens);
      expect(Math.abs(spot!.x - x), `${yaw} ${pitch} x`).toBeLessThan(0.001);
      expect(Math.abs(spot!.y - y), `${yaw} ${pitch} y`).toBeLessThan(0.001);
    }
  });
});

describe("views", () => {
  it("look along the direction of their yaw and pitch, up being positive", () => {
    const M = viewMatrix(30, 10, 25);
    expect([M[2], M[5], M[8]].map((v) => +v.toFixed(6))).toEqual(direction(30, 10).map((v) => +v.toFixed(6)));
    expect(direction(0, 90)[1]).toBeCloseTo(-1);
    const back = angles(direction(-120, 40));
    expect(back.yaw).toBeCloseTo(-120);
    expect(back.pitch).toBeCloseTo(40);
  });

  it("frame the front lens at yaw 0 and the back one at 180, with a positive roll turning the picture anticlockwise", () => {
    // Front lens red on the right half, back lens blue on the left, as the camera's preview holds them.
    const frame = pixels(200, 100, (x) => (x >= 100 ? [255, 0, 0] : [0, 0, 255]));
    const out = pixels(16, 9);
    drawView(frame, "side_by_side", { yaw: 0, pitch: 0, roll: 0, fov: 90 }, out);
    expect(at(out, 8, 4)).toEqual([255, 0, 0]);
    drawView(frame, "side_by_side", { yaw: 180, pitch: 0, roll: 0, fov: 90 }, out);
    expect(at(out, 8, 4)).toEqual([0, 0, 255]);
    // Top half of the front lens green: looking level, green is above the middle.
    const halves = pixels(200, 100, (x, y) => (x >= 100 ? (y < 50 ? [0, 255, 0] : [255, 0, 0]) : [0, 0, 255]));
    drawView(halves, "side_by_side", { yaw: 0, pitch: 0, roll: 0, fov: 90 }, out);
    expect(at(out, 8, 1)).toEqual([0, 255, 0]);
    expect(at(out, 8, 7)).toEqual([255, 0, 0]);
    // Rolled 90 degrees the picture turns a quarter anticlockwise: green, the camera's up, is now on the left.
    const square = pixels(9, 9);
    drawView(halves, "side_by_side", { yaw: 0, pitch: 0, roll: 90, fov: 90 }, square);
    expect(at(square, 1, 4)).toEqual([0, 255, 0]);
    expect(at(square, 7, 4)).toEqual([255, 0, 0]);
  });

  it("leave dark what a front-only preview doesn't show", () => {
    const frame = pixels(100, 100, () => [255, 0, 0]);
    const out = pixels(16, 9);
    drawView(frame, "front_only", { yaw: 180, pitch: 0, roll: 0, fov: 60 }, out);
    expect(at(out, 8, 4)).toEqual([24, 24, 24]);
    expect(framePoint("front_only", { lens: 1, x: 0.5, y: 0.5 })).toBeNull();
    expect(framePoint("side_by_side", { lens: 1, x: 0.5, y: 0.5 })).toEqual({ x: 0.25, y: 0.5 });
    expect(framePoint("side_by_side", { lens: 0, x: 0.5, y: 0.5 })).toEqual({ x: 0.75, y: 0.5 });
  });
});

describe("the panorama", () => {
  it("runs yaw across and pitch down, and a tap on it reads back the same angles", () => {
    const frame = pixels(200, 100, (x) => (x >= 100 ? [255, 0, 0] : [0, 0, 255]));
    const pano = pixels(36, 18);
    drawPanorama(frame, "side_by_side", pano);
    expect(at(pano, 18, 9)).toEqual([255, 0, 0]); // straight ahead
    expect(at(pano, 0, 9)).toEqual([0, 0, 255]); // straight behind
    expect(panoramaAngles(0.5, 0.5)).toEqual({ yaw: 0, pitch: 0 });
    expect(panoramaAngles(0.75, 0)).toEqual({ yaw: 90, pitch: 90 });
  });
});

describe("aiming on the flat view", () => {
  it("turns to the spot clicked, and a tilted view turns the way the picture shows", () => {
    const level = { yaw: 20, pitch: 0, roll: 0, fov: 90 };
    expect(viewAngles(level, 16 / 9, 0.5, 0.5).yaw).toBeCloseTo(20);
    // The right edge of a 90 degree view is 45 degrees round; its top edge is up.
    expect(viewAngles(level, 16 / 9, 1, 0.5).yaw).toBeCloseTo(65);
    const top = viewAngles(level, 1, 0.5, 0);
    expect(top.yaw).toBeCloseTo(20);
    expect(top.pitch).toBeCloseTo(45);
    // Rolled 90 degrees anticlockwise, what shows at the top of the picture is round to the right.
    expect(viewAngles({ ...level, roll: 90 }, 1, 0.5, 0).yaw).toBeCloseTo(65);
  });

  it("finds where a direction shows on a view, the spot it was turned to from", () => {
    const tilted = { yaw: 120, pitch: -70, roll: -150, fov: 80 };
    for (const shape of [16 / 9, 9 / 16]) {
      for (const [x, y] of [[0.5, 0.5], [0.1, 0.9], [0.8, 0.25], [1.3, -0.2]]) {
        const at = viewAngles(tilted, shape, x, y);
        const spot = viewSpot(tilted, shape, direction(at.yaw, at.pitch))!;
        expect(spot.x).toBeCloseTo(x, 6);
        expect(spot.y).toBeCloseTo(y, 6);
      }
    }
    // What is behind the view shows nowhere on it.
    expect(viewSpot({ yaw: 0, pitch: 0, roll: 0, fov: 90 }, 1, direction(180, 0))).toBeNull();
  });

  it("outlines the view on the panorama, breaking where it wraps behind the camera", () => {
    const ahead = frameOutline({ yaw: 0, pitch: 0, roll: 0, fov: 90 }, 1);
    expect(ahead).toHaveLength(1);
    const xs = ahead[0].map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(0.375);
    expect(Math.max(...xs)).toBeCloseTo(0.625);
    const behind = frameOutline({ yaw: 180, pitch: 0, roll: 0, fov: 90 }, 1);
    expect(behind.length).toBeGreaterThan(1);
    for (const line of behind) for (const p of line) expect(p.x < 0.15 || p.x > 0.85).toBe(true);
  });
});

describe("keeping a turning view level", () => {
  // How far the picture of `b` is turned from that of `a`, about b's middle, in degrees.
  const turn = (a: View, b: View) => {
    const M = viewMatrix(b.yaw, b.pitch, b.roll);
    const F = [M[2], M[5], M[8]], up = pictureUp(a);
    const along = up[0] * F[0] + up[1] * F[1] + up[2] * F[2];
    const w = up.map((c, i) => c - along * F[i]);
    return (Math.atan2(w[0] * M[0] + w[1] * M[3] + w[2] * M[6], -(w[0] * M[1] + w[1] * M[4] + w[2] * M[7])) * 180) / Math.PI;
  };

  it("keeps an upright camera's views unrolled, and gives a view its own roll back", () => {
    const up = pictureUp({ yaw: 0, pitch: 0, roll: 0, fov: 100 });
    for (const [yaw, pitch] of [[70, 30], [-150, -60], [180, 10]]) expect(levelRoll(yaw, pitch, up, 99)).toBeCloseTo(0);
    const aimed = { yaw: 10, pitch: -80, roll: -90, fov: 100 };
    expect(levelRoll(aimed.yaw, aimed.pitch, pictureUp(aimed), 0)).toBeCloseTo(-90);
  });

  it("stops the spin a yaw makes near the camera's pole", () => {
    // The rider of a kitesurf clip, one fifth of a second apart.
    const a = { yaw: 10.63, pitch: -86.35, roll: -90, fov: 100 };
    const b = { yaw: 65.33, pitch: -86.24, roll: -90, fov: 100 };
    expect(Math.abs(turn(a, b))).toBeGreaterThan(45);
    const level = { ...b, roll: levelRoll(b.yaw, b.pitch, pictureUp(a), 0) };
    expect(Math.abs(turn(a, level))).toBeLessThan(0.01);
  });

  it("falls back where the view looks along up itself", () => {
    expect(levelRoll(0, 90, pictureUp({ yaw: 0, pitch: 0, roll: 0, fov: 100 }), 7)).toBe(7);
  });
});

describe("layoutOf", () => {
  it("reads both lenses side by side from a 2:1 frame, the front one alone from a square one", () => {
    expect(layoutOf(1440, 720)).toBe("side_by_side");
    expect(layoutOf(720, 720)).toBe("front_only");
    expect(layoutOf(1920, 1080)).toBeNull();
    expect(layoutOf(0, 0)).toBeNull();
  });
});
