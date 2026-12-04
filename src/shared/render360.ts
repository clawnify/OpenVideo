// A clip of a 360 camera's preview (.lrv) on the main track, rendered flat
// from the camera original. The clip keeps the preview as its source, with
// its trims in the preview's time, its own aim (`view360`) and the render it
// names (`render360.id`). The editor shows it flat with that aim, never as the
// two lenses, at any length; until it's aimed it looks out of the front lens.
// Once its render is done the clip plays, in the editor and in the export,
// from the render instead: the same moment, as the render frames it. A render
// covers up to 2 minutes, so a longer clip is cut before it is rendered, and
// each piece keeps the aim. Aiming again without rendering leaves the render
// behind: the editor shows the new aim, and the export asks for a new render.
// A clip may also follow someone (`path360`, shared/path360.ts): its view
// turns along the path, and its render follows the same points.

import type { View } from "./camera360";
import { pathFor, pathKey, type PathPoint } from "./path360";

/** Seconds rendered either side of the clip, so a trim can move a little without rendering again. */
export const RENDER_HANDLE = 1;
/** The longest moment the 360 service renders in one clip (apps/services/src/video360.ts). */
export const RENDER_MAX_SECONDS = 120;

/** Only a camera's preview file has a 360 original to render from. */
export const isPreview360 = (name: string) => /\.lrv$/i.test(name);

/**
 * An Insta360 preview by its name alone (`LRV_20261202_170726_01_009.lrv`), as
 * the export checks it. Another camera's .lrv (a DJI proxy) is a flat video.
 */
export const isInsta360Preview = (name: string) => /^LRV_\d{8}_\d{6}_\d{2}_\d{3,}\.lrv$/i.test(name.trim());

/** Where a clip looks before anyone aims it: straight out of the front lens. */
export const DEFAULT_VIEW: View = { yaw: 0, pitch: 0, roll: 0, fov: 100 };

/** An aim as it is stored and sent: tenths of a degree, the zoom in whole degrees. */
export function roundView(v: View): View {
  const tenth = (n: number) => Math.round(n * 10) / 10;
  return { yaw: tenth(v.yaw), pitch: tenth(v.pitch), roll: tenth(v.roll), fov: Math.round(v.fov) };
}

const sameView = (a: View, b: View) =>
  Math.abs(a.yaw - b.yaw) < 0.05 && Math.abs(a.pitch - b.pitch) < 0.05 && Math.abs(a.roll - b.roll) < 0.05 && Math.abs(a.fov - b.fov) < 0.5;

/**
 * The shape a render takes in a video of this frame: the service renders 16:9
 * and 9:16, and a video of another ratio gets the nearer one. The editor draws
 * an unrendered clip in this shape too, so it frames as its render will.
 */
export const renderShape = ({ width, height }: { width: number; height: number }) =>
  width / height >= 1 ? { width: 1280, height: 720 } : { width: 720, height: 1280 };

/** A render as this cut needs it: what it covers of the preview, and the video it made. */
export interface RenderedMoment {
  id: string;
  status: string;
  /** Seconds of the preview it covers. */
  start: number;
  end: number;
  asset_id: string | null;
  /** The aim it was rendered with. */
  view?: View;
  /** The fingerprint of the path it followed (shared/path360.ts), null when it held its aim. */
  path_key?: string | null;
}

interface Clip {
  type: string;
  src: string;
  trimStart?: number;
  trimEnd?: number;
  duration?: number;
  render360?: { id: string };
  view360?: View;
  path360?: PathPoint[];
}

/**
 * Why a 360 clip can't play from a render: it names none yet (the export
 * only), its render isn't done, failed, is gone, no longer covers the clip,
 * or was made with an aim the clip has since changed.
 */
export type NotRendered = "unrendered" | "rendering" | "failed" | "missing" | "outside" | "aimed";

/** The renders a cut names. */
export function renderIds(edl: { main: { elements: Clip[] } }): string[] {
  return [...new Set(edl.main.elements.flatMap((el) => (el.type === "video" && el.render360 ? [el.render360.id] : [])))];
}

/**
 * The moment to render for a clip `dur` seconds long from `trimStart`, in a
 * preview `previewDur` long when that's known: the clip and a handle either
 * side. Null when it is longer than the service renders.
 */
export function momentFor(trimStart: number, dur: number, previewDur?: number): { start: number; end: number } | null {
  const start = Math.max(0, trimStart - RENDER_HANDLE);
  const end = Math.min(previewDur ?? Infinity, trimStart + dur + RENDER_HANDLE);
  if (end - start > RENDER_MAX_SECONDS) return null;
  return { start: round(start), end: round(end) };
}

/** Whether a render of the preview from `r.start` to `r.end` still holds a clip, or why not. */
export function renderState(el: Pick<Clip, "trimStart" | "duration" | "view360" | "path360">, r: RenderedMoment | undefined): "done" | NotRendered {
  if (!r) return "missing";
  // Clips rendered before they kept an aim of their own have the render's.
  if (el.view360 && r.view && !sameView(el.view360, r.view)) return "aimed";
  // Followed since, followed again, or no longer followed: the points its render would be sent now aren't the ones it was.
  if ((el.path360?.length ? pathKey(pathFor(el.path360, r)) : null) !== (r.path_key ?? null)) return "aimed";
  if (r.status === "failed") return "failed";
  // Measured against the clip as it is now: a trim past the render needs a new one.
  const from = el.trimStart ?? 0;
  if (el.duration === undefined || from < r.start - SLACK || from + el.duration > r.end + SLACK) return "outside";
  if (r.status !== "done" || !r.asset_id) return "rendering";
  return "done";
}

/**
 * The cut with every clip whose render is done playing from that render, and
 * the clips (by index on the main track) that can't play from one yet. Clips
 * that name no render are left as they are; given `is360`, the export's test
 * of a 360 preview, those that are 360 are named as unrendered.
 */
export function withRenders<E extends { main: { elements: Clip[] } }>(
  edl: E,
  renders: ReadonlyMap<string, RenderedMoment>,
  is360?: (src: string) => boolean,
): { edl: E; notRendered: { i: number; why: NotRendered }[] } {
  const notRendered: { i: number; why: NotRendered }[] = [];
  let changed = false;
  const elements = edl.main.elements.map((el, i) => {
    if (el.type !== "video") return el;
    if (!el.render360) {
      if (is360?.(el.src)) notRendered.push({ i, why: "unrendered" });
      return el;
    }
    const r = renders.get(el.render360.id);
    const state = renderState(el, r);
    if (state !== "done") {
      notRendered.push({ i, why: state });
      return el;
    }
    changed = true;
    const { render360: _, trimEnd: __, view360: ___, path360: ____, ...rest } = el;
    return { ...rest, src: `asset:${r!.asset_id}`, trimStart: round(Math.max(0, (el.trimStart ?? 0) - r!.start)) };
  });
  return { edl: changed ? { ...edl, main: { ...edl.main, elements } } : edl, notRendered };
}

/** What a clip that can't play from its render needs, said to the person exporting. */
export function notRenderedLine(i: number, why: NotRendered): string {
  const clip = `Clip ${i + 1}`;
  switch (why) {
    case "unrendered":
      return `${clip} is from a 360 camera and isn't rendered yet. Render it (up to 2 minutes a clip; cut a longer one first), then export.`;
    case "aimed":
      return `${clip} was aimed again since its 360 render. Render it again, then export.`;
    case "rendering":
      return `${clip} is still rendering from its 360 original. Export once it's done.`;
    case "failed":
      return `${clip}'s 360 render failed. Render it again, then export.`;
    case "outside":
      return `${clip} was trimmed past its 360 render. Render it again, then export.`;
    case "missing":
      return `${clip}'s 360 render is no longer in this project. Render it again, then export.`;
  }
}

/** The cut without any clip's aim or path: once each 360 clip plays from its render, they are the editor's alone. */
export function withoutAims<E extends { main: { elements: Clip[] } }>(edl: E): E {
  if (!edl.main.elements.some((el) => el.view360 || el.path360)) return edl;
  const elements = edl.main.elements.map((el) => {
    if (!el.view360 && !el.path360) return el;
    const { view360: _, path360: __, ...rest } = el;
    return rest;
  });
  return { ...edl, main: { ...edl.main, elements } };
}

// Trims are edited to the millisecond; a render's edges are stored to the tenth.
const SLACK = 0.05;
const round = (n: number) => Math.round(n * 1000) / 1000;
