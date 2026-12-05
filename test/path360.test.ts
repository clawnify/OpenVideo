import { describe, expect, it } from "vitest";
import { pathFor, pathKey, pathProblem, viewAt, type PathPoint } from "../src/shared/path360";

// A rider circling past the back of the camera, the yaw crossing from -180 to
// 180, then held still; the roll that keeps the picture level turns with them
// and crosses too. The expected views come from reframe360's own
// eval_keyframes (core.py at b49f181) with --smooth-pan 0.35 at 25 fps, after
// the 360 runner has unwrapped the rolls (it unwraps the yaw itself).
const PATH: PathPoint[] = [
  {"t":230.0,"yaw":-150.0,"pitch":-78.0,"roll":-120.0},
  {"t":230.2,"yaw":-151.5,"pitch":-77.1,"roll":-122.5},
  {"t":230.4,"yaw":-153.0,"pitch":-76.3,"roll":-125.0},
  {"t":230.6,"yaw":-154.5,"pitch":-75.5,"roll":-127.5},
  {"t":230.8,"yaw":-156.0,"pitch":-74.8,"roll":-130.0},
  {"t":231.0,"yaw":-157.5,"pitch":-74.1,"roll":-132.5},
  {"t":231.2,"yaw":-159.0,"pitch":-73.5,"roll":-135.0},
  {"t":231.4,"yaw":-160.5,"pitch":-73.0,"roll":-137.5},
  {"t":231.6,"yaw":-162.0,"pitch":-72.5,"roll":-140.0},
  {"t":231.8,"yaw":-163.5,"pitch":-72.2,"roll":-142.5},
  {"t":232.0,"yaw":-165.0,"pitch":-72.1,"roll":-145.0},
  {"t":232.2,"yaw":-166.5,"pitch":-72.0,"roll":-147.5},
  {"t":232.4,"yaw":-168.0,"pitch":-72.1,"roll":-150.0},
  {"t":232.6,"yaw":-169.5,"pitch":-72.2,"roll":-152.5},
  {"t":232.8,"yaw":-171.0,"pitch":-72.5,"roll":-155.0},
  {"t":233.0,"yaw":-172.5,"pitch":-73.0,"roll":-157.5},
  {"t":233.2,"yaw":-174.0,"pitch":-73.5,"roll":-160.0},
  {"t":233.4,"yaw":-175.5,"pitch":-74.1,"roll":-162.5},
  {"t":233.6,"yaw":-177.0,"pitch":-74.8,"roll":-165.0},
  {"t":233.8,"yaw":-178.5,"pitch":-75.5,"roll":-167.5},
  {"t":234.0,"yaw":-180.0,"pitch":-76.3,"roll":-170.0},
  {"t":234.2,"yaw":178.5,"pitch":-77.2,"roll":-172.5},
  {"t":234.4,"yaw":177.0,"pitch":-78.0,"roll":-175.0},
  {"t":234.6,"yaw":175.5,"pitch":-78.9,"roll":-177.5},
  {"t":234.8,"yaw":174.0,"pitch":-79.7,"roll":-180.0},
  {"t":235.0,"yaw":172.5,"pitch":-80.5,"roll":177.5},
  {"t":235.2,"yaw":170.5,"pitch":-81.3,"roll":175.0},
  {"t":235.4,"yaw":168.5,"pitch":-81.9,"roll":172.5},
  {"t":235.6,"yaw":166.5,"pitch":-82.5,"roll":170.0},
  {"t":235.8,"yaw":164.5,"pitch":-83.1,"roll":167.5},
  {"t":236.0,"yaw":162.5,"pitch":-83.5,"roll":165.0},
  {"t":236.2,"yaw":160.5,"pitch":-83.8,"roll":162.5},
  {"t":236.4,"yaw":158.5,"pitch":-83.9,"roll":160.0},
  {"t":236.6,"yaw":156.5,"pitch":-84.0,"roll":157.5},
  {"t":236.8,"yaw":154.5,"pitch":-83.9,"roll":155.0},
  {"t":237.0,"yaw":152.5,"pitch":-83.8,"roll":152.5},
  {"t":237.2,"yaw":150.5,"pitch":-83.5,"roll":150.0},
  {"t":237.4,"yaw":148.5,"pitch":-83.0,"roll":147.5},
  {"t":237.6,"yaw":146.5,"pitch":-82.5,"roll":145.0},
  {"t":237.8,"yaw":144.5,"pitch":-81.9,"roll":142.5},
  {"t":238.0,"yaw":142.5,"pitch":-81.2,"roll":140.0},
  {"t":238.2,"yaw":142.5,"pitch":-80.5,"roll":140.0},
  {"t":238.4,"yaw":142.5,"pitch":-79.7,"roll":140.0},
  {"t":238.6,"yaw":142.5,"pitch":-78.8,"roll":140.0},
  {"t":238.8,"yaw":142.5,"pitch":-78.0,"roll":140.0},
  {"t":239.0,"yaw":142.5,"pitch":-77.1,"roll":140.0},
  {"t":239.2,"yaw":142.5,"pitch":-76.3,"roll":140.0},
  {"t":239.4,"yaw":142.5,"pitch":-75.5,"roll":140.0},
  {"t":239.6,"yaw":142.5,"pitch":-74.7,"roll":140.0},
  {"t":239.8,"yaw":142.5,"pitch":-74.1,"roll":140.0},
  {"t":240.0,"yaw":142.5,"pitch":-73.5,"roll":140.0},
  {"t":240.2,"yaw":142.5,"pitch":-72.9,"roll":140.0},
  {"t":240.4,"yaw":142.5,"pitch":-72.5,"roll":140.0},
  {"t":240.6,"yaw":142.5,"pitch":-72.2,"roll":140.0},
  {"t":240.8,"yaw":142.5,"pitch":-72.1,"roll":140.0},
  {"t":241.0,"yaw":142.5,"pitch":-72.0,"roll":140.0},
  {"t":241.2,"yaw":142.5,"pitch":-72.1,"roll":140.0},
  {"t":241.4,"yaw":142.5,"pitch":-72.2,"roll":140.0},
  {"t":241.6,"yaw":142.5,"pitch":-72.6,"roll":140.0},
  {"t":241.8,"yaw":142.5,"pitch":-73.0,"roll":140.0},
  {"t":242.0,"yaw":142.5,"pitch":-73.5,"roll":140.0},
];
const RENDERED = [[229.5, -151.0459, -77.4036, -121.7431], [230.0, -151.0459, -77.4036, -121.7431], [230.07, -151.3305, -77.2457, -122.2175], [231.3, -159.75, -73.3612, -136.25], [234.9, -186.9799, -80.0507, -181.25], [235.0, -187.8398, -80.4325, -182.5], [236.21, -199.6, -83.6039, -197.625], [238.0, -216.1408, -81.1224, -218.301], [240.0, -217.5, -73.5939, -220.0], [241.5, -217.5, -72.5361, -220.0]];
const TWO = [[9.0, 170.0, -10.0, -175.0], [10.5, 172.0703, -7.9297, -177.0703], [11.0, 180.0, 0.0, -185.0], [11.7, 189.4678, 9.4678, -194.4678], [13.0, 190.0, 10.0, -195.0]];
const VIEW = { yaw: 0, pitch: 0, roll: -90, fov: 100 };

describe("a clip's path", () => {
  it("eases along its points as the renderer does", () => {
    for (const [t, yaw, pitch, roll] of RENDERED) {
      const v = viewAt(VIEW, PATH, t);
      expect(v.yaw).toBeCloseTo(yaw, 3);
      expect(v.pitch).toBeCloseTo(pitch, 3);
      expect(v.roll).toBeCloseTo(roll, 3);
      expect(v.fov).toBe(100);
    }
  });

  it("eases between two points with the renderer's smootherstep, the short way round", () => {
    const two: PathPoint[] = [{ t: 10, yaw: 170, pitch: -10, roll: -175 }, { t: 12, yaw: -170, pitch: 10, roll: 165 }];
    for (const [t, yaw, pitch, roll] of TWO) {
      const v = viewAt(VIEW, two, t);
      expect(v.yaw).toBeCloseTo(yaw, 3);
      expect(v.pitch).toBeCloseTo(pitch, 3);
      expect(v.roll).toBeCloseTo(roll, 3);
    }
  });

  it("keeps the clip's aim without a path", () => {
    expect(viewAt(VIEW, undefined, 3)).toBe(VIEW);
    expect(viewAt(VIEW, [], 3)).toBe(VIEW);
  });

  it("sends a render the points the service takes for its moment", () => {
    const sent = pathFor(PATH, { start: 231, end: 233 });
    expect(sent[0].t).toBe(230.6);
    expect(sent[sent.length - 1].t).toBe(233.4);
  });

  it("fingerprints the points, so a path followed again shows", () => {
    const sent = pathFor(PATH, { start: 231, end: 233 });
    expect(pathKey(sent)).toBe(pathKey(sent.map((p) => ({ ...p }))));
    expect(pathKey(sent)).not.toBe(pathKey(sent.map((p, i) => (i === 3 ? { ...p, yaw: p.yaw + 0.1 } : p))));
    expect(pathKey(sent)).not.toBe(pathKey(sent.map((p, i) => (i === 3 ? { ...p, roll: p.roll + 0.1 } : p))));
  });

  it("names what's wrong with a path", () => {
    expect(pathProblem(PATH)).toBeNull();
    expect(pathProblem([PATH[0]])).toMatch(/two points/);
    expect(pathProblem([PATH[1], PATH[0]])).toMatch(/point 1 must come after/);
    expect(pathProblem([PATH[0], { ...PATH[1], yaw: 200 }])).toMatch(/yaw/);
    expect(pathProblem([PATH[0], { ...PATH[1], pitch: -91 }])).toMatch(/pitch/);
    expect(pathProblem([PATH[0], { ...PATH[1], roll: 181 }])).toMatch(/roll/);
  });
});
