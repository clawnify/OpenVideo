import { useRef, useState } from "react";
import { envelopeGain, MAX_VOLUME_POINTS, type VolumePoint } from "../shared/volume-envelope";

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const ms = (n: number) => Math.round(n * 1000) / 1000;

type Props = {
  points?: VolumePoint[];
  duration: number;
  width: number;
  height: number;
  edit: boolean;
  playhead: number;
  onChange: (points: VolumePoint[] | undefined, coalesce?: boolean) => void;
};

export function VolumeCurve({ points = [], duration, width, height, edit, playhead, onChange }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; moved: boolean } | null>(null);
  const [selected, select] = useState<number | null>(null);
  if (!duration || (!edit && !points.length)) return null;
  const ceiling = points.some(p => p.gain > 1) ? 2 : 1;
  const pad = 7;
  const x = (t: number) => t / duration * width;
  const y = (gain: number) => pad + (1 - gain / ceiling) * (height - 2 * pad);
  const line = [{ time: 0, gain: envelopeGain(points, 0) }, ...points.filter(p => p.time > 0 && p.time < duration),
    { time: duration, gain: envelopeGain(points, duration) }].map(p => x(p.time) + "," + y(p.gain)).join(" ");

  function position(e: React.PointerEvent) {
    const rect = panel.current!.getBoundingClientRect();
    return {
      time: ms(clamp((e.clientX - rect.left) / rect.width * duration, 0, duration)),
      gain: Math.round(clamp(1 - ((e.clientY - rect.top) / rect.height * height - pad) / (height - pad * 2), 0, 1) * ceiling * 100) / 100,
    };
  }
  function change(index: number, point: VolumePoint, coalesce = false) {
    const from = index ? ms(points[index - 1].time + 0.001) : 0;
    const to = Math.min(duration, points[index + 1] ? ms(points[index + 1].time - 0.001) : duration);
    onChange(points.map((p, i) => i === index ? { time: ms(clamp(point.time, from, to)), gain: point.gain } : p), coalesce);
  }
  function add(point: VolumePoint) {
    const next = points.length ? [...points] : [{ time: 0, gain: 1 }, { time: ms(duration), gain: 1 }];
    let index = next.findIndex(p => ms(p.time) === point.time);
    if (index < 0) {
      if (next.length >= MAX_VOLUME_POINTS) return;
      index = next.findIndex(p => p.time > point.time);
      if (index < 0) index = next.length;
      next.splice(index, 0, point);
    } else next[index] = point;
    onChange(next);
    select(index);
  }
  function remove(index: number) {
    const next = points.filter((_, i) => index !== i);
    onChange(next.length ? next : undefined);
    select(null);
    panel.current?.focus();
  }
  const point = selected === null ? undefined : points[selected];
  return <div ref={panel} className={`absolute inset-0 ${edit ? "cursor-crosshair touch-none" : "pointer-events-none"}`}
    role={edit ? "group" : undefined} tabIndex={edit ? 0 : undefined}
    title={edit ? "Click to add a point, drag to move it. Enter adds a point at the playhead. Arrow keys move a focused point." : undefined}
    aria-label={edit ? "Volume points on waveform" : undefined}
    onKeyDown={edit ? e => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault(); e.stopPropagation();
        if (selected !== null && points[selected]) remove(selected);
        return;
      }
      if (e.key !== "Enter") return;
      e.preventDefault(); e.stopPropagation();
      const time = ms(clamp(playhead, 0, duration));
      add({ time, gain: envelopeGain(points, time) });
    } : undefined}
    onPointerDown={edit ? e => { if (e.button !== 0) return; e.stopPropagation(); add(position(e)); } : undefined}
    onPointerMove={edit ? e => {
      if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      change(drag.current.index, position(e), drag.current.moved);
      drag.current.moved = true;
    } : undefined}
    onLostPointerCapture={() => { drag.current = null; }}>
    <svg width="100%" height="100%" aria-hidden="true" className="pointer-events-none absolute inset-0">
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2" className="text-foreground" />
    </svg>
    {edit && points.map((p, i) => p.time <= duration && <button key={i} type="button"
      aria-label={`Volume point ${i + 1}, ${p.time.toFixed(2)} seconds, ${Math.round(p.gain * 100)} percent`}
      title={`${p.time.toFixed(2)} s · ${Math.round(p.gain * 100)}%`}
      className="absolute grid place-items-center w-5 h-5 -translate-x-1/2 -translate-y-1/2 touch-none cursor-grab"
      style={{ left: clamp(x(p.time), 5, width - 5), top: y(p.gain) }}
      onFocus={() => select(i)}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.stopPropagation(); e.currentTarget.focus(); select(i);
        drag.current = { index: i, moved: false };
        panel.current!.setPointerCapture(e.pointerId);
      }}
      onKeyDown={e => {
        if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); remove(i); return; }
        if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        const step = e.shiftKey ? 0.1 : 0.01;
        change(i, { time: p.time + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0),
          gain: ms(clamp(p.gain + (e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0), 0, ceiling)) });
      }}>
      <span className={`w-2.5 h-2.5 rounded-full border border-foreground ${selected === i ? "bg-foreground" : "bg-surface"}`} />
    </button>)}
    {edit && !points.length && <span className="sticky left-2 top-6 pointer-events-none bg-surface px-1 text-fine text-foreground">Click the waveform to add a volume point</span>}
    {edit && point && selected !== null && <button type="button" className="sticky left-5 top-6 bg-surface text-foreground text-fine px-1 rounded-xs"
      aria-label="Remove volume point" title="Remove this volume point"
      onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); remove(selected); }}>
      {point.time.toFixed(2)} s · {Math.round(point.gain * 100)}% ×
    </button>}
  </div>;
}
