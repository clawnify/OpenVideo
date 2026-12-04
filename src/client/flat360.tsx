// A 360 preview as the editor shows it everywhere: flat, through the clip's
// aim, by the same lens model the aim dialog and the render use
// (src/shared/camera360.ts). Never the camera's two lenses side by side.
//
// FlatView360 draws a playing video live on its own canvas (the player, the
// crop and stack editors). flatStill draws one frame on a canvas shared by
// every thumbnail and hands back a picture of it (the timeline, the library).

import { useEffect, useRef, useState } from "react";
import { drawView, layoutOf, type Pixels, type View } from "../shared/camera360";
import { viewAt, type Aim, type PathPoint } from "../shared/path360";
import { glPainter, stillPainter, type Painter } from "./view360";

/** A frame from this app's own origin, so a canvas may read it; the video host's frames can't be. */
export const stillUrl = (assetId: string, t: number, height?: number) =>
  `/api/assets/${encodeURIComponent(assetId)}/still?t=${Math.max(0, t).toFixed(1)}${height ? `&h=${height}` : ""}`;

function cardPainter(c: HTMLCanvasElement): Painter | null {
  try {
    return glPainter(c);
  } catch {
    return null;
  }
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function pixelsOf(img: HTMLImageElement): Pixels | null {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height);
  return { data: d.data, width: c.width, height: c.height };
}

/**
 * The clip's video drawn flat through `view`, in the render's shape, which the
 * canvas's own object-fit and object-position then place in its box as a video
 * would be. The video stays where its owner put it (the player's clock and
 * sound) but unseen; until it has a frame, or where its host won't let a page
 * read one, the still from this app's origin is drawn instead.
 */
export function FlatView360({
  media,
  view,
  still,
  stillAt,
  shape,
  ...canvas
}: {
  /** The clip's video element, once mounted. Read on every frame, so it may change. */
  media: () => HTMLVideoElement | null | undefined;
  /** Turned along its path as the video plays, when the clip follows someone (shared/path360.ts). */
  view: Aim;
  /** A frame of the same moment, from stillUrl. */
  still: string;
  /** The still's time in the video: where a path is when the still is drawn. */
  stillAt?: number;
  /** The render's shape (renderShape): the picture is drawn in these proportions, whatever the box. */
  shape: { width: number; height: number };
} & React.CanvasHTMLAttributes<HTMLCanvasElement>) {
  const ref = useRef<HTMLCanvasElement>(null);
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const viewRef = useRef(view);
  viewRef.current = view;
  const stillAtRef = useRef(stillAt ?? 0);
  stillAtRef.current = stillAt ?? 0;
  const aspect = shape.width / shape.height;
  // Bumped when the graphics card takes the canvas's context back: a new canvas is drawn on.
  const [fresh, setFresh] = useState(0);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    let dead = false;
    let painter = cardPainter(c);
    const born = performance.now();
    let renew = 0;
    // A lost context never returns to its canvas, which the browser then paints
    // as broken. Wait a moment before a new one when this one went at once, so a
    // card that keeps failing isn't asked again on every frame.
    const onLost = () => {
      if (dead) return;
      renew = window.setTimeout(() => setFresh((n) => n + 1), performance.now() - born < 2000 ? 2000 : 0);
    };
    c.addEventListener("webglcontextlost", onLost);
    const img = new Image();
    img.src = still;
    let videoOk = !!painter;
    let last: { source: unknown; t: number; view: Aim | null; path?: PathPoint[]; w: number; h: number } = { source: null, t: NaN, view: null, w: 0, h: 0 };
    let raf = 0;
    // Without WebGL: the still alone, drawn by the processor at a size it can keep up with.
    if (!painter) {
      void loadImage(still).then((loaded) => {
        const px = loaded && pixelsOf(loaded);
        if (!dead && px) painter = stillPainter(c, px);
      });
    }
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (!painter) return;
      // Enough pixels to cover the box in the render's proportions; CSS fits or fills it.
      const box = Math.max(c.clientWidth, c.clientHeight * aspect, 1);
      const w = Math.max(1, Math.round(box * painter.density));
      const h = Math.max(1, Math.round((box / aspect) * painter.density));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const v = mediaRef.current();
      const live = videoOk && !!v && v.readyState >= 2 && v.videoWidth > 0;
      // A frame being sought isn't decoded yet: draw it once it is.
      if (live && v.seeking) return;
      const source = live ? v : img.complete && img.naturalWidth ? img : null;
      if (!source) return;
      const layout = live ? layoutOf(v.videoWidth, v.videoHeight) : layoutOf(img.naturalWidth, img.naturalHeight);
      if (!layout) return;
      const t = live ? v.currentTime : -1;
      const base = viewRef.current, path = base.path;
      if (source === last.source && t === last.t && base === last.view && path === last.path && w === last.w && h === last.h) return;
      if (!painter.draw(source, layout, viewAt(base, path, live ? t : stillAtRef.current))) {
        // The host doesn't let this page read the video's frames: the still it is.
        if (live) videoOk = false;
        return;
      }
      last = { source, t, view: base, path, w, h };
    };
    raf = requestAnimationFrame(tick);
    return () => {
      dead = true;
      c.removeEventListener("webglcontextlost", onLost);
      clearTimeout(renew);
      cancelAnimationFrame(raf);
      painter?.destroy();
    };
  }, [still, aspect, fresh]);

  return <canvas key={fresh} ref={ref} {...canvas} />;
}

// One canvas on the graphics card for every thumbnail: a browser allows only
// a handful at once, and a timeline can show hundreds of frames.
let shared: { canvas: HTMLCanvasElement; painter: Painter | null } | null = null;
let line: Promise<unknown> = Promise.resolve();
const made = new Map<string, Promise<string | null>>();
const MADE_MAX = 600;

/** How big a thumbnail is drawn: the render's shape, small. */
const THUMB = { landscape: { width: 320, height: 180 }, portrait: { width: 180, height: 320 } };

/**
 * A frame of a 360 preview drawn flat through `view`, in the render's shape,
 * as a picture's address; the frame as it is when it isn't a 360 frame, and
 * null when it can't be had. Made once per frame and aim.
 */
export function flatStill(src: string, view: View, portrait: boolean): Promise<string | null> {
  const size = portrait ? THUMB.portrait : THUMB.landscape;
  const key = `${src}|${view.yaw},${view.pitch},${view.roll},${view.fov}|${size.width}x${size.height}`;
  const had = made.get(key);
  if (had) return had;
  const making = (async () => {
    const img = await loadImage(src);
    if (!img) return null;
    const layout = layoutOf(img.naturalWidth, img.naturalHeight);
    if (!layout) return src;
    const turn = line.then(async () => {
      // A context the card took back stays lost: a new canvas for it.
      if (!shared || shared.painter?.lost?.()) {
        const canvas = document.createElement("canvas");
        shared = { canvas, painter: cardPainter(canvas) };
      }
      const { canvas, painter } = shared;
      canvas.width = size.width;
      canvas.height = size.height;
      if (painter) {
        if (!painter.draw(img, layout, view)) return null;
      } else {
        // Without WebGL, the same rays on the processor.
        const g = canvas.getContext("2d");
        const px = g && pixelsOf(img);
        if (!g || !px) return null;
        const out = g.createImageData(size.width, size.height);
        drawView(px, layout, view, { data: out.data, width: out.width, height: out.height });
        g.putImageData(out, 0, 0);
      }
      // Read in the same task as the draw: the card's picture is cleared once it's shown.
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
      // Drawn as the context went: a blank picture, not to be kept. Asked again, it's drawn again.
      if (painter?.lost?.()) {
        if (made.get(key) === making) made.delete(key);
        return null;
      }
      return blob ? URL.createObjectURL(blob) : null;
    });
    line = turn.catch(() => undefined);
    return turn;
  })();
  made.set(key, making);
  // Forget the oldest beyond the cap, and give back its picture.
  if (made.size > MADE_MAX) {
    const [oldest, url] = made.entries().next().value as [string, Promise<string | null>];
    made.delete(oldest);
    void url.then((u) => u?.startsWith("blob:") && URL.revokeObjectURL(u));
  }
  return making;
}

/**
 * A 360 preview's frame as a flat picture, for a thumbnail. Fetched only once
 * it's near the screen, and dark until drawn, never the two lenses.
 */
export function Still360({
  assetId,
  t,
  view,
  portrait,
  fit = "cover",
  className,
  style,
}: {
  assetId: string;
  t: number;
  /** Turned along its path to `t`, when the clip follows someone. */
  view: Aim;
  /** The render's shape: tall in a tall video. */
  portrait: boolean;
  fit?: "cover" | "contain";
  className?: string;
  style?: React.CSSProperties;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || near) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "300px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [near]);
  const src = stillUrl(assetId, t, 360);
  // A clip that follows someone looks where its path is at this frame.
  const shown = viewAt(view, view.path, t);
  useEffect(() => {
    if (!near) return;
    let live = true;
    void flatStill(src, shown, portrait).then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
    // The aim by value: a new object with the same numbers is the same picture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, src, shown.yaw, shown.pitch, shown.roll, shown.fov, portrait]);
  return (
    <div ref={box} className={className} style={{ ...style, background: "#18181b" }}>
      {url && <img src={url} alt="" className={`w-full h-full ${fit === "contain" ? "object-contain" : "object-cover"}`} />}
    </div>
  );
}
