// A pick found in an Insta360 camera's preview (.lrv), rendered at full
// quality from the camera original (.insv) beside it in Drive. The aim is set
// here, on the preview's moment playing in the shape of the render: a drag
// looks around, a click turns to a spot, scrolling zooms, and the map of
// everything around the camera shows where the frame is. A timeline clip can
// also follow someone instead: a click picks them, the editor follows them
// through the moment on the graphics card (track360.ts), and the view turns
// along that path, in the editor and in the render.
// The render runs on the server (src/server/render360.ts). A pick's render
// joins the library and the project, then goes in the original's folder in
// Drive; a timeline clip's render is that clip's own, listed nowhere else.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Crosshair, Loader2, Orbit, Pause, Play, RotateCcw } from "lucide-react";
import { Dialog, Segmented, btnPrimary, btnSecondary } from "./ui";
import { frameOutline, layoutOf, panoramaAngles, viewAngles, viewSpot, type Layout, type Pixels, type View } from "../shared/camera360";
import { glPainter, stillPainter, type Painter } from "./view360";
import { DEFAULT_VIEW, RENDER_MAX_SECONDS, momentFor, renderState, roundView } from "../shared/render360";
import { PATH_RATE, pathAngle, pathFor, viewAt, type PathPoint } from "../shared/path360";
import { follow, kindName, loadFollower, lostStretches, pickAt, type Box, type Follower } from "./track360";
import type { Asset } from "./edit";

export { isPreview360 } from "../shared/render360";

interface Pick360 {
  id: string;
  clip: { id: string; name: string; asset_id: string | null };
  start: number;
  end: number;
}

export interface Render {
  id: string;
  highlight_id: string | null;
  start: number;
  end: number;
  view: View;
  size: string;
  status: "starting" | "running" | "importing" | "done" | "failed";
  stage: string | null;
  error: string | null;
  asset_id: string | null;
  asset_name: string | null;
  drive_status: "waiting" | "uploading" | "done" | "failed" | null;
  drive_error: string | null;
  drive_url: string | null;
  /** Asked for by a timeline clip: it plays in that clip and is in no library list. */
  for_clip?: boolean;
  /** The finished render's video, for the editor to play: a clip's render is in no library list. */
  video?: Asset | null;
}

const BUSY = ["starting", "running", "importing"];
const toDrive = (r: Render) => r.status === "done" && (r.drive_status === "waiting" || r.drive_status === "uploading");

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));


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
          span={{ assetId: h.clip.asset_id, start: h.start, end: h.end }}
          request={{ footage_id: h.clip.id, highlight_id: h.id }}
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

/**
 * The renders a cut names, read again while one is under way. `gone` is true
 * only for a render read for and not found, never for one not read yet.
 */
export function useRenders360(projectId: string | undefined, ids: string[]): { renders: Map<string, Render>; gone: (id: string) => boolean } {
  const key = [...ids].sort().join(",");
  const [renders, setRenders] = useState(() => new Map<string, Render>());
  const [readFor, setReadFor] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!projectId || !key) return;
    let live = true;
    void fetch(`/api/projects/${encodeURIComponent(projectId)}/renders360?ids=${encodeURIComponent(key)}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ items: Render[] }>) : null))
      .then((b) => {
        if (!live || !b) return;
        setRenders(new Map(b.items.map((r) => [r.id, r])));
        setReadFor(key);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId, key, tick]);
  const busy = [...renders.values()].some((r) => BUSY.includes(r.status));
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => setTick((n) => n + 1), 10_000);
    return () => clearTimeout(t);
  }, [busy, renders]);
  const gone = useCallback((id: string) => !renders.has(id) && readFor.split(",").includes(id), [renders, readFor]);
  return { renders, gone };
}

/**
 * The inspector's part for a timeline clip of a 360 preview: its aim, how its
 * render stands, and rendering it from the camera original. The editor shows
 * the clip flat with its aim at any length; a render covers up to 2 minutes
 * and plays in the clip's place once done (shared/render360.ts).
 */
export function Clip360({
  projectId,
  assetId,
  clip,
  dur,
  previewDur,
  render,
  gone,
  frame,
  onAim,
}: {
  projectId: string;
  assetId: string;
  clip: { trimStart?: number; duration?: number; render360?: { id: string }; view360?: View; path360?: PathPoint[] };
  /** Seconds the clip plays. */
  dur: number;
  previewDur?: number;
  render: Render | undefined;
  /** Its render was looked for and isn't there (not merely not read yet). */
  gone: boolean;
  /** The video's frame, as the format on screen has it: the render takes its shape. */
  frame: { width: number; height: number };
  /** The clip was aimed, or set to follow `path`; with `render` a render of it as it is now was started. */
  onAim: (change: { view: View; path: PathPoint[] | null; render?: string }) => void;
}) {
  const [aiming, setAiming] = useState(false);
  const from = clip.trimStart ?? 0;
  // The moment a render takes, or null when the clip is longer than one covers.
  const moment = momentFor(from, dur, previewDur);
  const found = clip.render360 ? renderState(clip, render) : null;
  // Not read yet reads as on its way, not as lost.
  const state = found === "missing" && !gone ? "rendering" : found;
  const aim = clip.view360 ?? render?.view;
  const line =
    state === null
      ? clip.path360?.length
        ? "From a 360 camera, shown flat following who you picked. Render it at full quality from the camera original to export it."
        : aim
        ? "From a 360 camera, shown flat with its aim. Render it at full quality from the camera original to export it."
        : "From a 360 camera, shown flat looking out of the front lens. Aim it, then render it at full quality from the camera original to export it."
      : state === "done"
        ? `Playing its render from the camera original, ${render!.size}.`
        : state === "rendering"
          ? `${render?.stage ?? "Starting"}. It plays here in its place once done; you can keep editing.`
          : state === "failed"
            ? `The render failed: ${render?.error ?? "no reason given"}`
            : state === "aimed"
              ? "Aimed or followed again since its render, so it shows that here from the preview. Render it again to export it."
              : state === "outside"
                ? "Trimmed past its render, so it plays from the preview. Render it again to export it."
                : "Its render was deleted. Render it again to export it.";
  return (
    <div className="mb-3">
      <p className={`text-fine ${state === "failed" ? "text-danger" : "text-muted"}`} role="status">
        {state === "rendering" && <Loader2 className="inline w-3 h-3 mr-1 animate-spin" />}
        {line}
      </p>
      <button className={`${btnSecondary} mt-2`} onClick={() => setAiming(true)}>
        <Orbit className="w-4 h-4" /> {aim ? "Change aim" : "Aim"}
      </button>
      {!moment && (
        <p className="mt-2 text-fine text-muted">
          A render covers up to 2 minutes, with a second either side. Cut the clip to render it: each piece keeps the aim.
        </p>
      )}
      {aiming && (
        <AimDialog
          projectId={projectId}
          span={{ assetId, ...(moment ?? { start: from, end: previewDur ? Math.min(from + dur, previewDur) : from + dur }) }}
          request={{ asset_id: assetId }}
          original={null}
          initial={aim ?? DEFAULT_VIEW}
          initialPath={clip.path360}
          initialSize={render?.size}
          shape={shapeFor(frame)}
          renderable={!!moment && state !== "rendering"}
          onAimed={(view, path) => {
            setAiming(false);
            onAim({ view, path });
          }}
          onClose={() => setAiming(false)}
          onStarted={(r) => {
            setAiming(false);
            onAim({ view: r.view, path: r.path, render: r.id });
          }}
        />
      )}
    </div>
  );
}

/**
 * The render's shape for a video of this frame. The service renders 16:9 and
 * 9:16 only; a video of another ratio gets the nearer one, which fills it as
 * any clip does.
 */
function shapeFor({ width, height }: { width: number; height: number }): { orientation: Orientation; says: string } {
  const ratio = width / height;
  const orientation: Orientation = ratio >= 1 ? "landscape" : "portrait";
  const made = orientation === "landscape" ? "16:9" : "9:16";
  const exact = Math.abs(ratio - SIZES[orientation].aspect) < 0.01;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const d = gcd(Math.round(width), Math.round(height)) || 1;
  return {
    orientation,
    says: exact
      ? `Rendered ${made}, the shape of this video.`
      : `Rendered ${made}, the nearest shape to this ${Math.round(width) / d}:${Math.round(height) / d} video; it fills the frame as any clip does.`,
  };
}

const SIZES = {
  landscape: { "720": "1280x720", "1080": "1920x1080", aspect: 16 / 9 },
  portrait: { "720": "720x1280", "1080": "1080x1920", aspect: 9 / 16 },
} as const;
type Orientation = keyof typeof SIZES;
const FOV = [30, 150] as const;
// A press that moves less than this is a click on a spot, not a drag.
const CLICK_SLOP = 4;
/** The path and who it follows, drawn over the footage: one colour that reads on any of it, in either theme. */
const FOLLOWED = "#facc15";

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const zoomed = (v: View, fov: number): View => ({ ...v, fov: clamp(fov, FOV[0], FOV[1]) });

/**
 * The view turned `right` and `up` degrees as the picture shows them. With
 * the picture tilted, the picture's right is no longer the camera's.
 */
function turned(v: View, right: number, up: number): View {
  const r = (v.roll * Math.PI) / 180;
  const across = right * Math.cos(r) + up * Math.sin(r);
  const rise = up * Math.cos(r) - right * Math.sin(r);
  return { ...v, yaw: wrap(v.yaw + across), pitch: clamp(v.pitch + rise, -90, 90) };
}

type Gesture = { x: number; y: number; view: View; moved: boolean; spread?: number };

export function AimDialog({
  projectId,
  span,
  request,
  original,
  initial,
  initialPath,
  initialSize,
  shape,
  renderable = true,
  onAimed,
  onClose,
  onStarted,
}: {
  projectId: string;
  /** The preview's moment to aim and render, in its own seconds. */
  span: { assetId: string | null; start: number; end: number };
  /** What the render is of: the pick's footage and highlight, or the timeline clip's asset. */
  request: { footage_id: string; highlight_id: string } | { asset_id: string };
  /** The camera original's name, once found; the server finds it again either way. */
  original: string | null;
  initial: View;
  /** The path the clip follows, if it does (shared/path360.ts). */
  initialPath?: PathPoint[];
  /** The size of the render this one follows, if any. */
  initialSize?: string;
  /** Set when the render goes in a video: its shape is the video's, not a choice here. */
  shape?: { orientation: Orientation; says: string };
  /** False when this moment can't be rendered as it is (a timeline clip longer than a render covers). */
  renderable?: boolean;
  /** Set for a timeline clip, which keeps its aim, or the path it follows, without rendering. */
  onAimed?: (view: View, path: PathPoint[] | null) => void;
  onClose: () => void;
  onStarted: (render: { id: string; view: View; path: PathPoint[] | null }) => void;
}) {
  const [view, setView] = useState<View>(initial);
  const [orientation, setOrientation] = useState<Orientation>(
    shape?.orientation ?? (initialSize === SIZES.portrait["720"] || initialSize === SIZES.portrait["1080"] ? "portrait" : "landscape"),
  );
  const [quality, setQuality] = useState<"720" | "1080">(initialSize === SIZES.landscape["1080"] || initialSize === SIZES.portrait["1080"] ? "1080" : "720");
  const [frame, setFrame] = useState<{ image: HTMLImageElement; pixels: Pixels; layout: Layout | null } | "loading" | "failed">("loading");
  const [moment, setMoment] = useState<"loading" | "playing" | "paused" | "unavailable">("loading");
  const [unpainted, setUnpainted] = useState(false);
  // Whether the graphics card draws the view. Without it the view is drawn
  // from one still frame, so the moment isn't loaded at all.
  const [onCard, setOnCard] = useState<boolean | null>(null);
  // Bumped when the card takes the canvases' contexts back: both are drawn on anew.
  const [fresh, setFresh] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // Following someone: the path once followed, what is happening now, and
  // the stretches they were lost in, to say where to look.
  const [path, setPath] = useState<PathPoint[] | null>(initialPath?.length ? initialPath : null);
  const [following, setFollowing] = useState<
    | { stage: "idle" | "loading" }
    | { stage: "picking"; whole: boolean }
    | { stage: "following"; done: number; total: number; kind: number }
    | { stage: "failed"; detail: string }
  >({ stage: "idle" });
  const [followed, setFollowed] = useState<{ kind: number; lost: { from: number; to: number }[] } | null>(null);
  const [pickNote, setPickNote] = useState("");
  const pathRef = useRef(path);
  pathRef.current = path;
  const follower = useRef<Follower | null>(null);
  // While following, the aim of the look on screen, what it saw, and how to stop it.
  const look = useRef<{ aim: View | null; box: Box | null; stop: AbortController | null }>({ aim: null, box: null, stop: null });
  // Where they were seen, five times a second, once followed here: shown on
  // the view so it is clear who it follows. Not kept with the clip.
  const boxes = useRef<{ t: number; box: Box }[]>([]);
  const boxEl = useRef<HTMLDivElement>(null);
  const mapDot = useRef<SVGCircleElement>(null);
  const main = useRef<HTMLCanvasElement>(null);
  const map = useRef<HTMLCanvasElement>(null);
  const clockText = useRef<HTMLSpanElement>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  // The drawing loop reads the view from here, so it never waits for a render.
  const viewRef = useRef(view);
  viewRef.current = view;
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const mapPress = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const turning = useRef(0);
  const tiltId = useId();

  const begin = span.start;
  const end = Math.min(span.end, begin + RENDER_MAX_SECONDS);
  const middle = (begin + end) / 2;
  const portrait = orientation === "portrait";
  const aspect = SIZES[orientation].aspect;
  // A clip on the timeline follows someone through a moment it can render.
  const canFollow = !!onAimed && span.end - span.start <= RENDER_MAX_SECONDS;
  /** What the view shows at `t`: the look being followed, the path, or the aim. */
  const shownAt = (t: number) => look.current.aim ?? viewAt(viewRef.current, pathRef.current ?? undefined, t);

  /** Where who is followed shows on `now` at `t` (0 to 1 across and down), between the looks that saw them; null where they weren't seen. */
  const boxOn = (now: View, shape: number, t: number) => {
    const rect = (b: Box) => {
      const spots = b.map((d) => viewSpot(now, shape, d));
      if (spots.some((s) => !s)) return null;
      const xs = spots.map((s) => s!.x), ys = spots.map((s) => s!.y);
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    };
    if (look.current.stop) return look.current.box && rect(look.current.box);
    if (!pathRef.current) return null;
    const seen = boxes.current;
    let i = seen.length - 1;
    while (i >= 0 && seen[i].t > t) i--;
    const a = seen[i], b = seen[i + 1];
    if (a && b && b.t - a.t <= 1.5 / PATH_RATE) {
      const ra = rect(a.box), rb = rect(b.box), f = (t - a.t) / (b.t - a.t);
      return ra && rb ? ra.map((v, k) => v + (rb[k] - v) * f) : ra ?? rb;
    }
    const near = [a, b].find((s) => s && Math.abs(s.t - t) <= 0.5 / PATH_RATE);
    return near ? rect(near.box) : null;
  };

  // A frame from the middle, from this app's own origin: shown while the
  // moment loads, if it can't play, and where the browser has no WebGL.
  useEffect(() => {
    if (!span.assetId) {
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
      setFrame({ image: img, pixels: { data: data.data, width: c.width, height: c.height }, layout: layoutOf(c.width, c.height) });
    };
    img.onerror = () => setFrame("failed");
    img.src = `/api/assets/${encodeURIComponent(span.assetId)}/still?t=${middle.toFixed(2)}`;
  }, [span.assetId, middle]);

  const ready = useMemo(
    () => (typeof frame === "object" && frame.layout ? { image: frame.image, pixels: frame.pixels, layout: frame.layout } : null),
    [frame],
  );

  // The moment itself, playing on a loop. hls.js wherever the browser has Media
  // Source (Safari too), so its frames can be drawn; the browser's own player
  // only where hls.js can't run.
  useEffect(() => {
    const id = span.assetId;
    if (!ready || !id || !onCard) return;
    let dead = false;
    let hls: { destroy: () => void } | null = null;
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.crossOrigin = "anonymous";
    v.preload = "auto";
    const failed = () => !dead && setMoment("unavailable");
    v.addEventListener("playing", () => !dead && setMoment("playing"));
    v.addEventListener("pause", () => !dead && setMoment((m) => (m === "unavailable" ? m : "paused")));
    v.addEventListener("error", failed);
    // A moment that runs to the video's very end loops from there.
    v.addEventListener("ended", () => {
      v.currentTime = begin;
      void v.play().catch(() => {});
    });
    video.current = v;
    void (async () => {
      const r = await fetch(`/api/assets/${encodeURIComponent(id)}/playback`);
      const play = r.ok ? ((await r.json()) as { ready?: boolean; hls?: string }) : {};
      if (dead) return;
      if (!play.ready || !play.hls) return failed();
      const { default: Hls } = await import("hls.js");
      if (dead) return;
      if (Hls.isSupported()) {
        const instance = new Hls({ startPosition: begin, maxBufferLength: 30 });
        instance.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
          // The sharpest rendition: a preview is small, and a narrow view enlarges it.
          let top = 0;
          data.levels.forEach((l, i) => (l.height || 0) > (data.levels[top].height || 0) && (top = i));
          instance.currentLevel = top;
        });
        instance.on(Hls.Events.ERROR, (_e, data) => data.fatal && failed());
        instance.loadSource(play.hls);
        instance.attachMedia(v);
        hls = instance;
      } else if (v.canPlayType("application/vnd.apple.mpegurl")) {
        v.src = play.hls;
        v.addEventListener("loadedmetadata", () => (v.currentTime = begin), { once: true });
      } else return failed();
      if (reducedMotion()) setMoment("paused");
      else v.play().catch(() => !dead && setMoment("paused"));
    })().catch(failed);
    return () => {
      dead = true;
      hls?.destroy();
      v.pause();
      v.removeAttribute("src");
      v.load();
      video.current = null;
    };
  }, [ready, onCard, span.assetId, begin]);

  // Draws the frame and the map whenever the moment moves on, the view turns or a canvas is resized.
  useEffect(() => {
    const mc = main.current, pc = map.current;
    if (!ready || !mc || !pc) return;
    const onCard = (c: HTMLCanvasElement) => {
      try {
        return glPainter(c);
      } catch {
        return null;
      }
    };
    let big: Painter | null = onCard(mc), small: Painter | null = onCard(pc);
    if (!big || !small) {
      big?.destroy();
      small?.destroy();
      big = stillPainter(mc, ready.pixels);
      small = stillPainter(pc, ready.pixels);
      setMoment("unavailable");
      setOnCard(false);
    } else setOnCard(true);
    if (!big || !small) {
      setUnpainted(true);
      return;
    }
    const [a, b] = [big, small];
    // A lost context never returns to its canvas, which the browser then paints
    // as broken: new canvases, after a moment when these went at once.
    const born = performance.now();
    let renew = 0, gone = false;
    const onLost = () => {
      if (gone) return;
      gone = true;
      renew = window.setTimeout(() => setFresh((n) => n + 1), performance.now() - born < 2000 ? 2000 : 0);
    };
    mc.addEventListener("webglcontextlost", onLost);
    pc.addEventListener("webglcontextlost", onLost);
    const fit = (c: HTMLCanvasElement, density: number) => {
      const w = Math.max(1, Math.round(c.clientWidth * density)), ht = Math.max(1, Math.round(c.clientHeight * density));
      if (c.width === w && c.height === ht) return false;
      c.width = w;
      c.height = ht;
      return true;
    };
    let videoOk = true;
    let last: { source: unknown; t: number; view: View | null } = { source: null, t: NaN, view: null };
    let raf = 0;
    const same = (x: View, y: View | null) => !!y && x.yaw === y.yaw && x.pitch === y.pitch && x.roll === y.roll && x.fov === y.fov;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const v = video.current;
      const live = videoOk && !!v && v.readyState >= 2;
      // Past the moment's end, or before its start, back to its start; not while following steps through it.
      if (v && live && !v.seeking && !look.current.stop && (v.currentTime >= end || v.currentTime < begin - 0.5)) v.currentTime = begin;
      const source = v && live ? v : ready.image;
      const t = v && live ? v.currentTime : -1;
      const now = shownAt(t < 0 ? middle : t);
      const box = boxEl.current;
      if (box) {
        const r = boxOn(now, mc.clientWidth / Math.max(1, mc.clientHeight), t < 0 ? middle : t);
        const [x0, y0, x1, y1] = r ? [Math.max(0, r[0]), Math.max(0, r[1]), Math.min(1, r[2]), Math.min(1, r[3])] : [0, 0, 0, 0];
        const shown = x1 - x0 > 0.01 && y1 - y0 > 0.01;
        box.style.display = shown ? "" : "none";
        if (shown) Object.assign(box.style, { left: `${x0 * 100}%`, top: `${y0 * 100}%`, width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` });
      }
      const resizedMain = fit(mc, a.density);
      const resizedMap = fit(pc, b.density);
      if (!resizedMain && !resizedMap && source === last.source && t === last.t && same(now, last.view)) return;
      if (!a.draw(source, ready.layout, now)) {
        // The moment's host doesn't let this page read its frames: aim on the still.
        if (source !== ready.image) {
          videoOk = false;
          setMoment("unavailable");
        }
        return;
      }
      b.draw(source, ready.layout, null);
      last = { source, t, view: now };
      // Where the path is now, on the map.
      const dot = mapDot.current;
      if (dot) {
        dot.setAttribute("cx", String((wrap(now.yaw) + 180) / 360));
        dot.setAttribute("cy", String((90 - now.pitch) / 180));
      }
      if (v && live && clockText.current) clockText.current.textContent = clock(v.currentTime);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      gone = true;
      mc.removeEventListener("webglcontextlost", onLost);
      pc.removeEventListener("webglcontextlost", onLost);
      clearTimeout(renew);
      cancelAnimationFrame(raf);
      a.destroy();
      b.destroy();
    };
    // shownAt reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, end, begin, middle, fresh]);

  // Stop following when the dialog closes.
  useEffect(() => () => look.current.stop?.abort(), []);

  const stopTurning = () => cancelAnimationFrame(turning.current);
  useEffect(() => () => cancelAnimationFrame(turning.current), []);

  /** Turn to look at a spot, quickly rather than at once, so it's clear which way the view went. */
  const turnTo = (to: { yaw: number; pitch: number }) => {
    stopTurning();
    const from = viewRef.current;
    const yaw = wrap(to.yaw - from.yaw), pitch = clamp(to.pitch, -90, 90) - from.pitch;
    if (reducedMotion()) return setView((v) => ({ ...v, yaw: wrap(from.yaw + yaw), pitch: from.pitch + pitch }));
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 300), eased = 1 - (1 - k) ** 3;
      setView((v) => ({ ...v, yaw: wrap(from.yaw + yaw * eased), pitch: from.pitch + pitch * eased }));
      if (k < 1) turning.current = requestAnimationFrame(step);
    };
    turning.current = requestAnimationFrame(step);
  };

  // Scrolling zooms; a trackpad pinch arrives as a scroll with ctrl held, in small steps.
  useEffect(() => {
    const c = main.current;
    if (!ready || !c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelAnimationFrame(turning.current);
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      setView((v) => zoomed(v, v.fov * Math.exp(delta * (e.ctrlKey ? 0.01 : 0.0015))));
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [ready, fresh]);

  const onPress = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    stopTurning();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b] = [...pointers.current.values()];
    gesture.current = b
      ? { x: e.clientX, y: e.clientY, view: viewRef.current, moved: true, spread: Math.hypot(a.x - b.x, a.y - b.y) }
      : { x: e.clientX, y: e.clientY, view: viewRef.current, moved: false };
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const [a, b] = [...pointers.current.values()];
    // Two fingers pinch to zoom.
    if (g.spread && b) return setView(zoomed(g.view, (g.view.fov * g.spread) / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))));
    if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < CLICK_SLOP) return;
    // A path aims the view; tilt and zoom still apply.
    if (pathRef.current || following.stage === "following") return;
    g.moved = true;
    // Dragging moves the picture under the pointer, so the view turns the other way.
    const perPixel = g.view.fov / e.currentTarget.getBoundingClientRect().width;
    setView(turned(g.view, -(e.clientX - g.x) * perPixel, (e.clientY - g.y) * perPixel));
  };

  const onRelease = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    const rest = [...pointers.current.values()][0];
    if (rest) {
      gesture.current = { x: rest.x, y: rest.y, view: viewRef.current, moved: true };
      return;
    }
    gesture.current = null;
    if (g && !g.moved && e.type === "pointerup") {
      const box = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width, y = (e.clientY - box.top) / box.height;
      if (following.stage === "picking") void pickHere(x, y);
      else if (!pathRef.current && following.stage !== "following") turnTo(viewAngles(viewRef.current, box.width / box.height, x, y));
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (following.stage === "picking" && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      return void pickHere(0.5, 0.5);
    }
    if (following.stage === "picking" && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return setFollowing({ stage: "idle" });
    }
    const step = e.shiftKey ? 1 : 5;
    const keys: Record<string, (v: View) => View> = {
      ArrowLeft: (v) => turned(v, -step, 0),
      ArrowRight: (v) => turned(v, step, 0),
      ArrowUp: (v) => turned(v, 0, step),
      ArrowDown: (v) => turned(v, 0, -step),
      "+": (v) => zoomed(v, v.fov - step),
      "=": (v) => zoomed(v, v.fov - step),
      "-": (v) => zoomed(v, v.fov + step),
    };
    const turn = keys[e.key];
    if (!turn) return;
    // A path aims the view; tilt and zoom still apply.
    if ((pathRef.current || following.stage === "following") && e.key.startsWith("Arrow")) return;
    e.preventDefault();
    stopTurning();
    setView(turn);
  };

  const mapSpot = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return panoramaAngles((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
  };

  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => setMoment("paused"));
    else v.pause();
  };

  // Turning the frame keeps its long side's angle, so it frames as much as before
  // and a portrait isn't stretched top to bottom. The zoom is the angle across.
  const turn = (next: Orientation) => {
    if (next === orientation) return;
    const factor = next === "portrait" ? 9 / 16 : 16 / 9;
    const across = (deg: number) => (2 * Math.atan(Math.tan((deg * Math.PI) / 360) * factor) * 180) / Math.PI;
    setView((v) => ({ ...v, fov: Math.round(clamp(across(v.fov), FOV[0], FOV[1])) }));
    setOrientation(next);
  };

  const outline = useMemo(() => frameOutline(view, aspect), [view, aspect]);
  // Following, or about to: the aim can't be saved until it is done.
  const busy = following.stage === "loading" || following.stage === "following";
  const steering = !!path || following.stage === "following";
  // The path on the map, broken where it crosses behind the camera.
  const trail = useMemo(() => {
    const lines: { x: number; y: number }[][] = [];
    for (const p of path ?? []) {
      const at = { x: (wrap(p.yaw) + 180) / 360, y: (90 - p.pitch) / 180 };
      const line = lines[lines.length - 1];
      const prev = line?.[line.length - 1];
      if (!prev || Math.abs(at.x - prev.x) > 0.5) lines.push([at]);
      else line.push(at);
    }
    return lines.filter((l) => l.length > 1);
  }, [path]);

  /** The aim as kept: with a path, it is where the path starts, so saving again changes nothing. */
  const aimed = (): View => {
    const v = roundView(view);
    if (!path) return v;
    const at = viewAt(v, path, begin);
    return { ...v, yaw: pathAngle(at.yaw, true), pitch: pathAngle(at.pitch), roll: pathAngle(at.roll, true) };
  };

  /** Load the detector if need be, then wait for a click on who to follow: over the whole moment, or from where it is paused on. */
  const startPicking = async (whole: boolean) => {
    setPickNote("");
    video.current?.pause();
    if (!follower.current) {
      setFollowing({ stage: "loading" });
      try {
        follower.current = await loadFollower();
      } catch (e) {
        return setFollowing({ stage: "failed", detail: e instanceof Error ? e.message : "The detector couldn't be loaded." });
      }
    }
    setFollowing({ stage: "picking", whole });
  };

  /** Pick what is at (x, y) on the view, then follow it through the moment, or from here on. */
  const pickHere = async (x: number, y: number) => {
    const v = video.current, f = follower.current, layout = ready?.layout;
    if (following.stage !== "picking" || !v || !f || !layout || moment === "unavailable") return;
    const whole = following.whole;
    v.pause();
    const seen = shownAt(v.currentTime);
    const picked = await pickAt(f, v, layout, seen, aspect, x, y).catch(() => null);
    if (!picked) return setPickNote("Nothing the detector knows is there. Click a person, or a thing like a bike, a board or a kite.");
    setPickNote("");
    const first = picked.point;
    const keep = whole ? [] : (pathRef.current ?? []).filter((p) => p.t < first.t - 1e-3);
    const total = Math.floor(((whole ? first.t - begin : 0) + (end - first.t)) * PATH_RATE);
    const stop = new AbortController();
    look.current = { aim: { ...viewRef.current, yaw: first.yaw, pitch: first.pitch, roll: first.roll }, box: picked.box, stop };
    let done = 0;
    setFollowing({ stage: "following", done, total, kind: picked.kind });
    const onLook = (p: PathPoint, box: Box | null) => {
      look.current.aim = { ...viewRef.current, yaw: p.yaw, pitch: p.pitch, roll: p.roll };
      look.current.box = box;
      done++;
      setFollowing((s) => (s.stage === "following" ? { ...s, done } : s));
    };
    const common = { follower: f, video: v, layout, up: picked.up, from: first, kind: picked.kind, signal: stop.signal, onLook };
    try {
      const back = whole ? await follow({ ...common, to: begin }) : { points: [], missed: [], boxes: [] };
      const ahead = await follow({ ...common, to: end });
      const followedPath = [...keep, ...back.points.reverse(), first, ...ahead.points];
      if (followedPath.length < 2) {
        setFollowing({ stage: "idle" });
        return setPickNote("That is the moment's last frame. Pause earlier to follow them from there.");
      }
      boxes.current = [
        ...boxes.current.filter((s) => s.t < first.t - 1e-3 && !whole),
        ...back.boxes.reverse(),
        { t: first.t, box: picked.box },
        ...ahead.boxes,
      ];
      setPath(followedPath);
      setFollowed({ kind: picked.kind, lost: lostStretches([...back.missed, ...ahead.missed]) });
      setFollowing({ stage: "idle" });
      v.currentTime = keep.length ? first.t : begin;
      if (!reducedMotion()) void v.play().catch(() => {});
    } catch (e) {
      const stopped = e instanceof DOMException && e.name === "AbortError";
      setFollowing(stopped ? { stage: "idle" } : { stage: "failed", detail: e instanceof Error ? e.message : "Following stopped." });
    } finally {
      look.current = { aim: null, box: null, stop: null };
    }
  };

  /** Tilt the picture; a path's points all turn by the same amount, so it stays as level as before. */
  const tilt = (roll: number) => {
    const by = roll - viewRef.current.roll;
    setView((v) => ({ ...v, roll }));
    if (pathRef.current) setPath(pathRef.current.map((p) => ({ ...p, roll: pathAngle(p.roll + by, true) })));
  };

  /** Back to one aim: where the path looked at the moment it is on. */
  const stopFollowing = () => {
    const v = video.current;
    const at = shownAt(v ? v.currentTime : middle);
    setView((x) => ({ ...x, yaw: pathAngle(at.yaw, true), pitch: pathAngle(at.pitch), roll: pathAngle(at.roll, true) }));
    setPath(null);
    setFollowed(null);
    boxes.current = [];
  };

  const render = async () => {
    setSending(true);
    setError("");
    const kept = aimed();
    const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/renders360`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...request,
        start: begin,
        end,
        size: SIZES[orientation][quality],
        view: kept,
        ...(path ? { path: pathFor(path, { start: begin, end }) } : {}),
      }),
    }).catch(() => null);
    const body = r ? ((await r.json().catch(() => ({}))) as { id?: string; status?: string; error?: string; detail?: string }) : {};
    setSending(false);
    if (!r?.ok || !body.id) return setError(body.detail ?? "The render couldn't be started. Try again.");
    onStarted({ id: body.id, view: kept, path });
  };

  return (
    <Dialog
      title={onAimed ? "Aim the 360 clip" : "Render from the 360 original"}
      icon={<Orbit className="w-5 h-5" />}
      size="lg"
      onClose={onClose}
      description={
        onAimed
          ? `Aim on the preview. The clip shows this way in the editor, the whole clip long; rendering makes it at full quality from ${original ?? "the camera original"} for the export. The render plays in the clip's place and stays with it, outside the library and Drive.`
          : `Aim on the preview, then ${clock(begin)} to ${clock(end)} is rendered at full quality from ${original ?? "the camera original"}. It takes a few minutes, then joins the project and the library, and goes in Drive next to the original.`
      }
      footer={
        <>
          <button className={btnSecondary} onClick={onClose}>
            Cancel
          </button>
          {onAimed && (
            <button className={renderable ? btnSecondary : btnPrimary} disabled={!ready || unpainted || sending || busy} onClick={() => onAimed(aimed(), path)} data-autofocus={renderable ? undefined : true}>
              Save aim
            </button>
          )}
          {renderable && (
            <button className={btnPrimary} disabled={!ready || unpainted || sending || busy} onClick={() => void render()} data-autofocus>
              {sending && <Loader2 className="w-4 h-4 animate-spin" />} {onAimed ? "Save and render" : "Render"}
            </button>
          )}
        </>
      }
    >
      <div className="mt-4 space-y-4">
        {span.end - span.start > RENDER_MAX_SECONDS &&
          (onAimed ? (
            <p className="text-body-sm text-muted">
              The aim holds for the whole clip; its first 2 minutes play here. A render covers up to 2 minutes, so cut the clip to render a piece of it.
            </p>
          ) : (
            <p className="text-body-sm text-muted">This moment is longer than 2 minutes, so its first 2 minutes are rendered.</p>
          ))}
        {frame === "loading" && (
          <p className="text-body-sm text-muted inline-flex items-center gap-2" role="status">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading the preview…
          </p>
        )}
        {frame === "failed" && <p role="alert" className="text-body-sm text-danger">The preview frame couldn't be loaded, so this pick can't be aimed here.</p>}
        {typeof frame === "object" && !frame.layout && (
          <p role="alert" className="text-body-sm text-danger">
            This preview isn't a 360 frame this app can read ({frame.pixels.width}x{frame.pixels.height}), so it can't be aimed here.
          </p>
        )}
        {unpainted && <p role="alert" className="text-body-sm text-danger">This browser can't draw the 360 view, so this pick can't be aimed here.</p>}
        {ready && (
          // One layout for both shapes, its parts rearranged by class, so the
          // canvases are never remounted when the shape changes.
          <div className={portrait ? "flex gap-5 items-start" : "space-y-4"}>
            <div className={portrait ? "shrink-0" : ""}>
              <div className="relative">
                <canvas
                  key={fresh}
                  ref={main}
                  tabIndex={0}
                  aria-label={
                    following.stage === "picking"
                      ? "What the render will show. Click who to follow, or press Enter to follow what is in the middle."
                      : "What the render will show. Drag to look around, click a spot to turn to it, scroll to zoom. Arrow keys turn, plus and minus zoom."
                  }
                  className={`block rounded-sm bg-black ${following.stage === "picking" ? "cursor-crosshair" : steering ? "cursor-default" : "cursor-grab active:cursor-grabbing"} touch-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}
                  style={portrait ? { height: "min(440px, 58vh)", aspectRatio: "9 / 16" } : { width: "100%", aspectRatio: "16 / 9" }}
                  onPointerDown={onPress}
                  onPointerMove={onMove}
                  onPointerUp={onRelease}
                  onPointerCancel={onRelease}
                  onKeyDown={onKey}
                />
                {steering && (
                  <div
                    ref={boxEl}
                    aria-hidden
                    className="pointer-events-none absolute rounded-md border-2 border-dashed"
                    style={{ display: "none", borderColor: FOLLOWED, backgroundColor: `${FOLLOWED}26` }}
                  />
                )}
                {moment !== "unavailable" && (
                  <div className="absolute left-2 bottom-2 flex items-center gap-1 rounded-sm bg-black/60 py-0.5 pl-0.5 pr-2 text-fine text-white tabular-nums">
                    <button
                      type="button"
                      className="p-1 rounded-sm hover:bg-white/15 disabled:opacity-60"
                      aria-label={moment === "playing" ? "Pause the moment" : "Play the moment"}
                      disabled={moment === "loading" || following.stage === "following"}
                      onClick={togglePlay}
                    >
                      {moment === "loading" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : moment === "playing" ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    </button>
                    <span ref={clockText}>{clock(begin)}</span>
                  </div>
                )}
              </div>
              <p className="mt-1 text-fine text-faint" style={portrait ? { maxWidth: "calc(min(440px, 58vh) * 9 / 16)" } : undefined}>
                {following.stage === "picking"
                  ? "Click who to follow. Pause first on a frame where they are clear."
                  : steering
                  ? "The view follows the path here. Scroll to zoom."
                  : moment === "unavailable"
                  ? "The moment couldn't be played here, so this is one frame from its middle. Drag to look around, click a spot to turn to it."
                  : "Drag to look around, click a spot to turn to it, scroll to zoom."}
              </p>
            </div>
            <div className={portrait ? "flex-1 min-w-0 space-y-4" : "flex gap-5 items-start"}>
              <div className={portrait ? "" : "w-[240px] shrink-0"}>
                <p className="text-fine text-muted mb-1">{steering ? "All around the camera, with the path." : "All around the camera. Tap to aim."}</p>
                <div className="relative">
                  <canvas
                    key={fresh}
                    ref={map}
                    aria-label={steering ? "Map of everything around the camera, with the path the view follows" : "Map of everything around the camera, with the frame outlined: tap to aim"}
                    className={`block w-full rounded-sm bg-black ${steering ? "" : "cursor-crosshair"} touch-none`}
                    style={{ aspectRatio: "2 / 1" }}
                    onPointerDown={(e) => {
                      if (steering) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      mapPress.current = { x: e.clientX, y: e.clientY, moved: false };
                      turnTo(mapSpot(e));
                    }}
                    onPointerMove={(e) => {
                      const p = mapPress.current;
                      if (!p) return;
                      if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < CLICK_SLOP) return;
                      p.moved = true;
                      stopTurning();
                      const spot = mapSpot(e);
                      setView((v) => ({ ...v, ...spot }));
                    }}
                    onPointerUp={() => (mapPress.current = null)}
                    onPointerCancel={() => (mapPress.current = null)}
                  />
                  <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none">
                    {trail.map((line, i) => (
                      <g key={`t${i}`}>
                        <polyline points={line.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="black" strokeOpacity={0.5} strokeWidth={3} vectorEffect="non-scaling-stroke" />
                        <polyline points={line.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={FOLLOWED} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                      </g>
                    ))}
                    {steering && <circle ref={mapDot} r={0.012} fill="white" stroke="black" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
                    {!steering && outline.map((line, i) => (
                      <g key={i}>
                        <polyline points={line.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="black" strokeOpacity={0.5} strokeWidth={3} vectorEffect="non-scaling-stroke" />
                        <polyline points={line.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="white" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                      </g>
                    ))}
                  </svg>
                </div>
                {ready.layout === "front_only" && (
                  <p className="mt-1 text-fine text-faint">This preview holds only the front lens, so what's behind the camera is dark here. The render uses both lenses.</p>
                )}
              </div>
              <div className={portrait ? "space-y-3" : "flex-1 min-w-0 space-y-3"}>
                {shape ? (
                  <p className="text-fine text-muted">{shape.says}</p>
                ) : (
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
                )}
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
                    min={FOV[0]}
                    max={FOV[1]}
                    step={1}
                    value={Math.round(view.fov)}
                    onChange={(e) => setView((v) => zoomed(v, Number(e.target.value)))}
                  />
                </label>
                <div className="text-fine text-muted">
                  <div className="flex h-5 items-center justify-between">
                    <label htmlFor={tiltId}>Tilt · {Math.round(view.roll)}°</label>
                    {view.roll !== 0 && !steering && (
                      <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => tilt(0)}>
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
                    disabled={following.stage === "following"}
                    onChange={(e) => tilt(Number(e.target.value))}
                  />
                </div>
                {canFollow && moment !== "unavailable" ? (
                  <div className="space-y-2 border-t border-border pt-3 text-fine text-muted">
                    {following.stage === "following" ? (
                      <>
                        <div className="flex items-center justify-between gap-2" role="status">
                          <span className="inline-flex items-center gap-1.5">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Following {kindName(following.kind)} · {Math.round((100 * following.done) / Math.max(1, following.total))}%
                          </span>
                          <button className={btnSecondary} onClick={() => look.current.stop?.abort()}>
                            Stop
                          </button>
                        </div>
                        <div className="h-1 overflow-hidden rounded-full bg-surface-sunken" aria-hidden>
                          <div className="h-full bg-primary" style={{ width: `${(100 * following.done) / Math.max(1, following.total)}%` }} />
                        </div>
                      </>
                    ) : following.stage === "loading" ? (
                      <p className="inline-flex items-center gap-1.5" role="status">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading the detector, about 54 MB the first time…
                      </p>
                    ) : following.stage === "picking" ? (
                      <div className="flex items-center justify-between gap-2" role="status">
                        <span>{following.whole ? "Click who to follow on the view." : "Click them on the view to follow them again from here."}</span>
                        <button className={btnSecondary} onClick={() => setFollowing({ stage: "idle" })}>
                          Back
                        </button>
                      </div>
                    ) : path ? (
                      <>
                        <p>
                          The view follows {followed ? kindName(followed.kind) : "the path"} through the moment, here and in the render.
                          {followed && followed.lost.length > 0 && (
                            <>
                              {" "}
                              Lost {followed.lost.map((l) => `${clock(l.from)} to ${clock(l.to)}`).join(", ")}: the view held still there. Pause where they are clear again and follow them from there.
                            </>
                          )}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button className={btnSecondary} onClick={() => void startPicking(false)}>
                            <Crosshair className="w-3.5 h-3.5" /> Follow again from here
                          </button>
                          <button className={btnSecondary} onClick={stopFollowing}>
                            Hold still instead
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p>The view holds still on the camera for the whole moment, as aimed here. Or it can follow someone.</p>
                        <button className={btnSecondary} onClick={() => void startPicking(true)}>
                          <Crosshair className="w-3.5 h-3.5" /> Follow someone
                        </button>
                      </>
                    )}
                    {pickNote && <p role="alert" className="text-danger">{pickNote}</p>}
                    {following.stage === "failed" && <p role="alert" className="text-danger">{following.detail}</p>}
                  </div>
                ) : (
                  <p className="text-fine text-faint">The view holds still on the camera for the whole moment, as aimed here.</p>
                )}
              </div>
            </div>
          </div>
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
