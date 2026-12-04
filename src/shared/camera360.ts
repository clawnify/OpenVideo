// Where a direction around an Insta360 camera shows on its preview file (the
// small .lrv it records beside each .insv), so a person can aim a flat view on
// the preview and have the 360 service render that view from the original.
//
// Directions are in the camera's own frame, as the service and reframe360 use
// it: x right, y down, z out of the front lens. A view is a yaw about y, then a
// pitch about x (up is positive), then a roll about the view's own axis, all in
// degrees; its fov is the horizontal angle. The view stays fixed to the camera,
// as the service renders it: a camera on a kite line keeps the rider in frame.

export type Vec = [number, number, number];
export type View = { yaw: number; pitch: number; roll: number; fov: number };
/** A spot on one lens's picture: 0 to 1 across and down. */
export type Spot = { lens: 0 | 1; x: number; y: number };
/**
 * How a preview frame holds the lenses: both side by side, or only the front
 * one, when the video host kept the first of two video tracks. Side by side,
 * the camera puts the back lens on the left and the front lens on the right:
 * the original's tracks are the other way round (front first), so a preview
 * read the original's way aims every render at the opposite side.
 */
export type Layout = "side_by_side" | "front_only";
/** Pixels as a canvas holds them: RGBA, row by row. */
export type Pixels = { data: Uint8ClampedArray; width: number; height: number };

type Lens = { xi: number; f: [number, number]; c: [number, number]; k: number[]; p: number[]; s: number[]; R: number[][] };

// reframe360's lens model (MEI with radial, tangential and thin-prism terms), with
// one X-series camera's factory calibration, read from its .insv, in units of the
// lens picture's size. Another camera of the model differs by a fraction of a
// degree, a pixel or two on a preview. The render reads each file's own.
const LENSES: [Lens, Lens] = [
  {
    xi: 2.45543, f: [0.9374817708, 0.9374817708], c: [0.4984439566, 0.5006869835],
    k: [1.2890377, -0.92469311, 1.56868017, 12.93350506], p: [-0.00043559, -0.00077854],
    s: [-0.01171218, 0.00988549, 0.0015376, 0.00026035],
    R: [[0.99998, 0.00569, 0.00061], [-0.00569, 0.99998, -0.00312], [-0.00063, 0.00312, 0.99999]],
  },
  {
    xi: 2.45543, f: [0.9403046875, 0.9403046875], c: [0.4999354339, 0.4999560950],
    k: [1.31453395, -1.48514056, 6.12383699, 0.43601915], p: [0.00054268, -0.0008064],
    s: [-0.00613657, 0.00880032, -0.00042957, 0.00029626],
    R: [[-0.99991, -0.01347, 0.0004], [-0.01347, 0.9999, -0.00295], [-0.00036, -0.00295, -1.0]],
  },
];

const RAD = Math.PI / 180;
// Past these, reframe360 counts a point as off the lens.
const MAX_THETA = 101;
const MAX_RADIUS = 0.486;

/** The lens model above, for drawing the same rays on the graphics card (src/client/view360.ts). */
export const LENS_MODEL = { lenses: LENSES, maxTheta: MAX_THETA, maxRadius: MAX_RADIUS } as const;

/** The view's rotation, rows first: scipy's Rotation.from_euler("YXZ", [yaw, pitch, roll]). */
export function viewMatrix(yaw: number, pitch: number, roll: number): number[] {
  const cy = Math.cos(yaw * RAD), sy = Math.sin(yaw * RAD);
  const cp = Math.cos(pitch * RAD), sp = Math.sin(pitch * RAD);
  const cr = Math.cos(roll * RAD), sr = Math.sin(roll * RAD);
  return [
    cy * cr + sy * sp * sr, -cy * sr + sy * sp * cr, sy * cp,
    cp * sr, cp * cr, -sp,
    -sy * cr + cy * sp * sr, sy * sr + cy * sp * cr, cy * cp,
  ];
}

/** The direction a view with this yaw and pitch looks along. */
export function direction(yaw: number, pitch: number): Vec {
  const cp = Math.cos(pitch * RAD);
  return [cp * Math.sin(yaw * RAD), -Math.sin(pitch * RAD), cp * Math.cos(yaw * RAD)];
}

/** The yaw and pitch that look along `d`. */
export function angles(d: Vec): { yaw: number; pitch: number } {
  const n = Math.hypot(d[0], d[1], d[2]) || 1;
  return { yaw: Math.atan2(d[0], d[2]) / RAD, pitch: Math.asin(Math.max(-1, Math.min(1, -d[1] / n))) / RAD };
}

/** Which way is up in a view's picture, as a direction around the camera. */
export function pictureUp(v: View): Vec {
  const M = viewMatrix(v.yaw, v.pitch, v.roll);
  return [-M[1], -M[4], -M[7]];
}

/**
 * The roll at which a view along `yaw` and `pitch` shows `up` straight up its
 * picture. Turning a view by its yaw and pitch alone spins the picture near
 * the camera's poles (on a kitesurf clip, 17° every fifth of a second), so a
 * view that follows someone keeps, at each point, the roll that holds the up
 * of the picture it started from. `fallback` where it looks along `up` itself.
 */
export function levelRoll(yaw: number, pitch: number, up: Vec, fallback: number): number {
  const M = viewMatrix(yaw, pitch, 0);
  const along = up[0] * M[2] + up[1] * M[5] + up[2] * M[8];
  const w = [up[0] - along * M[2], up[1] - along * M[5], up[2] - along * M[8]];
  const x = w[0] * M[0] + w[1] * M[3] + w[2] * M[6];
  const y = -(w[0] * M[1] + w[1] * M[4] + w[2] * M[7]);
  return Math.hypot(x, y) < 1e-6 ? fallback : Math.atan2(x, y) / RAD;
}

/** Where `d` shows: on the lens that sees it nearest its centre, or null if neither does. */
export function onLens(d: Vec): Spot | null {
  let best: Spot | null = null;
  let bestTheta = Infinity;
  for (const i of [0, 1] as const) {
    const L = LENSES[i];
    // Into the lens's frame: R transposed times d.
    let X = L.R[0][0] * d[0] + L.R[1][0] * d[1] + L.R[2][0] * d[2];
    let Y = L.R[0][1] * d[0] + L.R[1][1] * d[1] + L.R[2][1] * d[2];
    let Z = L.R[0][2] * d[0] + L.R[1][2] * d[1] + L.R[2][2] * d[2];
    const n = Math.hypot(X, Y, Z) || 1e-10;
    X /= n; Y /= n; Z /= n;
    const theta = Math.acos(Math.max(-1, Math.min(1, Z))) / RAD;
    const denom = Z + L.xi;
    if (denom <= 1e-5 || theta >= MAX_THETA || theta >= bestTheta) continue;
    const x = X / denom, y = Y / denom;
    const r2 = x * x + y * y, r4 = r2 * r2;
    const [k1, k2, k3, k4] = L.k, [p1, p2] = L.p, [s1, s2, s3, s4] = L.s;
    const radial = 1 + k1 * r2 + k2 * r4 + k3 * r2 * r4 + k4 * r4 * r4;
    const xd = x * radial + 2 * p1 * x * y + p2 * (r2 + 2 * x * x) + s1 * r2 + s2 * r4;
    const yd = y * radial + p1 * (r2 + 2 * y * y) + p2 * x * y + s3 * r2 + s4 * r4;
    const u = L.f[0] * xd + L.c[0], v = L.f[1] * yd + L.c[1];
    if (u < 0 || u >= 1 || v < 0 || v >= 1 || Math.hypot(u - L.c[0], v - L.c[1]) >= MAX_RADIUS) continue;
    best = { lens: i, x: u, y: v };
    bestTheta = theta;
  }
  return best;
}

/** How a preview frame of this size holds the lenses; null if it isn't a 360 preview. */
export function layoutOf(width: number, height: number): Layout | null {
  if (!(width > 0 && height > 0)) return null;
  const ratio = width / height;
  if (Math.abs(ratio - 2) < 0.1) return "side_by_side";
  if (Math.abs(ratio - 1) < 0.05) return "front_only";
  return null;
}

/** Where a spot on a lens is on the whole frame (0 to 1), or null if the frame doesn't show that lens. */
export function framePoint(layout: Layout, spot: Spot): { x: number; y: number } | null {
  if (layout === "front_only") return spot.lens === 0 ? { x: spot.x, y: spot.y } : null;
  return { x: (1 - spot.lens + spot.x) / 2, y: spot.y };
}

function sample(src: Pixels, layout: Layout, d: Vec, out: Uint8ClampedArray, at: number) {
  const spot = onLens(d);
  const p = spot && framePoint(layout, spot);
  if (!p) {
    out[at] = out[at + 1] = out[at + 2] = 24;
    out[at + 3] = 255;
    return;
  }
  const from = (Math.min(src.height - 1, Math.floor(p.y * src.height)) * src.width + Math.min(src.width - 1, Math.floor(p.x * src.width))) * 4;
  out[at] = src.data[from];
  out[at + 1] = src.data[from + 1];
  out[at + 2] = src.data[from + 2];
  out[at + 3] = 255;
}

/**
 * The flat picture `view` frames, drawn from a preview frame into `out`.
 * Rays as reframe360 casts them, so the preview frames what the render will.
 * What neither lens of the preview shows is dark.
 */
export function drawView(src: Pixels, layout: Layout, view: View, out: Pixels) {
  const M = viewMatrix(view.yaw, view.pitch, view.roll);
  const f = out.width / 2 / Math.tan((view.fov * RAD) / 2);
  const d: Vec = [0, 0, 0];
  for (let j = 0; j < out.height; j++) {
    const v = j - (out.height - 1) / 2;
    for (let i = 0; i < out.width; i++) {
      const u = i - (out.width - 1) / 2;
      d[0] = M[0] * u + M[1] * v + M[2] * f;
      d[1] = M[3] * u + M[4] * v + M[5] * f;
      d[2] = M[6] * u + M[7] * v + M[8] * f;
      sample(src, layout, d, out.data, (j * out.width + i) * 4);
    }
  }
}

/** The whole sphere around the camera as a panorama (yaw across from -180, pitch down from 90), for aiming. */
export function drawPanorama(src: Pixels, layout: Layout, out: Pixels) {
  for (let j = 0; j < out.height; j++) {
    const pitch = 90 - ((j + 0.5) / out.height) * 180;
    for (let i = 0; i < out.width; i++) {
      sample(src, layout, direction(((i + 0.5) / out.width) * 360 - 180, pitch), out.data, (j * out.width + i) * 4);
    }
  }
}

/** The yaw and pitch at a spot on the panorama (0 to 1 across and down). */
export function panoramaAngles(x: number, y: number): { yaw: number; pitch: number } {
  return { yaw: Math.max(0, Math.min(1, x)) * 360 - 180, pitch: 90 - Math.max(0, Math.min(1, y)) * 180 };
}

/**
 * The yaw and pitch at a spot on a flat view (0 to 1 across and down), whose
 * width over height is `aspect`: where the view turns to centre that spot.
 */
export function viewAngles(view: View, aspect: number, x: number, y: number): { yaw: number; pitch: number } {
  const M = viewMatrix(view.yaw, view.pitch, view.roll);
  const f = 0.5 / Math.tan((view.fov * RAD) / 2);
  const u = x - 0.5, v = (y - 0.5) / aspect;
  return angles([M[0] * u + M[1] * v + M[2] * f, M[3] * u + M[4] * v + M[5] * f, M[6] * u + M[7] * v + M[8] * f]);
}

/**
 * Where a direction around the camera shows on a flat view (0 to 1 across and
 * down, past 0 or 1 when off its edge), whose width over height is `aspect`;
 * null when it is behind the view. viewAngles the other way round.
 */
export function viewSpot(view: View, aspect: number, d: Vec): { x: number; y: number } | null {
  const M = viewMatrix(view.yaw, view.pitch, view.roll);
  const f = 0.5 / Math.tan((view.fov * RAD) / 2);
  // The matrix's columns are the view's right, down and forward.
  const u = M[0] * d[0] + M[3] * d[1] + M[6] * d[2];
  const v = M[1] * d[0] + M[4] * d[1] + M[7] * d[2];
  const w = M[2] * d[0] + M[5] * d[1] + M[8] * d[2];
  if (w <= 1e-6) return null;
  return { x: 0.5 + (f * u) / w, y: 0.5 + ((f * v) / w) * aspect };
}

/**
 * A flat view's edge drawn on the panorama, as lines of points (0 to 1 across
 * and down). A line breaks where the edge crosses behind the camera and
 * comes in on the panorama's other side.
 */
export function frameOutline(view: View, aspect: number, perSide = 16): { x: number; y: number }[][] {
  const border: [number, number][] = [];
  for (let i = 0; i < perSide; i++) border.push([i / perSide, 0]);
  for (let i = 0; i < perSide; i++) border.push([1, i / perSide]);
  for (let i = 0; i < perSide; i++) border.push([1 - i / perSide, 1]);
  for (let i = 0; i <= perSide; i++) border.push([0, 1 - i / perSide]);
  const lines: { x: number; y: number }[][] = [[]];
  for (const [bx, by] of border) {
    const { yaw, pitch } = viewAngles(view, aspect, bx, by);
    const p = { x: (yaw + 180) / 360, y: (90 - pitch) / 180 };
    const line = lines[lines.length - 1];
    const last = line[line.length - 1];
    if (last && Math.abs(p.x - last.x) > 0.5) lines.push([p]);
    else line.push(p);
  }
  return lines.filter((l) => l.length > 1);
}
