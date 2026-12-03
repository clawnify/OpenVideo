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
 * How a trim edge snaps to a video's highlight edges (each one's in and out)
 * through one drag. Call it with each new position the pointer puts the edge
 * at; it answers where the edge goes.
 *
 * Each highlight edge has a zone either side of it, 10% of its highlight's
 * length, between `minZone` and `maxZone` seconds. Coming into a zone, the
 * edge snaps onto the highlight edge and stays there while the pointer
 * approaches it. Carried past it by more than `detent`, it lets go and
 * follows the pointer exactly, back across it too, so a little more or less
 * than the highlight is a matter of carrying on. Leaving the zone sets the
 * snap again. A drag that starts in a zone does not snap to that edge until
 * it has left it: nudging a clip already on a highlight is never pulled back.
 */
export function trimSnapper(ranges: Range[], start: number, opts: { minZone: number; maxZone: number; detent: number }) {
  const edges = ranges.flatMap(([a, b]) => {
    const zone = Math.min(opts.maxZone, Math.max(opts.minZone, (b - a) * 0.1));
    return [a, b].map((at) => ({ at, zone, armed: Math.abs(start - at) > zone }));
  });
  let held: { at: number; zone: number; side: number } | null = null;
  // Once a snap lets go, the edge trails the pointer by the detent, so it
  // does not jump; it rejoins the pointer outside every zone.
  let lag = 0;
  return (p: number): number => {
    for (const e of edges) if (Math.abs(p - e.at) > e.zone) e.armed = true;
    if (held) {
      const past = (p - held.at) * -held.side;
      if (past < opts.detent && Math.abs(p - held.at) <= held.zone) return held.at;
      if (past >= opts.detent) lag = held.side * opts.detent;
      held = null;
    }
    if (!edges.some((e) => Math.abs(p - e.at) <= e.zone)) lag = 0;
    let best: (typeof edges)[number] | null = null;
    for (const e of edges) {
      if (e.armed && Math.abs(p - e.at) <= e.zone && (!best || Math.abs(p - e.at) < Math.abs(p - best.at))) best = e;
    }
    if (best) {
      best.armed = false;
      held = { at: best.at, zone: best.zone, side: Math.sign(p - best.at) || 1 };
      lag = 0;
      return best.at;
    }
    return p + lag;
  };
}
