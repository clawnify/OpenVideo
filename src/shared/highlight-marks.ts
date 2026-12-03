// A video's highlights marked along a strip: a thumbnail (the whole video) or
// a clip on the timeline (the part of the video it plays).

/** A highlight's in and out, in seconds of its video. */
export type Range = [number, number];

/**
 * Where each highlight falls on a strip showing `from` to `to` of the video,
 * as fractions of the strip's width. A highlight only partly inside is cut at
 * the strip's ends; one outside it is left out.
 */
export function marksIn(ranges: Range[], from: number, to: number): { left: number; width: number }[] {
  const span = to - from;
  if (!(span > 0)) return [];
  const out: { left: number; width: number }[] = [];
  for (const [a, b] of ranges) {
    const lo = Math.max(a, from);
    const hi = Math.min(b, to);
    if (hi > lo) out.push({ left: (lo - from) / span, width: (hi - lo) / span });
  }
  return out;
}

/**
 * Whether a clip playing `from` to `to` of its video is one of its highlights,
 * to within `tolerance` seconds at each end. The timeline lays clips out in
 * whole frames, so a clip added from a highlight can be a frame off its out.
 */
export function isHighlight(ranges: Range[], from: number, to: number, tolerance: number): boolean {
  return ranges.some(([a, b]) => Math.abs(a - from) <= tolerance && Math.abs(b - to) <= tolerance);
}

/**
 * Where a trim edge dragged to `at` seconds of its video lands: on the nearest
 * highlight edge (an in or an out) within `reach` seconds, or where it is.
 */
export function snapToHighlight(ranges: Range[], at: number, reach: number): number {
  let best = at;
  let gap = reach;
  for (const [a, b] of ranges) {
    for (const edge of [a, b]) {
      const d = Math.abs(edge - at);
      if (d <= gap) {
        best = edge;
        gap = d;
      }
    }
  }
  return best;
}
