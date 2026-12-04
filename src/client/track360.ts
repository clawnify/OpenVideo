// Following someone through a 360 clip, in the browser. A person picks who to
// follow with a click; the editor then steps through the moment five times a
// second, draws a 100° view on the current aim through the lens model
// (view360.ts), asks a detector what is in it, and moves the aim 70% of the way
// onto the one of the same kind nearest the middle. Each look is rolled to
// keep the picture as level as the view they were picked on (camera360.ts
// levelRoll): yaw alone spins the picture near the camera's poles, where a
// camera on a pole sees its rider. The aims become the clip's path
// (shared/path360.ts), which the editor plays and the render follows.
//
// The detector is RF-DETR Nano (Apache 2.0), 4-bit, run by ONNX Runtime Web on
// the graphics card, or on the processor where the browser has no WebGPU,
// about 40 times slower. On a test clip it found the rider in 99 of 100 looks,
// at about 30 ms a look on a laptop's graphics card. Both files come from this
// app's own address (server/track360.ts).

import { direction, levelRoll, pictureUp, viewAngles, type Layout, type Vec, type View } from "../shared/camera360";
import { PATH_RATE, pathAngle, type PathPoint } from "../shared/path360";
import { TRACK_FILES } from "../shared/track-files";
import { glPainter, type Painter } from "./view360";

/** What the detector can name, by its class number (the COCO set it was trained on). */
const NAMES = ["", "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light", "fire hydrant", "", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "", "backpack", "umbrella", "", "", "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard", "tennis racket", "bottle", "", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch", "potted plant", "bed", "", "dining table", "", "", "toilet", "", "tv", "laptop", "mouse", "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "", "book", "clock", "vase", "scissors", "teddy bear", "hair drier", "toothbrush"];

/** "the person", "the kite": what is being followed, in a sentence. */
export const kindName = (kind: number) => `the ${NAMES[kind] || "subject"}`;

// The detector's input, and the view it looks through: degrees across.
const SIZE = 384;
const FOV = 100;
// A detection counts from this score: sigmoid(logit) >= 0.35.
const MIN_LOGIT = Math.log(0.35 / 0.65);
// How far the aim moves onto them at each look: steady through a missed or doubled detection.
const STEP = 0.7;
// A click picks what is within this share of the view of it (25° at 100°).
const PICK_REACH = 0.25;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

// What this file uses of ONNX Runtime Web, loaded from the app's address at run time.
type Tensor = { data: Float32Array };
interface Ort {
  Tensor: new (type: "float32", data: Float32Array, dims: number[]) => unknown;
  InferenceSession: {
    create(model: Uint8Array, options: { executionProviders: string[]; graphOptimizationLevel: "all"; logSeverityLevel: number }): Promise<{
      run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>>;
    }>;
  };
}

/** A box the detector drew, as its four corners around the camera, so any view can show it (camera360 viewSpot). */
export type Box = [Vec, Vec, Vec, Vec];

/** Something the detector saw, as a box on its view: centre and size, 0 to 1. */
export interface Seen {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: number;
}

export interface Follower {
  /** On the graphics card, or on the processor without one. */
  runsOn: "card" | "processor";
  /** What the detector sees in a 100° view on `aim`, in the video's current frame. */
  look(video: HTMLVideoElement, layout: Layout, aim: View): Promise<Seen[]>;
}

let loading: Promise<Follower> | null = null;

/** The detector, loaded once a page: 54 MB the first time, then from the browser's cache. */
export function loadFollower(): Promise<Follower> {
  loading ??= load().catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

async function load(): Promise<Follower> {
  const onCard = () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    try {
      return glPainter(canvas);
    } catch {
      return null;
    }
  };
  const first = onCard();
  if (!first?.read) throw new Error("This browser can't draw the 360 view on the graphics card, which following needs.");
  let draw: Painter = first;
  const runtime = new URL(TRACK_FILES.runtime, location.href);
  // The bundle carries its own loader and finds its .wasm beside itself.
  const ort = (await import(/* @vite-ignore */ runtime.href)) as Ort;
  const res = await fetch(TRACK_FILES.model);
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { detail?: string }).detail ?? "The detector couldn't be loaded.");
  const model = new Uint8Array(await res.arrayBuffer());
  // Errors only: the runtime otherwise warns, as console errors, about steps it runs on the processor by design.
  const options = { graphOptimizationLevel: "all" as const, logSeverityLevel: 3 };
  let runsOn: Follower["runsOn"] = "card";
  let session: Awaited<ReturnType<Ort["InferenceSession"]["create"]>>;
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    if (!gpu || !(await gpu.requestAdapter())) throw new Error("no WebGPU");
    session = await ort.InferenceSession.create(model, { ...options, executionProviders: ["webgpu"] });
  } catch {
    runsOn = "processor";
    session = await ort.InferenceSession.create(model, { ...options, executionProviders: ["wasm"] });
  }
  const input = new Float32Array(3 * SIZE * SIZE);
  return {
    runsOn,
    async look(video, layout, aim) {
      // A context the card took back stays lost, and reads as black: a new canvas for it.
      if (draw.lost?.()) {
        const next = onCard();
        if (!next?.read) throw new Error("The graphics card stopped drawing the 360 view, which following needs. Reload the page and try again.");
        draw = next;
      }
      if (!draw.draw(video, layout, { ...aim, fov: FOV })) throw new Error("This video's frames can't be read here, so it can't be followed.");
      const px = draw.read!();
      // Rows come bottom first; the detector wants them top first, each colour apart, normalised as it was trained.
      for (let r = 0; r < SIZE; r++) {
        const from = (SIZE - 1 - r) * SIZE * 4;
        for (let c = 0; c < SIZE; c++) {
          const i = r * SIZE + c, p = from + c * 4;
          for (let ch = 0; ch < 3; ch++) input[ch * SIZE * SIZE + i] = (px[p + ch] / 255 - MEAN[ch]) / STD[ch];
        }
      }
      const out = await session.run({ pixel_values: new ort.Tensor("float32", input, [1, 3, SIZE, SIZE]) });
      const logits = out.logits.data, boxes = out.pred_boxes.data;
      const queries = boxes.length / 4, classes = logits.length / queries;
      const seen: Seen[] = [];
      for (let q = 0; q < queries; q++) {
        for (let k = 1; k < classes; k++) {
          if (logits[q * classes + k] >= MIN_LOGIT) seen.push({ x: boxes[q * 4], y: boxes[q * 4 + 1], w: boxes[q * 4 + 2], h: boxes[q * 4 + 3], kind: k });
        }
      }
      return seen;
    },
  };
}

const nearestMiddle = (seen: Seen[]) => {
  let best: Seen | null = null, d = Infinity;
  for (const s of seen) {
    const e = Math.hypot(s.x - 0.5, s.y - 0.5);
    if (e < d) (best = s), (d = e);
  }
  return best ? { seen: best, off: d } : null;
};

/** Move the video to `t` and wait for that frame. */
function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      stop();
      resolve();
    };
    const fail = () => {
      stop();
      reject(new Error("The video stopped loading, so following stopped."));
    };
    const timer = setTimeout(fail, 20_000);
    const stop = () => {
      clearTimeout(timer);
      v.removeEventListener("seeked", done);
      v.removeEventListener("error", fail);
    };
    v.addEventListener("seeked", done);
    v.addEventListener("error", fail);
    v.currentTime = t;
  });
}

/**
 * What a click on the view at (x, y), 0 to 1 across and down, picks: the
 * detection under it (the smallest, so a rider rather than the board), else
 * the nearest within reach, and the aim that centres it. Null when nothing the
 * detector knows is there.
 */
export async function pickAt(
  follower: Follower,
  video: HTMLVideoElement,
  layout: Layout,
  view: View,
  aspect: number,
  x: number,
  y: number,
): Promise<{ point: PathPoint; kind: number; up: Vec; box: Box } | null> {
  // Looked at with the click in the middle, so "under it" is the middle, and
  // as level as the view clicked on: following keeps that up.
  const up = pictureUp(view);
  const aim = levelled(viewAngles(view, aspect, x, y), up, view.roll);
  const seen = await follower.look(video, layout, aim);
  const under = seen.filter((s) => Math.abs(s.x - 0.5) <= s.w / 2 && Math.abs(s.y - 0.5) <= s.h / 2).sort((a, b) => a.w * a.h - b.w * b.h)[0];
  const near = nearestMiddle(seen);
  const chosen = under ?? (near && near.off <= PICK_REACH ? near.seen : null);
  if (!chosen) return null;
  return { point: pointOf(Math.round(video.currentTime * 1000) / 1000, levelled(viewAngles(aim, 1, chosen.x, chosen.y), up, aim.roll)), kind: chosen.kind, up, box: boxOf(aim, chosen) };
}

/** The corners of what was seen on a look along `aim`, around the camera. */
const boxOf = (aim: View, s: Seen): Box =>
  ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([a, b]) => {
    const at = viewAngles(aim, 1, s.x + (a * s.w) / 2, s.y + (b * s.h) / 2);
    return direction(at.yaw, at.pitch);
  }) as Box;

/** A look along `at`, rolled to show `up` up, at the detector's width. */
const levelled = (at: { yaw: number; pitch: number }, up: Vec, roll: number): View => ({ ...at, roll: levelRoll(at.yaw, at.pitch, up, roll), fov: FOV });

const pointOf = (t: number, v: View): PathPoint => ({ t, yaw: pathAngle(v.yaw, true), pitch: pathAngle(v.pitch), roll: pathAngle(v.roll, true) });

/**
 * Follow what was picked at `from` (a point of the path) to `to`, forwards or
 * backwards, five looks a second. Each look draws the video's frame there, so
 * the video is moved and left paused. Returns the points after `from` in the
 * order looked, and the times they weren't seen (the aim held still there).
 */
export async function follow(o: {
  follower: Follower;
  video: HTMLVideoElement;
  layout: Layout;
  /** Up in the picture they were picked on, which every look keeps up (pickAt). */
  up: Vec;
  from: PathPoint;
  to: number;
  kind: number;
  signal: AbortSignal;
  /** Each point as it is found, and their box there, null when they weren't seen. */
  onLook?: (point: PathPoint, box: Box | null) => void;
}): Promise<{ points: PathPoint[]; missed: number[]; boxes: { t: number; box: Box }[] }> {
  const step = (o.to >= o.from.t ? 1 : -1) / PATH_RATE;
  const looks = Math.floor(Math.abs(o.to - o.from.t) * PATH_RATE + 1e-6);
  let aim: View = { yaw: o.from.yaw, pitch: o.from.pitch, roll: o.from.roll, fov: FOV };
  const points: PathPoint[] = [], missed: number[] = [], boxes: { t: number; box: Box }[] = [];
  o.video.pause();
  for (let n = 1; n <= looks; n++) {
    if (o.signal.aborted) throw new DOMException("Stopped", "AbortError");
    const t = Math.round((o.from.t + n * step) * 1000) / 1000;
    await seek(o.video, t);
    const found = nearestMiddle((await o.follower.look(o.video, o.layout, aim)).filter((s) => s.kind === o.kind));
    const box = found ? boxOf(aim, found.seen) : null;
    if (found) aim = levelled(viewAngles(aim, 1, 0.5 + STEP * (found.seen.x - 0.5), 0.5 + STEP * (found.seen.y - 0.5)), o.up, aim.roll);
    else missed.push(t);
    const point = pointOf(t, aim);
    points.push(point);
    if (box) boxes.push({ t, box });
    o.onLook?.(point, box);
  }
  return { points, missed, boxes };
}

/** Stretches of a second or more they weren't seen in, from the missed times. */
export function lostStretches(missed: number[]): { from: number; to: number }[] {
  const sorted = [...missed].sort((a, b) => a - b);
  const out: { from: number; to: number }[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last && t - last.to <= 1.5 / PATH_RATE) last.to = t;
    else out.push({ from: t, to: t });
  }
  return out.filter((s) => s.to - s.from >= 1);
}
