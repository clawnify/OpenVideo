/** Times are seconds from the start of this audio placement, after its source trim. */
export type VolumePoint = { time: number; gain: number };
export const MAX_VOLUME_POINTS = 200;

export function envelopeGain(points: VolumePoint[] | undefined, time: number): number {
  if (!points?.length) return 1;
  let previous = points[0];
  if (time <= previous.time) return previous.gain;
  for (let i = 1; i < points.length; i++) {
    const point = points[i];
    if (time <= point.time) {
      const fraction = (time - previous.time) / (point.time - previous.time);
      return previous.gain + (point.gain - previous.gain) * fraction;
    }
    previous = point;
  }
  return previous.gain;
}
