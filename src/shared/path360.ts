// A 360 clip's path: where its view looks over the moment, when the editor
// follows someone through it (src/client/track360.ts) instead of holding one
// aim. Each point is a time in the preview's seconds (the camera file's clock)
// and the yaw, pitch and roll of the view then, in degrees: the roll keeps the
// picture as level as the aim it started from (camera360.ts levelRoll), and
// the clip's own aim keeps the zoom. The 360 service renders along the same
// points (clips[].path), and its renderer eases between them: a monotone
// cubic (scipy's PchipInterpolator) on a 25-a-second grid, smoothed by a
// Gaussian 0.35 s wide, the yaw and the roll each the short way round.
// viewAt does the same, so the editor frames what the render will.

import type { View } from "./camera360";

export interface PathPoint {
  t: number;
  yaw: number;
  pitch: number;
  roll: number;
}

/** Points a second the editor follows someone at. */
export const PATH_RATE = 5;
/** The most points a clip's path keeps: the 360 service's limit for one clip. */
export const MAX_PATH_POINTS = 1500;
/** How far past a render's moment the service takes a path's points, in seconds. */
const PATH_MARGIN = 0.5;
// The renderer's easing (reframe360's eval_keyframes, --smooth-pan 0.35).
const GRID_FPS = 25;
const SMOOTH_SECONDS = 0.35;

/** An angle as the path stores it: tenths of a degree, a yaw or roll within -180 to 180. */
export function pathAngle(deg: number, wrap = false): number {
  const d = wrap ? ((((deg + 180) % 360) + 360) % 360) - 180 : deg;
  return Math.round(d * 10) / 10;
}

/** The points a render of the preview from `start` to `end` is sent: those the service takes for it. */
export function pathFor(path: PathPoint[], moment: { start: number; end: number }): PathPoint[] {
  return path.filter((p) => p.t >= moment.start - PATH_MARGIN && p.t <= moment.end + PATH_MARGIN);
}

/**
 * A short fingerprint of a render's points, kept with the render so the
 * editor can tell a clip followed differently since (shared/render360.ts).
 */
export function pathKey(points: PathPoint[]): string {
  let h = 0x811c9dc5;
  for (const p of points) {
    for (const ch of `${p.t.toFixed(2)},${p.yaw.toFixed(1)},${p.pitch.toFixed(1)},${p.roll.toFixed(1)};`) {
      h ^= ch.charCodeAt(0);
      h = Math.imul(h, 0x01000193);
    }
  }
  return `${points.length}-${(h >>> 0).toString(36)}`;
}

/** A path's points are in time order, each after the one before, and not too many. */
export function pathProblem(points: unknown): string | null {
  if (!Array.isArray(points) || points.length < 2) return "a path needs at least two points";
  if (points.length > MAX_PATH_POINTS) return `a path holds at most ${MAX_PATH_POINTS} points`;
  let last = -Infinity;
  for (const [i, p] of points.entries()) {
    const { t, yaw, pitch, roll } = (p ?? {}) as Record<string, unknown>;
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0) return `point ${i} needs a time in seconds`;
    if (t <= last) return `point ${i} must come after the point before it`;
    if (typeof yaw !== "number" || !(yaw >= -180 && yaw <= 180)) return `point ${i} needs a yaw between -180 and 180`;
    if (typeof pitch !== "number" || !(pitch >= -90 && pitch <= 90)) return `point ${i} needs a pitch between -90 and 90`;
    if (typeof roll !== "number" || !(roll >= -180 && roll <= 180)) return `point ${i} needs a roll between -180 and 180`;
    last = t;
  }
  return null;
}

/** A clip's aim with the path it follows, if any: what every flat view of the clip draws. */
export type Aim = View & { path?: PathPoint[] };

const aims = new WeakMap<PathPoint[], { view: View; aim: Aim }>();

/** The aim of a clip that follows `path`, the same object while neither changes. */
export function withPath(view: View, path: PathPoint[] | undefined): Aim {
  if (!path?.length) return view;
  const had = aims.get(path);
  if (had?.view === view) return had.aim;
  const aim = { ...view, path };
  aims.set(path, { view, aim });
  return aim;
}

type Eased = (t: number) => { yaw: number; pitch: number; roll: number };
const eased = new WeakMap<PathPoint[], Eased>();

/** Where the clip looks `t` seconds into the preview: its aim, turned and rolled along its path when it has one. */
export function viewAt(view: View, path: PathPoint[] | undefined, t: number): View {
  if (!path?.length) return view;
  let at = eased.get(path);
  if (!at) eased.set(path, (at = ease(path)));
  return { ...view, ...at(t) };
}

/** Each angle the short way round from the one before: numpy's unwrap for the yaw (in reframe360), the 360 runner's for the roll. */
function unwrapped(angles: number[]): number[] {
  const out = [angles[0]];
  for (let i = 1; i < angles.length; i++) {
    let d = angles[i] - angles[i - 1];
    if (d > 180) d -= 360 * Math.ceil((d - 180) / 360);
    else if (d < -180) d += 360 * Math.ceil((-180 - d) / 360);
    out.push(out[i - 1] + d);
  }
  return out;
}

/** reframe360's eval_keyframes for the yaw, pitch and roll, with smoothing on. */
function ease(path: PathPoint[]): Eased {
  const kt = path.map((p) => p.t);
  const series = [unwrapped(path.map((p) => p.yaw)), path.map((p) => p.pitch), unwrapped(path.map((p) => p.roll))];
  const at = (vals: number[]) => ({ yaw: vals[0], pitch: vals[1], roll: vals[2] });
  const t0 = kt[0], t1 = kt[kt.length - 1];
  if (kt.length === 1) return () => at(series.map((s) => s[0]));
  if (kt.length === 2) {
    return (t) => {
      const u = Math.min(1, Math.max(0, (t - t0) / Math.max(t1 - t0, 1e-6)));
      const s = u * u * u * (u * (6 * u - 15) + 10);
      return at(series.map((v) => v[0] + (v[1] - v[0]) * s));
    };
  }
  const n = Math.max(2, Math.round((t1 - t0) * GRID_FPS) + 1);
  const grid = Array.from({ length: n }, (_, i) => t0 + ((t1 - t0) * i) / (n - 1));
  const dense = series.map((ys) => gaussian(pchip(kt, ys, grid), Math.max(0.5, SMOOTH_SECONDS * GRID_FPS)));
  return (t) => {
    const c = Math.min(t1, Math.max(t0, t));
    // np.interp on the grid
    const x = ((c - t0) / (t1 - t0)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x)), f = x - i;
    return at(dense.map((d) => d[i] + (d[i + 1] - d[i]) * f));
  };
}

/** scipy's PchipInterpolator(x, y)(at), for three points or more. */
function pchip(x: number[], y: number[], at: number[]): number[] {
  const k = x.length - 1;
  const h = x.slice(1).map((v, i) => v - x[i]);
  const m = y.slice(1).map((v, i) => (v - y[i]) / h[i]);
  const d = new Array<number>(x.length).fill(0);
  for (let i = 1; i < k; i++) {
    if (Math.sign(m[i]) !== Math.sign(m[i - 1]) || m[i] === 0 || m[i - 1] === 0) continue;
    const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
    d[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
  }
  const edge = (h0: number, h1: number, m0: number, m1: number) => {
    let e = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1);
    if (Math.sign(e) !== Math.sign(m0)) e = 0;
    else if (Math.sign(m0) !== Math.sign(m1) && Math.abs(e) > 3 * Math.abs(m0)) e = 3 * m0;
    return e;
  };
  d[0] = edge(h[0], h[1], m[0], m[1]);
  d[k] = edge(h[k - 1], h[k - 2], m[k - 1], m[k - 2]);
  let i = 0;
  return at.map((t) => {
    while (i < k - 1 && t > x[i + 1]) i++;
    const s = (t - x[i]) / h[i], s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * y[i] + (s3 - 2 * s2 + s) * h[i] * d[i] + (-2 * s3 + 3 * s2) * y[i + 1] + (s3 - s2) * h[i] * d[i + 1];
  });
}

/** scipy's gaussian_filter1d(values, sigma, mode="nearest"), truncated at 4 sigma. */
function gaussian(values: number[], sigma: number): number[] {
  const radius = Math.floor(4 * sigma + 0.5);
  const weights = Array.from({ length: 2 * radius + 1 }, (_, j) => Math.exp(-0.5 * ((j - radius) / sigma) ** 2));
  const sum = weights.reduce((a, b) => a + b, 0);
  const last = values.length - 1;
  return values.map((_, i) => {
    let acc = 0;
    for (let j = -radius; j <= radius; j++) acc += weights[j + radius] * values[Math.min(last, Math.max(0, i + j))];
    return acc / sum;
  });
}
