// A pick found in an Insta360 camera's preview (.lrv), rendered at full
// quality from the camera original (.insv) beside it in Drive. The aim is set
// here, on a frame of the preview: a tap on the panorama turns the view to that
// spot, a drag on the flat picture looks around, and zoom and tilt frame it.
// The render runs on the server (src/server/render360.ts); the result joins
// the library and the project, then goes in the original's folder in Drive.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Loader2, Orbit, RotateCcw } from "lucide-react";
import { Dialog, Segmented, btnPrimary, btnSecondary } from "./ui";
import { drawPanorama, drawView, layoutOf, panoramaAngles, type Layout, type Pixels, type View } from "../shared/camera360";

interface Pick360 {
  id: string;
  clip: { id: string; name: string; asset_id: string | null };
  start: number;
  end: number;
}

interface Render {
  id: string;
  highlight_id: string | null;
  start: number;
  end: number;
  view: View;
  size: string;
  status: "starting" | "running" | "importing" | "done" | "failed";
  stage: string | null;
  error: string | null;
  asset_name: string | null;
  drive_status: "waiting" | "uploading" | "done" | "failed" | null;
  drive_error: string | null;
  drive_url: string | null;
}

const BUSY = ["starting", "running", "importing"];
const toDrive = (r: Render) => r.status === "done" && (r.drive_status === "waiting" || r.drive_status === "uploading");
// The service renders at most this much of one moment.
const MAX_SECONDS = 120;
const DEFAULT_VIEW: View = { yaw: 0, pitch: 0, roll: 0, fov: 100 };

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Only a preview file has a 360 original to render from. */
export const isPreview360 = (name: string) => /\.lrv$/i.test(name);

/** Under a pick from a 360 preview: render it from the original, and how its renders stand. */
export function Render360({ projectId, h }: { projectId: string; h: Pick360 }) {
  const [original, setOriginal] = useState<{ name: string } | { detail: string } | null>(null);
  const [renders, setRenders] = useState<Render[]>([]);
  const [aiming, setAiming] = useState<{ view: View; size?: string } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/renders360`);
    if (r.ok) setRenders(((await r.json()) as { items: Render[] }).items.filter((x) => x.highlight_id === h.id));
  }, [projectId, h.id]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/footage/${encodeURIComponent(h.clip.id)}/camera-original`);
      const body = (await r.json().catch(() => ({}))) as { name?: string; detail?: string };
      if (live) setOriginal(r.ok && body.name ? { name: body.name } : { detail: body.detail ?? "The camera original couldn't be found." });
    })();
    void load();
    return () => {
      live = false;
    };
  }, [projectId, h.clip.id, load]);

  // A render takes minutes: look again while one is under way, or on its way to Drive.
  const busy = renders.some((r) => BUSY.includes(r.status) || toDrive(r));
  const [asking, setAsking] = useState<string | null>(null);
  const putInDrive = async (r: Render) => {
    setAsking(r.id);
    try {
      await fetch(`/api/projects/${encodeURIComponent(projectId)}/renders360/${encodeURIComponent(r.id)}/drive`, { method: "POST" });
      await load();
    } finally {
      setAsking(null);
    }
  };
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => void load(), 10_000);
    return () => clearTimeout(t);
  }, [busy, renders, load]);

  if (!original) return null;
  return (
    <div className="mt-3 border-t border-border pt-3">
      {"detail" in original ? (
        <p className="text-fine text-muted">{original.detail}</p>
      ) : (
        <>
          <button className={btnSecondary} onClick={() => setAiming(renders[0] ? { view: renders[0].view, size: renders[0].size } : { view: DEFAULT_VIEW })}>
            <Orbit className="w-4 h-4" /> Render from the 360 original
          </button>
          <p className="mt-1 text-fine text-faint">From {original.name}, at full quality.</p>
        </>
      )}
      {renders.length > 0 && (
        <ul className="mt-2 space-y-1">
          {renders.map((r) => (
            <li key={r.id} className="text-fine tabular-nums" role="status">
              {r.status === "done" ? (
                <>
                  <span className="block text-foreground">In the project and the library as {r.asset_name ?? "a new video"}</span>
                  {r.drive_status === "done" && r.drive_url ? (
                    <a className="underline text-muted" href={r.drive_url} target="_blank" rel="noopener noreferrer">
                      In Drive, next to the original
                    </a>
                  ) : toDrive(r) ? (
                    <span className="inline-flex items-center gap-1 text-muted">
                      <Loader2 className="w-3 h-3 animate-spin" /> Adding it to Drive, next to the original
                    </span>
                  ) : r.drive_status === "failed" ? (
                    <span className="text-danger">
                      Not added to Drive: {r.drive_error}{" "}
                      <button className="underline" disabled={asking === r.id} onClick={() => void putInDrive(r)}>
                        Try again
                      </button>
                    </span>
                  ) : (
                    <button className="underline text-muted" disabled={asking === r.id} onClick={() => void putInDrive(r)}>
                      Add it to Drive, next to the original
                    </button>
                  )}
                </>
              ) : r.status === "failed" ? (
                <span className="text-danger">
                  {clock(r.start)} to {clock(r.end)}: {r.error}{" "}
                  <button className="underline" onClick={() => setAiming({ view: r.view, size: r.size })}>
                    Render again
                  </button>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-muted">
                  <Loader2 className="w-3 h-3 animate-spin" /> {clock(r.start)} to {clock(r.end)}, {r.size}: {r.stage ?? "Starting"}. It takes a few minutes; you can leave this page.
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {aiming && "name" in original && (
        <AimDialog
          projectId={projectId}
          h={h}
          original={original.name}
          initial={aiming.view}
          initialSize={aiming.size}
          onClose={() => setAiming(null)}
          onStarted={() => {
            setAiming(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

const SIZES = {
  // The flat preview sits beside the controls, so the dialog fits a laptop screen.
  landscape: { "720": "1280x720", "1080": "1920x1080", preview: [384, 216] },
  portrait: { "720": "720x1280", "1080": "1080x1920", preview: [180, 320] },
} as const;
type Orientation = keyof typeof SIZES;
const PANORAMA = [720, 360] as const;

function AimDialog({
  projectId,
  h,
  original,
  initial,
  initialSize,
  onClose,
  onStarted,
}: {
  projectId: string;
  h: Pick360;
  original: string;
  initial: View;
  /** The size of the render this one follows, if any. */
  initialSize?: string;
  onClose: () => void;
  onStarted: () => void;
}) {
  const [view, setView] = useState<View>(initial);
  const [orientation, setOrientation] = useState<Orientation>(initialSize === SIZES.portrait["720"] || initialSize === SIZES.portrait["1080"] ? "portrait" : "landscape");
  const [quality, setQuality] = useState<"720" | "1080">(initialSize === SIZES.landscape["1080"] || initialSize === SIZES.portrait["1080"] ? "1080" : "720");
  const [frame, setFrame] = useState<{ pixels: Pixels; layout: Layout | null } | "loading" | "failed">("loading");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const panorama = useRef<HTMLCanvasElement>(null);
  const flat = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const tiltId = useId();

  const end = Math.min(h.end, h.start + MAX_SECONDS);
  const middle = (h.start + end) / 2;

  // One frame of the preview, from this app's own origin so its pixels can be read.
  useEffect(() => {
    if (!h.clip.asset_id) {
      setFrame("failed");
      return;
    }
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (!g) return setFrame("failed");
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, c.width, c.height);
      setFrame({ pixels: { data: data.data, width: c.width, height: c.height }, layout: layoutOf(c.width, c.height) });
    };
    img.onerror = () => setFrame("failed");
    img.src = `/api/assets/${encodeURIComponent(h.clip.asset_id)}/still?t=${middle.toFixed(2)}`;
  }, [h.clip.asset_id, middle]);

  const ready = typeof frame === "object" && frame.layout ? { pixels: frame.pixels, layout: frame.layout } : null;

  useEffect(() => {
    const c = panorama.current;
    if (typeof frame !== "object" || !frame.layout || !c) return;
    const out = new ImageData(PANORAMA[0], PANORAMA[1]);
    drawPanorama(frame.pixels, frame.layout, { data: out.data, width: out.width, height: out.height });
    c.getContext("2d")?.putImageData(out, 0, 0);
  }, [frame]);

  // Redrawn once per screen frame however fast a drag or a slider moves.
  const [pw, ph] = SIZES[orientation].preview;
  useEffect(() => {
    const c = flat.current;
    if (typeof frame !== "object" || !frame.layout || !c) return;
    const layout = frame.layout;
    const id = requestAnimationFrame(() => {
      const out = new ImageData(pw, ph);
      drawView(frame.pixels, layout, view, { data: out.data, width: pw, height: ph });
      c.getContext("2d")?.putImageData(out, 0, 0);
    });
    return () => cancelAnimationFrame(id);
  }, [frame, view, pw, ph]);

  const aimAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const { yaw, pitch } = panoramaAngles((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
    setView((v) => ({ ...v, yaw, pitch }));
  };

  // Dragging moves the picture under the pointer, so the view turns the other way.
  // The drag is turned by the tilt first: with the picture rotated, "right on the
  // screen" is no longer "right around the camera".
  const onDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const box = e.currentTarget.getBoundingClientRect();
    const perPixel = d.view.fov / box.width;
    const dx = (e.clientX - d.x) * perPixel, dy = (e.clientY - d.y) * perPixel;
    const r = (d.view.roll * Math.PI) / 180;
    const across = dx * Math.cos(r) - dy * Math.sin(r);
    const up = dy * Math.cos(r) + dx * Math.sin(r);
    setView({ ...d.view, yaw: wrap(d.view.yaw - across), pitch: clamp(d.view.pitch + up, -90, 90) });
  };

  // Turning the frame keeps its long side's angle, so it frames as much as before
  // and a portrait isn't stretched top to bottom. The zoom is the angle across.
  const turn = (next: Orientation) => {
    if (next === orientation) return;
    const factor = next === "portrait" ? 9 / 16 : 16 / 9;
    const across = (deg: number) => (2 * Math.atan(Math.tan((deg * Math.PI) / 360) * factor) * 180) / Math.PI;
    setView((v) => ({ ...v, fov: Math.round(clamp(across(v.fov), 30, 150)) }));
    setOrientation(next);
  };

  const render = async () => {
    setSending(true);
    setError("");
    const round = (n: number) => Math.round(n * 10) / 10;
    const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/renders360`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        footage_id: h.clip.id,
        highlight_id: h.id,
        start: h.start,
        end,
        size: SIZES[orientation][quality],
        view: { yaw: round(view.yaw), pitch: round(view.pitch), roll: round(view.roll), fov: Math.round(view.fov) },
      }),
    }).catch(() => null);
    const body = r ? ((await r.json().catch(() => ({}))) as { status?: string; error?: string; detail?: string }) : {};
    setSending(false);
    if (!r?.ok) return setError(body.detail ?? "The render couldn't be started. Try again.");
    onStarted();
  };

  return (
    <Dialog
      title="Render from the 360 original"
      icon={<Orbit className="w-5 h-5" />}
      size="lg"
      onClose={onClose}
      description={`Aim on the preview, then ${clock(h.start)} to ${clock(end)} is rendered at full quality from ${original}. It takes a few minutes, then joins the project and the library, and goes in Drive next to the original.`}
      footer={
        <>
          <button className={btnSecondary} onClick={onClose}>
            Cancel
          </button>
          <button className={btnPrimary} disabled={!ready || sending} onClick={() => void render()} data-autofocus>
            {sending && <Loader2 className="w-4 h-4 animate-spin" />} Render
          </button>
        </>
      }
    >
      <div className="mt-4 space-y-4">
        {h.end - h.start > MAX_SECONDS && <p className="text-body-sm text-muted">This pick is longer than 2 minutes, so its first 2 minutes are rendered.</p>}
        {frame === "loading" && (
          <p className="text-body-sm text-muted inline-flex items-center gap-2" role="status">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading a frame of the preview…
          </p>
        )}
        {frame === "failed" && <p role="alert" className="text-body-sm text-danger">The preview frame couldn't be loaded, so this pick can't be aimed here.</p>}
        {typeof frame === "object" && !frame.layout && (
          <p role="alert" className="text-body-sm text-danger">
            This preview isn't a 360 frame this app can read ({frame.pixels.width}x{frame.pixels.height}), so it can't be aimed here.
          </p>
        )}
        {ready && (
          <>
            <div>
              <p className="text-fine text-muted mb-1">All around the camera. Tap where to look.</p>
              <div className="relative">
                <canvas
                  ref={panorama}
                  width={PANORAMA[0]}
                  height={PANORAMA[1]}
                  aria-label="Panorama of everything around the camera: tap to aim"
                  className="block w-full rounded-sm bg-black cursor-crosshair touch-none"
                  onPointerDown={aimAt}
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border-2 border-white shadow-raised"
                  style={{ left: `${((view.yaw + 180) / 360) * 100}%`, top: `${((90 - view.pitch) / 180) * 100}%` }}
                />
              </div>
              {ready.layout === "front_only" && (
                <p className="mt-1 text-fine text-faint">This preview holds only the front lens, so what's behind the camera is dark here. The render uses both lenses.</p>
              )}
            </div>
            <div className="flex flex-wrap gap-5 items-start">
              <canvas
                ref={flat}
                width={pw}
                height={ph}
                aria-label="What the render will show: drag to look around"
                className="block rounded-sm bg-black cursor-grab active:cursor-grabbing touch-none mx-auto"
                style={{ width: pw, maxWidth: "100%" }}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  drag.current = { x: e.clientX, y: e.clientY, view };
                }}
                onPointerMove={onDrag}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
              />
              <div className="flex-1 min-w-[220px] space-y-3">
                <div className="flex items-center justify-between gap-2 text-fine text-muted">
                  Shape
                  <Segmented
                    label="Shape"
                    value={orientation}
                    options={[
                      { value: "landscape" as const, label: "Landscape" },
                      { value: "portrait" as const, label: "Portrait" },
                    ]}
                    onChange={turn}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-fine text-muted">
                  Size
                  <Segmented
                    label="Size"
                    value={quality}
                    options={[
                      { value: "720" as const, label: "720p" },
                      { value: "1080" as const, label: "1080p" },
                    ]}
                    onChange={setQuality}
                  />
                </div>
                <label className="block text-fine text-muted">
                  Zoom · {Math.round(view.fov)}° across
                  <input
                    type="range"
                    className="w-full"
                    min={30}
                    max={150}
                    step={1}
                    value={view.fov}
                    onChange={(e) => setView((v) => ({ ...v, fov: Number(e.target.value) }))}
                  />
                </label>
                <div className="text-fine text-muted">
                  <div className="flex h-5 items-center justify-between">
                    <label htmlFor={tiltId}>Tilt · {Math.round(view.roll)}°</label>
                    {view.roll !== 0 && (
                      <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => setView((v) => ({ ...v, roll: 0 }))}>
                        <RotateCcw className="w-3 h-3" /> Straighten
                      </button>
                    )}
                  </div>
                  <input
                    id={tiltId}
                    type="range"
                    className="w-full"
                    min={-180}
                    max={180}
                    step={1}
                    value={view.roll}
                    onChange={(e) => setView((v) => ({ ...v, roll: Number(e.target.value) }))}
                  />
                </div>
                <p className="text-fine text-faint">The view holds still on the camera for the whole moment, as aimed here.</p>
              </div>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-body-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
