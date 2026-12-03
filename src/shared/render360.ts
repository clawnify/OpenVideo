// A clip of a 360 camera's preview (.lrv) on the main track, rendered flat
// from the camera original. The clip keeps the preview as its source, with
// its trims in the preview's time, and names its render (`render360.id`).
// Once that render is done the clip plays, in the editor and in the export,
// from the render instead: the same moment, as the render frames it. Aiming
// again makes a new render and points the clip at it; the old one stays, so
// undo goes back to it.

/** Seconds rendered either side of the clip, so a trim can move a little without rendering again. */
export const RENDER_HANDLE = 1;
/** The longest moment the 360 service renders in one clip (apps/services/src/video360.ts). */
export const RENDER_MAX_SECONDS = 120;

/** Only a camera's preview file has a 360 original to render from. */
export const isPreview360 = (name: string) => /\.lrv$/i.test(name);

/** A render as this cut needs it: what it covers of the preview, and the video it made. */
export interface RenderedMoment {
  id: string;
  status: string;
  /** Seconds of the preview it covers. */
  start: number;
  end: number;
  asset_id: string | null;
}

interface Clip {
  type: string;
  src: string;
  trimStart?: number;
  trimEnd?: number;
  duration?: number;
  render360?: { id: string };
}

/** Why a clip that names a render can't play from it. */
export type NotRendered = "rendering" | "failed" | "missing" | "outside";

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
export function renderState(el: Pick<Clip, "trimStart" | "duration">, r: RenderedMoment | undefined): "done" | NotRendered {
  if (!r) return "missing";
  if (r.status === "failed") return "failed";
  // Measured against the clip as it is now: a trim past the render needs a new one.
  const from = el.trimStart ?? 0;
  if (el.duration === undefined || from < r.start - SLACK || from + el.duration > r.end + SLACK) return "outside";
  if (r.status !== "done" || !r.asset_id) return "rendering";
  return "done";
}

/**
 * The cut with every clip whose render is done playing from that render, and
 * the clips (by index on the main track) that name a render they can't play
 * from yet. Clips that name no render are left as they are.
 */
export function withRenders<E extends { main: { elements: Clip[] } }>(
  edl: E,
  renders: ReadonlyMap<string, RenderedMoment>,
): { edl: E; notRendered: { i: number; why: NotRendered }[] } {
  const notRendered: { i: number; why: NotRendered }[] = [];
  let changed = false;
  const elements = edl.main.elements.map((el, i) => {
    if (el.type !== "video" || !el.render360) return el;
    const r = renders.get(el.render360.id);
    const state = renderState(el, r);
    if (state !== "done") {
      notRendered.push({ i, why: state });
      return el;
    }
    changed = true;
    const { render360: _, trimEnd: __, ...rest } = el;
    return { ...rest, src: `asset:${r!.asset_id}`, trimStart: round(Math.max(0, (el.trimStart ?? 0) - r!.start)) };
  });
  return { edl: changed ? { ...edl, main: { ...edl.main, elements } } : edl, notRendered };
}

/** What a clip that can't play from its render needs, said to the person exporting. */
export function notRenderedLine(i: number, why: NotRendered): string {
  const clip = `Clip ${i + 1}`;
  switch (why) {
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

// Trims are edited to the millisecond; a render's edges are stored to the tenth.
const SLACK = 0.05;
const round = (n: number) => Math.round(n * 1000) / 1000;
