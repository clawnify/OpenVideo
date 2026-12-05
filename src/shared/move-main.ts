// Timeline positions are whole frames. A drop into open space leaves the other
// clips where they were. Dropping across an occupied clip reorders the sequence.
export function moveMain<T extends { id: string; gapBefore?: number }>(
  clips: T[], places: { start: number; dur: number }[], from: number, time: number, fps: number, snap: number,
): { clips: T[]; index: number } {
  const frame = (t: number) => Math.round(t * fps);
  const old = places.map(p => ({ start: frame(p.start), len: frame(p.dur) }));
  const moving = old[from];
  let at = Math.max(0, frame(time));
  const order = clips.map((_, i) => i).filter(i => i !== from);
  const threshold = frame(snap);
  let nearest = Infinity;
  for (const pos of [0, ...order.flatMap(i => [old[i].start - moving.len, old[i].start + old[i].len])]) {
    const d = Math.abs(pos - Math.max(0, frame(time)));
    if (pos >= 0 && d <= threshold && d < nearest) { at = pos; nearest = d; }
  }
  const center = at + moving.len / 2;
  let index = order.findIndex(i => {
    const other = old[i].start + old[i].len / 2;
    return center < other || (center === other && i < from);
  });
  if (index < 0) index = order.length;
  const left = index ? old[order[index - 1]].start + old[order[index - 1]].len : 0;
  const right = index < order.length ? old[order[index]].start : Infinity;
  if (index !== from && (at < left || at + moving.len > right)) {
    // Existing reorder gesture: clips passed by the mover close up.
    order.splice(index, 0, from);
    return { clips: order.map((i, j) => ({ ...clips[i], gapBefore: clips[j].gapBefore })), index };
  }
  at = Math.max(left, Math.min(at, right - moving.len));
  order.splice(index, 0, from);
  let end = 0;
  const result = order.map(i => {
    const start = i === from ? at : old[i].start;
    const clip = { ...clips[i] };
    if (start > end) clip.gapBefore = (start - end) / fps;
    else delete clip.gapBefore;
    end = start + old[i].len;
    return clip;
  });
  return { clips: result, index };
}
