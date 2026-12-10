import { ReframeDialog } from "./reframe";
import { AssistantPanel, JobStatus, canonical, useAsk } from "./assistant";
import { VideoSwitcher, useProjectVideos } from "./videos";
import { embedded, openChat, openInDashboard, reportLocation, useChatCommands, useChatContext, useHostChanges } from "@clawnify/app/client";
import { MOTION_INSTALL_URL, dashboardOpenUrl, frameDataUri, graphicLength, graphicReturn, withoutGraphicReturn, type MotionApp } from "./motion";
// Footage edit projects — the timeline editor over EDL documents.
//
// Layout (the classic four-region editor grid): left rail (Media / Audio /
// Text — exactly what the EDL supports, nothing else), center player, right
// context inspector, full-width timeline below. The preview shows cuts,
// layout and timing via stacked <video>/<img>/DOM elements on one master
// clock; pixel-exact rendering (fonts, encoder) is the export's job.
//
// All edits are pure transforms over the EDL (the main track is an ordered
// array — reordering is a splice, splitting is two trims), saved with a
// debounced PUT; validation errors surface with their JSON pointer.

import { SharedHighlights, highlightAsset } from "./library-highlights";
import { Clip360, isPreview360, useRenders360, type Render } from "./render360";
import { DEFAULT_VIEW, isInsta360Preview, renderIds, renderShape, renderState, withRenders } from "../shared/render360";
import { withPath, type Aim, type PathPoint } from "../shared/path360";
import { layoutOf, type View } from "../shared/camera360";
import { FlatView360, Still360, stillUrl } from "./flat360";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { blockHeight, fitTop, lineStep, wrapLines } from "../shared/textLayout";
import { keepEdgeFades, splitClip } from "../shared/split";
import { edgeScroll } from "./edge-scroll";
import { useSoundtrack } from "./use-soundtrack";
import { moveMain } from "../shared/move-main";
import { nearBeat, placedGuides, mergeGuides, visibleGuides, type MusicGuide, type MusicMap } from "../shared/music-map";
import { drawnStroke, maxStrokeWidth, outlineShadow } from "../shared/outline";
import {
  DEFAULT_CAPTIONS,
  captionChars,
  captionText,
  captionTimeline,
  type CaptionLine,
  type CaptionStyle,
  type ProjectCaptions,
} from "../shared/captions";
import { parseVtt, type Cue } from "../shared/transcript";
import { fadeGain, heardFor } from "../shared/fade";
import { sharedPrefix } from "../shared/names";
import { isHighlight, marksIn, trimSnapper, type Range } from "../shared/highlight-marks";
import { repeatPasses } from "../shared/passes";
import { playbackVerdict } from "../shared/playback";
import {
  DEFAULT_TRANSITION_SECONDS,
  MAX_TRANSITION_SECONDS,
  TRANSITION_GROUPS,
  layOut,
  transitionLook,
  transitionName,
  type Transition,
  type TransitionType,
} from "../shared/transition";
import { ADJUST_KEYS, adjustSteps, cleanAdjust, type Adjust, type AdjustKey } from "../shared/adjust";
import {
  FULL,
  cropToRatio,
  croppedShape,
  isFull,
  moveCrop,
  placeClip,
  resizeCrop,
  sideBySide,
  stackHalves,
  tidyCrop,
  type Crop,
  type Handle,
} from "../shared/crop";
import {
  CENTRE,
  FORMAT_PRESETS,
  coverOverflow,
  dragAnchor,
  parseRatio,
  presetFor,
  ratioLabel,
  reshape,
  sameShape,
  sizeFor,
  type Anchor,
} from "../shared/format";
import { MAX_FORMATS, addFormat, findFormat, formatView, liftView, removeFormat, wholeShotClips, type Format } from "../shared/formats";
import {
  Captions as CaptionsIcon,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Check,
  ChevronDown,
  ChevronRight,
  Crop as CropIcon,
  Cloud,
  Download,
  FilePlus,
  FileVideo,
  Film,
  Layers,
  Folder,
  Image as ImageIcon,
  Link2,
  Loader2,
  MessageSquare,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
  Type as TypeIcon,
  Upload,
  X,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  ArrowUpDown,
  Rows2,
  Library,
  FolderOpen,
  Share,
  MoveVertical,
  MoveHorizontal,
} from "lucide-react";
import {
  ConfirmDialog,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Dialog,
  EmptyState,
  Kbd,
  Command,
  CommandGroup,
  CommandItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SelectTrigger,
  btnDanger,
  btnGhost,
  btnIcon,
  btnPrimary,
  btnSecondary,
  card,
  stretch,
} from "./ui";
import { cancelUpload, onUploaded, retryUpload, startUpload, useUploads, type UploadItem } from "./uploads";

// ── shared shapes (validated server-side; these are view types) ─────────────

export interface Asset {
  id: string;
  key: string;
  name: string;
  content_type: string;
  size: number;
  /** Seconds, probed client-side at upload (null for legacy/images). */
  duration?: number | null;
  /** Set when the footage lives on the media service rather than in storage. */
  media_uid?: string | null;
  /** Its highlights' in and out, in seconds, earliest first. */
  highlights?: Range[];
}

/** A clip from one of the project's Drive folders. The log here is its short form. */
interface FootageItem {
  source_kind?: "drive" | "library";
  id: string;
  name: string;
  /** Where it sits, the shared folder's own name first: "Day 1/Cam B". */
  folder: string;
  status: "waiting" | "importing" | "ready" | "failed";
  error: string | null;
  /** Set while it waits on Google Drive: when it is tried again. */
  retry_at?: string | null;
  /** Set while a file Drive won't hand over whole comes in a piece at a time. */
  received?: { bytes: number; size: number } | null;
  asset: Asset | null;
  log_status: "preparing" | "running" | "done" | "failed" | null;
  log_error: string | null;
  log: { summary: string; kind: "interview" | "stage" | "b-roll" | "other"; quality: "good" | "usable" | "unusable" } | null;
}

interface FootageList {
  sources: { id: string; name: string; url: string }[];
  counts: {
    total: number;
    waiting: number;
    drive_waiting?: number;
    importing: number;
    ready: number;
    failed: number;
    logged: number;
    logging: number;
    log_failed: number;
  };
  /** Why nothing more is starting, when the workspace has hit a limit. */
  imports_paused: string | null;
  logging_paused: string | null;
  items: FootageItem[];
}

/** The clips that can go on the timeline: imported, and so assets. */
const readyFootage = (f: FootageList): Asset[] =>
  f.items.flatMap((i) => (i.status === "ready" && i.asset ? [i.asset] : []));

interface MainVideo {
  gapBefore?: number;
  id: string;
  type: "video";
  src: string;
  trimStart?: number;
  trimEnd?: number;
  /** Play-window seconds from trimStart; wins over trimEnd. */
  duration?: number;
  sourceAudio?: boolean;
  volume?: number;
  fit?: "contain" | "cover";
  /** Which part of a filled frame is kept (shared/format.ts). */
  anchor?: Anchor;
  /** The part of the source kept, cut out before fitting (shared/crop.ts). */
  crop?: Crop;
  /** Colour adjustment, the export's own maths (shared/adjust.ts). */
  adjust?: Adjust;
  /** Two views of the source stacked top and bottom, each filling its half. */
  split?: { top: Crop; bottom: Crop };
  /** This clip's framing in each of the project's other formats (shared/formats.ts). */
  framing?: Record<string, Framing>;
  /** Seconds to fade from and to black (shared/fade.ts). */
  fadeIn?: number;
  fadeOut?: number;
  /** How it comes in from the clip before it (shared/transition.ts). */
  transition?: Transition;
  /** Its render from a 360 camera original, played in its place once done (shared/render360.ts). */
  render360?: { id: string };
  /** Where a clip of a 360 preview looks: the editor shows it flat this way, and its render frames it so. */
  view360?: View;
  /** Where its view turns over time when it follows someone (shared/path360.ts). */
  path360?: PathPoint[];
}
/** How a main clip sits in one format's frame. */
type Framing = Pick<MainVideo, "fit" | "anchor" | "crop" | "split">;
/** Where an overlay sits in one format's frame. */
type Placement = { x: number; y: number; width?: number; fontSize?: number };
interface MainImage {
  gapBefore?: number;
  id: string;
  type: "image";
  src: string;
  duration: number;
  fit?: "contain" | "cover";
  anchor?: Anchor;
  crop?: Crop;
  adjust?: Adjust;
  framing?: Record<string, Framing>;
  /** Seconds to fade from and to black (shared/fade.ts). */
  fadeIn?: number;
  fadeOut?: number;
  transition?: Transition;
}
type MainElement = MainVideo | MainImage;

interface OverlayMedia {
  id: string;
  type: "video" | "image";
  src: string;
  startTime: number;
  duration: number;
  x: number;
  y: number;
  width: number;
  opacity?: number;
  trimStart?: number;
  trimEnd?: number;
  crop?: Crop;
  adjust?: Adjust;
  placement?: Record<string, Placement>;
  /** Seconds to fade from and to transparent, the out ending where it is last seen. */
  fadeIn?: number;
  fadeOut?: number;
  /** A graphic made in OpenMotion: that app and its composition (client/motion.ts). */
  motion?: { app: string; composition: string };
}
interface OverlayText {
  id: string;
  type: "text";
  text: string;
  startTime: number;
  duration: number;
  x: number;
  y: number;
  opacity?: number;
  fontSize: number;
  fontFamily?: "sans" | "serif" | "mono";
  color?: string;
  background?: string;
  /** Outline around the letters, `width` px at output resolution. */
  stroke?: { color: string; width: number };
  align?: "left" | "center" | "right";
  placement?: Record<string, Placement>;
  /** Seconds to fade from and to transparent, the out ending where it is last seen. */
  fadeIn?: number;
  fadeOut?: number;
}
type OverlayElement = OverlayMedia | OverlayText;
interface OverlayTrack {
  id: string;
  hidden?: boolean;
  elements: OverlayElement[];
}

interface AudioElement {
  id: string;
  type: "audio";
  src: string;
  startTime: number;
  duration?: number;
  trimStart?: number;
  trimEnd?: number;
  volume?: number;
  /** Seconds of ramp from silence, and to silence where the clip is last heard (shared/fade.ts). */
  fadeIn?: number;
  fadeOut?: number;
}
interface AudioTrack {
  id: string;
  muted?: boolean;
  elements: AudioElement[];
}

export interface Edl {
  version: 1;
  output: { width: number; height: number; fps: 24 | 30 | 60; background?: string };
  /** More shapes of the same cut, each framed on its own (shared/formats.ts). */
  formats?: Format[];
  main: { elements: MainElement[] };
  overlays?: OverlayTrack[];
  audio?: AudioTrack[];
  /** Project captions, worked out from the clips' transcripts. */
  captions?: ProjectCaptions;
}

type RailTab = "media" | "highlights" | "audio" | "text" | "captions" | "comments";

export interface EditProject {
  id: string;
  /** The project this video belongs to; null for a project's first video. */
  parent_id?: string | null;
  name: string;
  edl: Edl;
  brief: string;
  updated_at: string;
}

interface ExportJob {
  id: number;
  project_id: string;
  status: "exporting" | "completed" | "failed";
  output_url: string | null;
  error: string | null;
  duration: number | null;
  /** The format it renders; null for the main one. */
  format?: string | null;
  created_at: string;
}

interface AnalyzeResult {
  cuts: { start_ms: number; end_ms: number; label: string; keep: boolean }[];
  captions: { start_ms: number; end_ms: number; text: string }[];
  notes: string;
}

// ── small helpers ───────────────────────────────────────────────────────────

async function errJson(r: Response): Promise<{ error?: string; detail?: string; path?: string }> {
  return (await r.json().catch(() => ({}))) as { error?: string; detail?: string; path?: string };
}

export const api = {
  async get<T>(url: string): Promise<T> {
    const r = await fetch(url);
    if (!r.ok) {
      const e = await errJson(r);
      // The status and the service's own code go with the error, so a caller
      // can tell something gone for good from a hiccup.
      throw Object.assign(new Error(e.error || r.statusText), { status: r.status, code: e.error });
    }
    return r.json();
  },
  async send<T>(method: string, url: string, body?: unknown): Promise<T> {
    const r = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) {
      const e = await errJson(r);
      throw new Error(e.detail ? `${e.detail}${e.path ? ` (at ${e.path})` : ""}` : e.error || r.statusText);
    }
    return r.json();
  },
};

// Defaults for text the user burns INTO the video. Document content, not app
// chrome: white on footage and a translucent black box are the legible
// defaults for a caption, and the design tokens do not apply inside a frame.
const DEFAULT_TEXT_COLOR = "#ffffff";
const DEFAULT_TEXT_BOX = "#00000080";
/** What the Stroke controls start from: a black outline at 0 px is "none". */
const DEFAULT_TEXT_STROKE = { color: "#000000", width: 4 };

const rid = () => Math.random().toString(36).slice(2, 10);
/**
 * One URL shape for every asset: the server redirects to app storage or to
 * the media service, and a video element's range requests survive that.
 */
const assetUrl = (a: Asset) => `/api/assets/${encodeURIComponent(a.id)}/source`;

/**
 * Adaptive playback for one media-service source, picture or sound alone. It
 * buffers from `startAt`, where the clip comes in, at a preview's size (from
 * about 480p, never above 720p) rather than the source's 4K: the clips loading
 * behind it share the connection, and a stage needs no more. Sound alone takes
 * the smallest stream. The library is fetched only when such a source actually
 * plays, and Safari needs none of it.
 *
 * `drawable` is for a video whose frames a canvas draws (a 360 clip, drawn
 * flat): hls.js wherever the browser has Media Source, Safari too, since its
 * own player's frames may not be read, and the sharpest stream, since a flat
 * view enlarges part of the picture.
 */
export function MediaVideo({
  asset,
  elementRef,
  startAt = 0,
  as = "video",
  drawable = false,
  ...rest
}: {
  asset: Asset;
  elementRef: (v: HTMLMediaElement | null) => void;
  drawable?: boolean;
  /** Source seconds to buffer from first. Moving it later is the sync loop's job. */
  startAt?: number;
  as?: "video" | "audio";
} & React.VideoHTMLAttributes<HTMLVideoElement>) {
  const ref = useRef<HTMLMediaElement | null>(null);
  const firstStart = useRef(startAt);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    let dead = false;
    let hls: { destroy: () => void } | null = null;
    const from = firstStart.current;

    (async () => {
      const play = await api.get<{ ready: boolean; hls?: string }>(`/api/assets/${asset.id}/playback`);
      if (dead || !play.ready || !play.hls) return;
      const mse = drawable ? (await import("hls.js")).default.isSupported() : false;
      if (dead) return;
      if (!mse && v.canPlayType("application/vnd.apple.mpegurl")) {
        v.src = play.hls;
        if (from > 0) {
          v.addEventListener("loadedmetadata", () => v.currentTime < 0.05 && (v.currentTime = from), { once: true });
        }
        return;
      }
      const { default: Hls } = await import("hls.js");
      if (dead || !Hls.isSupported()) return;
      const instance = new Hls({ startPosition: from, maxBufferLength: 12, maxMaxBufferLength: 24, backBufferLength: 10 });
      instance.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        const heights = data.levels.map((l) => l.height || 0);
        // The tallest rendition at or under `h`, or the smallest there is.
        const upTo = (h: number) => {
          let best = -1;
          heights.forEach((ht, i) => {
            if (ht <= h && (best < 0 || ht > heights[best])) best = i;
          });
          return best >= 0 ? best : heights.indexOf(Math.min(...heights));
        };
        if (as === "audio") {
          instance.autoLevelCapping = upTo(0);
          instance.startLevel = upTo(0);
        } else if (drawable) {
          instance.startLevel = upTo(Infinity);
          instance.currentLevel = upTo(Infinity);
        } else {
          instance.autoLevelCapping = upTo(720);
          instance.startLevel = upTo(480);
        }
      });
      instance.loadSource(play.hls);
      instance.attachMedia(v);
      hls = instance;
    })().catch(() => {
      /* the tile already shows whether the clip is ready */
    });

    return () => {
      dead = true;
      hls?.destroy();
    };
  }, [asset.id, as, drawable]);

  const attach = (m: HTMLMediaElement | null) => {
    ref.current = m;
    elementRef(m);
  };
  return as === "audio" ? (
    <audio ref={attach} {...(rest as React.AudioHTMLAttributes<HTMLAudioElement>)} />
  ) : (
    <video ref={attach} crossOrigin={drawable ? "anonymous" : undefined} {...rest} />
  );
}

/** Whether `at` lies inside what the element has loaded, with a little to spare. */
function isBuffered(m: HTMLMediaElement, at: number): boolean {
  for (let i = 0; i < m.buffered.length; i++) {
    if (at >= m.buffered.start(i) && at <= m.buffered.end(i) - 0.25) return true;
  }
  return false;
}

/**
 * Keep a medium that follows the clock (sound, a cutaway, the other side of a
 * transition) in step with it. A small drift is closed by playing a touch
 * faster or slower, which keeps the buffer; only a real gap is worth a seek,
 * because each seek empties it.
 */
function follow(m: HTMLMediaElement, wanted: number, playing: boolean) {
  const drift = m.currentTime - wanted;
  if (!playing) {
    if (Math.abs(drift) > 0.04 && !m.seeking) m.currentTime = wanted;
    if (m.playbackRate !== 1) m.playbackRate = 1;
    return;
  }
  // Starting up takes a beat, so a voice comes in a little behind its
  // picture. Where the data is already here, jumping costs nothing: do that
  // rather than take seconds to catch up.
  if (Math.abs(drift) > 0.4 || (Math.abs(drift) > 0.08 && isBuffered(m, wanted))) {
    if (!m.seeking) m.currentTime = wanted;
    if (m.playbackRate !== 1) m.playbackRate = 1;
  } else {
    // At most 5% either way: enough to close a cut's few hundredths in a
    // second or two, too little to hear on music.
    const rate = Math.abs(drift) > 0.05 ? Math.min(1.05, Math.max(0.95, 1 - drift)) : 1;
    if (Math.abs(m.playbackRate - rate) > 0.005) m.playbackRate = rate;
  }
}

/** How long the preview waits for a source to load before playing on without it. */
const MAX_HOLD_S = 6;

/** A frame of media-service footage, which beats decoding the video for one. */
export const frameUrl = (a: Pick<Asset, "id">, at = 0) => `/api/assets/${encodeURIComponent(a.id)}/frame?t=${Math.max(0, at).toFixed(1)}`;
const isVideoAsset = (a: Asset) => a.content_type.startsWith("video/");
const isImageAsset = (a: Asset) => a.content_type.startsWith("image/");
const isAudioAsset = (a: Asset) => a.content_type.startsWith("audio/");

function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/** Duration of one main element given known source durations. */
function mainDur(el: MainElement, srcDur: (src: string) => number | undefined): number {
  if (el.type === "image") return el.duration;
  const d = srcDur(el.src);
  if (el.duration !== undefined) {
    // Play-window form: usable even before metadata loads (clamped when known).
    return d === undefined ? el.duration : Math.min(el.duration, Math.max(0, d - (el.trimStart ?? 0)));
  }
  if (d === undefined) return 0;
  return Math.max(0, d - (el.trimStart ?? 0) - (el.trimEnd ?? 0));
}

/**
 * Segments of the main track on the output timeline: end to end, in whole
 * output frames as the export renders them, each with the transition into it
 * around its start (`before` / `after` the cut), shortened to fit as the
 * export does (shared/transition.ts).
 */
type Segment = ReturnType<typeof mainSegments>[number];

function mainSegments(edl: Edl, srcDur: (src: string) => number | undefined) {
  const els = edl.main.elements;
  const { placed } = layOut(
    els.map((el) => mainDur(el, srcDur)),
    els.map((el) => el.transition),
    edl.output.fps,
    els.map((el) => el.gapBefore),
  );
  return els.map((el, i) => ({ el, i, ...placed[i] }));
}

/** Where the cut ends: the last clip's end, in the same whole frames. */
function cutEnd(segments: { start: number; dur: number }[]): number {
  return segments.reduce((end, s) => Math.max(end, s.start + s.dur), 0);
}

// ── media metadata / filmstrip / waveform caches (module-level) ─────────────

const durCache = new Map<string, number>();
const peaksCache = new Map<string, number[]>();

function useSourceDurations(edl: Edl, assets: Asset[]) {
  // `version` is not cosmetic: it is what gives `srcDur` a new identity when a
  // duration lands, which is what invalidates the `segments` memo downstream.
  // Without it a project whose EDL already references an asset at mount (any
  // reopened project, or one an agent wrote) renders every clip at zero length
  // forever, because the cache fills after the memo has already been computed.
  const [version, bump] = useState(0);
  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const resolve = useCallback(
    (src: string): Asset | undefined => (src.startsWith("asset:") ? byId.get(src.slice(6)) : undefined),
    [byId],
  );

  useEffect(() => {
    const srcs = new Set<string>();
    for (const el of edl.main.elements) srcs.add(el.src);
    for (const t of edl.overlays ?? []) for (const el of t.elements) if ("src" in el) srcs.add((el as OverlayMedia).src);
    for (const t of edl.audio ?? []) for (const el of t.elements) srcs.add(el.src);
    for (const src of srcs) {
      if (durCache.has(src)) continue;
      const a = resolve(src);
      if (!a || isImageAsset(a)) continue;
      // Duration is data first (probed at upload); the network probe is only
      // the fallback for legacy assets — and it backfills the row it heals.
      if (typeof a.duration === "number" && a.duration > 0) {
        durCache.set(src, a.duration);
        bump((n) => n + 1);
        continue;
      }
      const media = document.createElement(isAudioAsset(a) ? "audio" : "video");
      media.preload = "metadata";
      media.src = assetUrl(a);
      media.onloadedmetadata = () => {
        durCache.set(src, media.duration);
        bump((n) => n + 1);
        fetch(`/api/assets/${a.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ duration: media.duration }),
        }).catch(() => {});
      };
    }
  }, [edl, resolve]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const srcDur = useCallback((src: string) => durCache.get(src), [version]);
  return { srcDur, resolveAsset: resolve };
}

/**
 * Width of one filmstrip frame on a strip `height` px high: about a landscape
 * frame's shape, in steps of 32 px so moving the track-height slider changes
 * the frames shown only now and then. The same at every clip length and
 * during a trim: a trim shows more or fewer frames, never wider ones.
 */
const stripTile = (height: number) => Math.max(64, Math.round((height * 16) / 9 / 32) * 32);
/** Frames one strip draws at most; past that the rest of a very long clip stays dark. Raise it, or draw only the frames in view, if long masters at high zoom need them. */
const STRIP_MAX = 400;

/**
 * The frames a clip's filmstrip shows. They sit on a grid in the source's own
 * time, one frame per `tile` px at this zoom, so trimming either edge
 * uncovers or hides frames without moving or resampling the ones that stay.
 * `left` is from the clip's left edge; `t` is the source second to show,
 * never past `end` (the source's length, when known).
 */
function stripTiles(from: number, to: number, zoom: number, tile: number, end = Infinity) {
  const step = tile / zoom;
  const first = Math.floor(from / step + 1e-9);
  const last = Math.min(first + STRIP_MAX - 1, Math.max(first, Math.ceil(to / step - 1e-9) - 1));
  const out: { k: number; left: number; t: number }[] = [];
  for (let k = first; k <= last; k++) out.push({ k, left: (k * step - from) * zoom, t: Math.min((k + 0.5) * step, end) });
  return out;
}

/** Decoded frames of browser-decoded footage, by url and tenth of a second, so a trim redraws without decoding again. */
const stripFrames = new Map<string, ImageBitmap>();
const stripKey = (url: string, t: number) => `${url}#${t.toFixed(1)}`;

/** Draw a strip of frames from a video source into a canvas. */
function FilmStrip({ url, from, to, zoom, end, width, height }: {
  url: string; from: number; to: number; zoom: number; end?: number; width: number; height: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  // Bumped as frames decode, to draw them.
  const [decoded, setDecoded] = useState(0);
  const cell = stripTile(height);
  const tiles = useMemo(() => stripTiles(from, to, zoom, cell, end), [from, to, zoom, cell, end]);

  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    for (const tile of tiles) {
      const frame = stripFrames.get(stripKey(url, tile.t));
      if (!frame) continue;
      // Fill the cell without distorting the frame: scale to cover, then take the middle of what does not fit.
      const scale = Math.max(cell / frame.width, height / frame.height);
      const sw = Math.min(frame.width, cell / scale);
      const sh = Math.min(frame.height, height / scale);
      ctx.drawImage(frame, (frame.width - sw) / 2, (frame.height - sh) / 2, sw, sh, tile.left, 0, cell, height);
    }
  }, [url, tiles, cell, width, height, decoded]);

  // Decode only what is missing, and only once the clip stops changing, so a
  // trim in progress does not restart the decoder on every pointer move.
  useEffect(() => {
    const missing = tiles.filter((tile) => !stripFrames.has(stripKey(url, tile.t)));
    if (!missing.length || width < 24) return;
    let dead = false;
    const v = document.createElement("video");
    const timer = setTimeout(() => {
      v.muted = true;
      v.preload = "auto";
      v.src = url;
      v.onloadedmetadata = async () => {
        for (const tile of missing) {
          if (dead) return;
          v.currentTime = Math.min(v.duration - 0.05, tile.t);
          await new Promise<void>((res) => {
            const done = () => (v.removeEventListener("seeked", done), res());
            v.addEventListener("seeked", done);
          });
          if (dead) return;
          stripFrames.set(stripKey(url, tile.t), await createImageBitmap(v));
          setDecoded((n) => n + 1);
        }
      };
    }, 150);
    return () => {
      dead = true;
      clearTimeout(timer);
      v.src = "";
    };
  }, [url, tiles, width]);

  return <canvas ref={ref} width={Math.max(1, width)} height={height} className="w-full h-full rounded-[3px]" />;
}

/**
 * The same strip for media-service footage, from the service's own frames.
 * Decoding a master in the browser to draw ten thumbnails competed with
 * playback for the same bytes, which is part of what made it stutter.
 */
function FrameStrip({ asset, from, to, zoom, height, end, aim, portrait = false }: {
  asset: Asset; from: number; to: number; zoom: number; height: number; end?: number;
  /** Set for a 360 clip: each frame is drawn flat through it, in the render's shape. */
  aim?: Aim | null;
  portrait?: boolean;
}) {
  const cell = stripTile(height);
  return (
    <div className="relative w-full h-full">
      {stripTiles(from, to, zoom, cell, end).map((tile) => aim ? (
        <Still360 key={tile.k} assetId={asset.id} t={tile.t} view={aim} portrait={portrait} className="absolute top-0 h-full" style={{ left: tile.left, width: cell }} />
      ) : (
        <img
          key={tile.k}
          src={frameUrl(asset, tile.t)}
          alt=""
          loading="lazy"
          className="absolute top-0 h-full object-cover"
          style={{ left: tile.left, width: cell }}
        />
      ))}
    </div>
  );
}

/**
 * Text drawn on the stage: a text overlay or a caption. The same line breaks
 * and placement the export uses, one centred line per element, so what shows
 * here is what renders.
 */
function TextOnStage({
  t,
  frame,
  scale,
  selected = false,
  onPointerDown,
}: {
  t: Pick<OverlayText, "text" | "fontSize" | "fontFamily" | "color" | "background" | "stroke" | "opacity" | "align" | "x" | "y">;
  frame: Edl["output"];
  scale: number;
  selected?: boolean;
  /** Absent for captions, which are placed by the project's style, not dragged. */
  onPointerDown?: (e: React.PointerEvent) => void;
}) {
  const family = t.fontFamily ?? "sans";
  const lines = wrapLines(t.text, t.fontSize, frame.width, family);
  const step = lineStep(t.fontSize, !!t.background) / frame.height;
  const top = fitTop(t.y, blockHeight(t.text, t.fontSize, frame.width, family, !!t.background), frame.height);
  const stroke = drawnStroke(t.stroke, t.fontSize);
  return (
    <>
      {lines.map((line, n) =>
        line.trim() ? (
          <div
            key={n}
            onPointerDown={onPointerDown}
            className={`absolute select-none whitespace-pre leading-tight ${onPointerDown ? "cursor-move" : "pointer-events-none"} ${selected ? "outline outline-2 outline-ring" : ""}`}
            style={{
              left: `${t.x * 100}%`,
              top: `${(top + n * step) * 100}%`,
              transform: t.align === "center" ? "translateX(-50%)" : t.align === "right" ? "translateX(-100%)" : undefined,
              fontSize: t.fontSize * scale,
              fontFamily: t.fontFamily === "serif" ? "serif" : t.fontFamily === "mono" ? "monospace" : "Inter, sans-serif",
              color: t.color ?? DEFAULT_TEXT_COLOR,
              background: t.background,
              padding: t.background ? `${0.3 * t.fontSize * scale}px ${0.45 * t.fontSize * scale}px` : undefined,
              // Round-joined, like the export's; see shared/outline.ts.
              textShadow: stroke ? outlineShadow(stroke.width * scale, stroke.color) : undefined,
              opacity: t.opacity ?? 1,
              textAlign: t.align ?? "left",
            }}
          >
            {line}
          </div>
        ) : null,
      )}
    </>
  );
}

/** Simple peak waveform for an audio source. */
function Waveform({ url, width, height }: { url: string; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || width < 24) return;
    let dead = false;
    (async () => {
      let peaks = peaksCache.get(url);
      if (!peaks) {
        const buf = await (await fetch(url)).arrayBuffer();
        const audio = await new AudioContext().decodeAudioData(buf);
        const data = audio.getChannelData(0);
        const buckets = 240;
        const step = Math.floor(data.length / buckets) || 1;
        peaks = Array.from({ length: buckets }, (_, i) => {
          let max = 0;
          for (let j = i * step; j < (i + 1) * step && j < data.length; j += 32) {
            const v = Math.abs(data[j]);
            if (v > max) max = v;
          }
          return max;
        });
        peaksCache.set(url, peaks);
      }
      if (dead) return;
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      const bw = width / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const h = Math.max(1, peaks[i] * (height - 2));
        ctx.fillRect(i * bw, (height - h) / 2, Math.max(1, bw - 0.5), h);
      }
    })().catch(() => {});
    return () => {
      dead = true;
    };
  }, [url, width, height]);
  return <canvas ref={ref} width={Math.max(1, width)} height={height} className="w-full h-full" />;
}

// ── projects (the home screen) ──────────────────────────────────────────────

function fmtDate(s: string): string {
  // SQLite datetime('now') is space-separated UTC; normalise for Date().
  const d = new Date(s.replace(" ", "T") + "Z");
  return isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** A row of the projects list: no document, but its first clip as a cover. */
type ProjectSummary = Omit<EditProject, "edl" | "brief"> & {
  cover_key: string | null;
  cover_type: string | null;
  /** Where the cut starts in the cover clip (its trimStart), in seconds. */
  cover_at: number | null;
  cover_asset: string | null;
  /** Set when the cover clip lives on the media service, not in app storage. */
  cover_media: string | null;
  /** Clips taken from the project's Drive folders. */
  footage: number;
  /** How many videos the project holds, its first included. */
  videos?: number;
};

/** The frame a project is recognised by: its opening shot, or a blank tile. */
function ProjectCover({ p }: { p: ProjectSummary }) {
  const [broken, setBroken] = useState(false);
  const url = p.cover_key ? `/api/uploads/${encodeURIComponent(p.cover_key)}` : null;
  // Half a second in, not frame zero: footage often fades up from black.
  const at = (p.cover_at ?? 0) + 0.5;
  return (
    <div className="aspect-video bg-surface-sunken grid place-items-center overflow-hidden">
      {p.cover_media && p.cover_asset && !broken ? (
        // Footage on the media service has nothing in app storage to play
        // from; it has frames. Until it is ready there is no frame: blank tile.
        <img
          src={frameUrl({ id: p.cover_asset }, at)}
          alt=""
          onError={() => setBroken(true)}
          className="w-full h-full object-cover bg-black"
        />
      ) : p.cover_media ? (
        <Film className="w-6 h-6 text-faint" />
      ) : url && p.cover_type?.startsWith("video/") ? (
        <video
          src={`${url}#t=${at}`}
          muted
          preload="metadata"
          className="w-full h-full object-cover bg-black"
        />
      ) : url && p.cover_type?.startsWith("image/") ? (
        <img src={url} alt="" className="w-full h-full object-cover" />
      ) : (
        <Film className="w-6 h-6 text-faint" />
      )}
    </div>
  );
}

export function ProjectsHome({ navigate }: { navigate: (to: string) => void }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<ProjectSummary | null>(null);
  const [fromFolder, setFromFolder] = useState<FolderFrom | null>(null);
  // A project with a lot of footage is deleted over several calls.
  const [removing, setRemoving] = useState<{ id: string; left: number } | null>(null);
  const [removeErr, setRemoveErr] = useState("");

  useEffect(() => {
    api.get<ProjectSummary[]>("/api/projects").then(setProjects).catch(() => setProjects([]));
  }, []);

  const remove = async (p: ProjectSummary) => {
    setConfirmDel(null);
    setRemoveErr("");
    setRemoving({ id: p.id, left: p.footage });
    try {
      let left = Infinity;
      for (;;) {
        const r = await api.send<{ ok: boolean; remaining?: number }>("DELETE", `/api/projects/${p.id}`);
        if (r.ok) break;
        // No progress means the media service is unreachable: stop, and say so.
        if ((r.remaining ?? 0) >= left) throw new Error("some of its footage could not be deleted yet. Try again in a minute");
        left = r.remaining ?? 0;
        setRemoving({ id: p.id, left });
      }
      setProjects((cur) => cur?.filter((x) => x.id !== p.id) ?? null);
    } catch (e) {
      setRemoveErr(`“${p.name}”: ${String((e as Error).message)}`);
    } finally {
      setRemoving(null);
    }
  };

  const create = async () => {
    setBusy(true);
    try {
      const p = await api.send<EditProject>("POST", "/api/projects", { name: "Untitled project" });
      navigate(`/edits/${p.id}`);
    } finally {
      setBusy(false);
    }
  };

  // One button, and where the project starts from in its menu.
  const newProject = (align: "center" | "end") => (
    <FolderMenu
      align={align}
      onBlank={create}
      onPick={setFromFolder}
      trigger={
        <button disabled={busy} className={btnPrimary}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} New project
          <ChevronDown className="w-4 h-4 -mr-1" />
        </button>
      }
    />
  );

  return (
    <main className="flex-1 overflow-y-auto">
      <div className="max-w-6xl mx-auto px-6 py-8">
        {/* Toolbar grammar: identity left, the one solid action right. The
            button appears here only once there is a list; an empty page
            carries it in the empty state, so there are never two. */}
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h1 className="text-heading-1">
              Projects
              {projects && projects.length > 0 && (
                <span className="ml-2 text-data text-muted tabular-nums">{projects.length}</span>
              )}
            </h1>
            <p className="text-body-sm text-muted mt-0.5">
              A project holds your footage and every video you make from it: the full cut,
              short clips, a teaser. Each video has its own timeline, shapes and export.
            </p>
          </div>
          {projects && projects.length > 0 && <div className="shrink-0">{newProject("end")}</div>}
        </div>
        {removeErr && <p className="text-body-sm text-danger mb-4">Could not delete {removeErr}</p>}

        {projects === null ? (
          /* Loading is the shape of the answer, never a spinner. */
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className={`${card} overflow-hidden`}>
                <div className="aspect-video bg-surface-sunken animate-pulse" />
                <div className="px-4 py-3 space-y-2">
                  <div className="h-3 w-2/3 rounded-full bg-surface-sunken animate-pulse" />
                  <div className="h-2.5 w-1/3 rounded-full bg-surface-sunken animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        ) : projects.length === 0 ? (
          <EmptyState
            icon={<Scissors className="w-8 h-8" />}
            title="No projects yet"
            body="Start a project, upload a clip, and cut it down."
            action={newProject("center")}
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {projects.map((p) => (
              // Two sibling buttons, not one inside the other: open is the
              // card, delete is its own target (and never needs a hover to
              // show, which a touch screen does not have).
              <div key={p.id} className={`${card} relative overflow-hidden`}>
                <button
                  onClick={() => navigate(`/edits/${p.id}`)}
                  className="block w-full text-left hover:bg-surface-sunken"
                >
                  <ProjectCover p={p} />
                  <div className="pl-4 pr-12 py-3">
                    <div className="text-body-sm font-medium truncate">{p.name}</div>
                    <div className="text-fine text-faint mt-0.5">
                      {removing?.id === p.id
                        ? `Deleting${removing.left ? `, ${removing.left} clips to go` : ""}`
                        : `Edited ${fmtDate(p.updated_at)}${(p.videos ?? 1) > 1 ? ` · ${p.videos} videos` : ""}${p.footage ? ` · ${p.footage} source ${p.footage === 1 ? "video" : "videos"}` : ""}`}
                    </div>
                  </div>
                </button>
                <button
                  onClick={() => setConfirmDel(p)}
                  disabled={removing?.id === p.id}
                  className={`${btnIcon} absolute right-2 bottom-3 hover:text-danger`}
                  aria-label={`Delete ${p.name}`}
                  title="Delete project"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {confirmDel && (
          <ConfirmDialog
            title={`Delete “${confirmDel.name}”?`}
            body={
              (confirmDel.videos ?? 1) > 1
                ? `The project, its ${confirmDel.videos} videos and their exports are deleted. Shared highlights and videos used by other projects are kept.`
                : confirmDel.footage
                ? "The project and its export history are deleted. Shared highlights and videos used by them or other projects are kept. Unused Drive-folder copies are removed; originals in Google Drive are kept."
                : "The project and its export history go with it. Your footage stays in the media library."
            }
            onConfirm={() => remove(confirmDel)}
            onClose={() => setConfirmDel(null)}
          />
        )}

        {fromFolder === "link" && (
          <FolderLinkDialog
            title="New project from a Drive link"
            submitLabel="Create project"
            onSubmit={async (url) => {
              const p = await api.send<EditProject>("POST", "/api/projects", { folder: url });
              navigate(`/edits/${p.id}`);
            }}
            onClose={() => setFromFolder(null)}
          />
        )}
        {fromFolder === "drive" && (
          <DriveFolderDialog
            title="New project from a Drive folder"
            submitLabel="Create project"
            onSubmit={async (folder) => {
              const p = await api.send<EditProject>("POST", "/api/projects", { driveFolder: folder.id });
              navigate(`/edits/${p.id}`);
            }}
            onClose={() => setFromFolder(null)}
          />
        )}
      </div>
    </main>
  );
}

// ── the editor ──────────────────────────────────────────────────────────────

/** Which pane is on screen below the lg breakpoint (desktop shows all three). */
type Pane = "library" | "canvas" | "inspector";

type Sel =
  | { area: "main"; i: number }
  /** The cut into main clip `i`, where its transition sits. */
  | { area: "cut"; i: number }
  | { area: "ovl"; ti: number; i: number }
  | { area: "aud"; ti: number; i: number }
  | null;

export function EditRoute({ id, navigate }: { id: string; navigate: (to: string) => void }) {
  const [project, setProject] = useState<EditProject | null>(null);
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [footage, setFootage] = useState<FootageList | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    // Another project: the open editor goes at once, so nothing of this one
    // can be saved under the next one's id, and a slow answer for a project
    // left behind is dropped.
    let current = true;
    setProject(null);
    setAssets(null);
    setFootage(null);
    setErr("");
    Promise.all([api.get<EditProject>(`/api/projects/${id}`), api.get<Asset[]>("/api/assets")])
      // The footage is the project's, whichever of its videos is open. A
      // first look only: the panel's own reads move the footage on.
      .then(async ([p, a]) => [p, a, await api.get<FootageList>(`/api/projects/${p.parent_id ?? p.id}/footage?logs=0&step=0`)] as const)
      .then(([p, a, f]) => {
        if (!current) return;
        setProject(p);
        // The project's own clips from Drive sit beside the library's, so
        // the timeline can play them.
        setAssets([...new Map([...a, ...readyFootage(f)].map((asset) => [asset.id, asset])).values()]);
        setFootage(f);
      })
      .catch((e) => current && setErr(String(e.message || e)));
    return () => {
      current = false;
    };
  }, [id]);

  if (err)
    return (
      <div className="flex-1 grid place-items-center">
        <EmptyState
          icon={<Film className="w-8 h-8" />}
          title="This project could not be opened"
          body={err}
          action={
            <button className={btnSecondary} onClick={() => navigate("/")}>
              Back to projects
            </button>
          }
        />
      </div>
    );
  if (!project || !assets || !footage)
    return (
      <div className="flex-1 grid place-items-center text-faint">
        <Loader2 className="w-5 h-5 animate-spin" />
      </div>
    );
  return (
    <EditEditor
      // One editor per project: its state, undo and autosave belong to it alone.
      key={project.id}
      initial={project}
      initialAssets={assets}
      initialFootage={footage}
      projectId={project.parent_id ?? project.id}
      onOpenHighlights={() => navigate(`/edits/${project.parent_id ?? project.id}/highlights`)}
      onOpenProject={(other) => navigate(`/edits/${other}`)}
    />
  );
}

export function EditEditor({
  initial,
  initialAssets,
  initialFootage,
  onOpenHighlights,
  onOpenProject,
  projectId,
}: {
  initial: EditProject;
  initialAssets: Asset[];
  initialFootage: FootageList;
  /** Opens the footage's highlights. */
  onOpenHighlights?: () => void;
  /** Opens another video, such as a clip the AI made. */
  onOpenProject?: (id: string) => void;
  /** The project this video belongs to: its footage and highlights. */
  projectId?: string;
}) {
  const [name, setName] = useState(initial.name);
  const [brief, setBrief] = useState(initial.brief ?? "");
  const [edl, setEdl] = useState<Edl>(initial.edl);
  // Undo history. Every edit already replaces the whole document, so a step
  // is just the document before it. A stroke (dragging a trim handle) folds
  // into one step: undo should walk back an action, not a pixel.
  const edlRef = useRef(edl);
  edlRef.current = edl;
  const past = useRef<Edl[]>([]);
  const future = useRef<Edl[]>([]);
  const lastEdit = useRef(0);
  const [, bumpHistory] = useState(0);
  const [assets, setAssets] = useState<Asset[]>(initialAssets);
  const [sel, setSel] = useState<Sel>(null);
  const [tab, setTab] = useState<RailTab>("media");
  // Phones and tablets get ONE pane at a time; the four-region grid is a
  // desktop layout. Selection state chooses which pane is on screen.
  const [pane, setPane] = useState<"library" | "canvas" | "inspector">("canvas");
  const [saveState, setSaveState] = useState<"saved" | "saving" | string>("saved");
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [autocutOpen, setAutocutOpen] = useState(false);
  const [reframeOpen, setReframeOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  // The format on screen: null is the main one. Every control edits the cut
  // as this format sees it (shared/formats.ts). One removed (or undone away)
  // falls back to the main format.
  const [formatPick, setFormatPick] = useState<string | null>(null);
  const format = findFormat(edl, formatPick) ? formatPick : null;
  const formatRef = useRef(format);
  formatRef.current = format;
  // The main format's view is the document itself; another's is worked out once per change.
  const view = useMemo(() => (format ? formatView(edl, format) : edl), [edl, format]);
  const playheadRef = useRef(0);
  // While a video is playing it IS the clock: the wall clock only fills in
  // for stretches with no video (stills, text). Driving the wall clock and
  // seeking the video to match made every rebuffer force a seek, which
  // rebuffered again — the stutter people saw on long footage.
  const mediaClock = useRef<(() => number | null) | null>(null);
  // Whether everything due at the playhead can play now (filled by the Player),
  // and whether the clock is holding for it.
  const mediaReady = useRef<(() => boolean) | null>(null);
  const [waiting, setWaiting] = useState(false);
  // 360 clips' renders (shared/render360.ts). A finished one brings its video,
  // which plays in its clip's place: a clip's render is in no library list,
  // so it sits beside the library's videos here, never in the panels.
  const named360 = useMemo(() => renderIds(edl), [edl]);
  const { renders, gone } = useRenders360(projectId, named360);
  const playable = useMemo(() => {
    const own = new Set(assets.map((a) => a.id));
    const videos = [...renders.values()].flatMap((r) => (r.status === "done" && r.video && !own.has(r.video.id) ? [r.video] : []));
    return videos.length ? [...assets, ...videos] : assets;
  }, [assets, renders]);
  const { srcDur, resolveAsset } = useSourceDurations(edl, playable);

  // ── persistence (debounced) ───────────────────────────────────────────────
  const dirty = useRef(false);
  // What the server holds. Compared against this, not the document the page
  // opened with: undo can walk back to that very document, and comparing with
  // it skipped the save, so the undo showed on screen and never persisted.
  const saved = useRef({ edl: initial.edl, name: initial.name, brief: initial.brief ?? "" });
  useEffect(() => {
    const last = saved.current;
    if (edl === last.edl && name === last.name && brief === last.brief) {
      dirty.current = false;
      setSaveState("saved");
      return;
    }
    dirty.current = true;
    setSaveState("saving");
    const t = setTimeout(async () => {
      try {
        await api.send("PUT", `/api/projects/${initial.id}`, { name, edl, brief });
        saved.current = { edl, name, brief };
        dirty.current = false;
        setSaveState("saved");
      } catch (e) {
        setSaveState(String((e as Error).message));
      }
    }, 700);
    return () => clearTimeout(t);
  }, [edl, name, brief, initial.id, initial.edl, initial.name, initial.brief]);

  // Leaving with a change not yet saved (the save waits for a pause in the
  // typing): save it, to this project, on the way out.
  const latest = useRef({ edl, name, brief });
  latest.current = { edl, name, brief };
  useEffect(() => {
    const id = initial.id;
    return () => {
      if (!dirty.current) return;
      fetch(`/api/projects/${id}`, {
        method: "PUT",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(latest.current),
      }).catch(() => {});
    };
  }, [initial.id]);

  /**
   * Replace the document, remembering the version before it. `coalesce` folds
   * this edit into the previous step when they belong to the same gesture.
   */
  const commit = useCallback((next: Edl, coalesce = false) => {
    const cur = edlRef.current;
    if (next === cur) return;
    const now = Date.now();
    if (!(coalesce && now - lastEdit.current < 600)) {
      past.current = [...past.current, cur].slice(-50);
    }
    lastEdit.current = now;
    future.current = [];
    edlRef.current = next;
    setEdl(next);
    bumpHistory((n) => n + 1);
  }, []);

  // The AI conversation and its background jobs: a result lands as one undo
  // step even when it finishes while the panel is closed.
  const applyAi = useCallback(
    (next: Edl) => {
      commit(next);
      setSel(null);
    },
    [commit],
  );
  const ask = useAsk(initial.id, () => edlRef.current, applyAi);
  const videos = useProjectVideos(initial.id);
  // Clips the AI makes become videos of this project: count them as they come.
  const madeCount = (ask.messages ?? []).reduce((n, m) => n + (m.made?.length ?? 0), 0) + ask.jobs.reduce((n, j) => n + (j.made?.length ?? 0), 0);
  useEffect(() => {
    if (madeCount) void videos.reload();
  }, [madeCount, videos.reload]);

  // Inside Clawnify the conversation is the dashboard's chat. It knows which
  // project is open, offers its requests in the "/" menu, and calls this app's
  // /instruct: the same planner as the panel, so the work is the same.
  useChatContext({ label: "Video project", record: { type: "project", id: initial.id, label: name } });
  useChatCommands(
    useMemo(() => {
      const here = `In the video project open beside this chat (OpenVideo project id ${initial.id}),`;
      return [
        { id: "clips", label: "Vertical clips from a talk", description: "Short 9:16 clips, each opening on a hook", prompt: `${here} make 5 vertical clips of about 45 seconds from its long video, each opening on a strong hook.` },
        { id: "assemble", label: "Video from my clips", description: "A 30 second cut from the clips added", prompt: `${here} make a 30 second video from the clips I added.` },
        { id: "clean", label: "Remove the pauses", description: "Dead air, false starts and filler", prompt: `${here} remove the pauses and dead air from every clip.` },
        { id: "frame", label: "Frame for vertical", description: "Keep the speaker in a 9:16 frame", prompt: `${here} frame the cut for vertical 9:16, keeping the speaker in frame.` },
      ];
    }, [initial.id]),
  );
  // The chat changed this project: take the cut it wrote as one undo step.
  // A change typed here in the last moment before is not lost: undo has it.
  useHostChanges((paths) => {
    if (!paths.some((p) => p.startsWith(`/api/projects/${initial.id}`))) return;
    void ask.refresh();
    void api
      .get<EditProject>(`/api/projects/${initial.id}`)
      .then((p) => {
        if (canonical(p.edl) === canonical(saved.current.edl) || canonical(p.edl) === canonical(edlRef.current)) return;
        saved.current = { ...saved.current, edl: p.edl };
        applyAi(p.edl);
      })
      .catch(() => {});
  });

  /** Edit the cut as the format on screen sees it; framing lands on that format, the rest on the cut. */
  const update = useCallback(
    (fn: (draft: Edl) => void, coalesce = false) => {
      const doc = edlRef.current;
      const draft = formatView(doc, formatRef.current);
      fn(draft);
      commit(liftView(doc, draft, formatRef.current), coalesce);
    },
    [commit],
  );

  /** Edit the document itself, whatever format is on screen: the formats themselves, the main one's shape. */
  const updateDoc = useCallback(
    (fn: (draft: Edl) => void) => {
      const draft = structuredClone(edlRef.current);
      fn(draft);
      commit(draft);
    },
    [commit],
  );

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current = [...future.current, edlRef.current];
    edlRef.current = prev;
    setEdl(prev);
    setSel(null);
    bumpHistory((n) => n + 1);
  }, []);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current = [...past.current, edlRef.current];
    edlRef.current = next;
    setEdl(next);
    setSel(null);
    bumpHistory((n) => n + 1);
  }, []);

  // Cmd+Z / Ctrl+Z, and Shift for redo. Ignored while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // ── derived timeline ──────────────────────────────────────────────────────
  const segments = useMemo(() => mainSegments(view, srcDur), [view, srcDur]);
  const total = cutEnd(segments);
  const { maps: musicMaps, sources: musicSources, prepare: prepareSoundtrack } = useSoundtrack(view.audio, assets);
  const [snapMusic, setSnapMusic] = useState(false);
  const guides = useMemo(() => {
    if (!snapMusic) return [];
    const marks = (view.audio ?? []).filter(t => !t.muted).flatMap(t => t.elements.flatMap(clip =>
      clip.volume !== 0 && musicMaps[clip.src] ? placedGuides(musicMaps[clip.src], clip, total, view.output.fps) : []));
    return mergeGuides(marks);
  }, [view.audio, view.output.fps, musicMaps, snapMusic, total]);
  const beats = useMemo(() => guides.map(g => g.time), [guides]);
  const chosenAudio = sel?.area === "aud" ? view.audio?.[sel.ti]?.elements[sel.i] : undefined;

  // 360 clips: once its render is done, a clip plays from it, as the export
  // will (shared/render360.ts). The timeline and the inspector edit the cut
  // itself, in the preview's own time; the player is given the cut as played.
  const played = useMemo(() => withRenders(view, renders).edl, [view, renders]);
  const playSegments = useMemo(() => (played === view ? segments : mainSegments(played, srcDur)), [played, view, segments, srcDur]);
  // A preview is 360 when it is a camera's preview file in the 2:1 shape of two lenses side by side.
  const previews = useMemo(
    () => assets.filter((a) => isPreview360(a.name) && edl.main.elements.some((e) => e.src === `asset:${a.id}`)),
    [assets, edl],
  );
  const previewShapes = useShapes(previews);
  const is360 = useCallback(
    (src: string) => {
      const a = resolveAsset(src);
      if (!a || !isPreview360(a.name)) return false;
      const shape = previewShapes.get(a.id);
      // An Insta360 preview is drawn flat from the start, never shown as its two lenses while its size loads.
      return shape ? layoutOf(shape.width, shape.height) !== null : isInsta360Preview(a.name);
    },
    [previewShapes, resolveAsset],
  );
  // Where each 360 clip the player shows unrendered looks: its own aim, the
  // render's for a clip rendered before clips kept one, or the front lens.
  const aim360 = useCallback(
    (el: { type: string; src: string; view360?: View; render360?: { id: string }; path360?: PathPoint[] }) => {
      if (el.type !== "video" || !is360(el.src)) return null;
      return withPath(el.view360 ?? (el.render360 && renders.get(el.render360.id)?.view) ?? DEFAULT_VIEW, el.path360);
    },
    [is360, renders],
  );
  // What each 360 clip on the timeline is playing, or waiting for.
  const clip360 = useMemo(() => {
    const said = new Map<number, string>();
    view.main.elements.forEach((el, i) => {
      if (el.type !== "video") return;
      if (!el.render360) {
        if (is360(el.src)) said.set(i, "360 · not rendered");
        return;
      }
      const r = renders.get(el.render360.id);
      const state = renderState(el, r);
      said.set(
        i,
        state === "done"
          ? "360"
          : state === "failed"
            ? "360 · render failed"
            : state === "aimed"
              ? "360 · aimed since its render"
              : state === "outside"
              ? "360 · trimmed past its render"
              : state === "missing" && gone(el.render360.id)
                ? "360 · render missing"
                : `360 · ${r?.stage ?? "Starting"}`,
      );
    });
    return said;
  }, [view, renders, gone, is360]);
  // Captions: the transcripts of the videos on the timeline, and the caption
  // lines they give once laid onto it. Worked out, never stored.
  const captionIds = useMemo(
    () => [...new Set(edl.main.elements.filter((e) => e.type === "video" && e.src.startsWith("asset:")).map((e) => e.src.slice(6)))],
    [edl.main.elements],
  );
  const [transcripts, setTranscript] = useTranscripts(captionIds, edl.captions?.lang ?? "en", !!edl.captions?.enabled || tab === "captions");
  const captionLayer = useMemo(() => {
    const cfg = edl.captions;
    if (!cfg?.enabled) return null;
    const placed = segments
      .filter((sg) => sg.el.type === "video" && sg.el.src.startsWith("asset:"))
      .map((sg) => ({ src: sg.el.src, start: sg.start, dur: sg.dur, trimStart: (sg.el as MainVideo).trimStart ?? 0 }));
    const cues = new Map<string, Cue[]>();
    for (const [src, t] of transcripts) if (t.status === "ready") cues.set(src, t.cues);
    return { lines: captionTimeline(placed, cues, captionChars(cfg.style, view.output)), style: cfg.style };
  }, [edl.captions, view.output, segments, transcripts]);

  // Distinct video clips on the main track, in timeline order — the unit
  // Auto-cut operates on (the arrangement is the user's intent).
  const timelineClips = useMemo(() => {
    const seen = new Set<string>();
    const out: Asset[] = [];
    for (const el of edl.main.elements) {
      if (el.type !== "video" || !el.src.startsWith("asset:")) continue;
      const id = el.src.slice(6);
      if (seen.has(id)) continue;
      seen.add(id);
      const a = assets.find((x) => x.id === id);
      if (a) out.push(a);
    }
    return out;
  }, [edl, assets]);

  const seek = useCallback((t: number) => {
    const clamped = Math.max(0, Math.min(t, Math.max(0.001, total)));
    playheadRef.current = clamped;
    setPlayhead(clamped);
  }, [total]);

  const comments = useComments(initial.id, tab === "comments");
  const commentMarks = useMemo(
    () => (comments.data?.comments ?? []).filter((c) => c.at !== null && !c.resolved_at),
    [comments.data],
  );
  const showComment = useCallback(
    (c: ReviewComment) => {
      setPlaying(false);
      if (c.at !== null) seek(c.at);
    },
    [seek],
  );

  // Master clock — drives the playhead state (media elements sync in Player).
  useEffect(() => {
    if (!playing) {
      setWaiting(false);
      return;
    }
    let raf = 0;
    let last = performance.now();
    let held = 0;
    let holding = false;
    const hold = (on: boolean) => {
      if (on !== holding) {
        holding = on;
        setWaiting(on);
      }
    };
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      // Hold while something due now is still loading: picture, sound and
      // titles wait together, where running on let the picture fall behind
      // the music and jump to catch up. A source that never loads (an error)
      // is given up on after a few seconds rather than stopping playback.
      const ready = mediaReady.current?.() ?? true;
      if (!ready && held < MAX_HOLD_S) {
        held += dt;
        hold(true);
        raf = requestAnimationFrame(tick);
        return;
      }
      if (ready) held = 0;
      hold(false);
      const fromMedia = mediaClock.current?.();
      let t = fromMedia !== null && fromMedia !== undefined && Number.isFinite(fromMedia)
        ? fromMedia
        : playheadRef.current + dt;
      if (t >= total) {
        t = total;
        setPlaying(false);
      }
      playheadRef.current = t;
      setPlayhead(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, total]);

  // ── mutations the panels share ────────────────────────────────────────────
  /** Adds a library item; a video given one of its highlights is cut to exactly it. */
  const addAssetToTimeline = (a: Asset, range?: Range) => {
    if (isAudioAsset(a)) {
      update((d) => {
        d.audio = d.audio ?? [];
        if (d.audio.length === 0) d.audio.push({ id: rid(), elements: [] });
        d.audio[0].elements.push({ id: rid(), type: "audio", src: `asset:${a.id}`, startTime: playheadRef.current, volume: 0.5 });
      });
      setTab("audio");
    } else if (isVideoAsset(a)) {
      update((d) =>
        d.main.elements.push(
          range
            ? { id: rid(), type: "video", src: `asset:${a.id}`, trimStart: range[0], duration: range[1] - range[0] }
            : { id: rid(), type: "video", src: `asset:${a.id}` },
        ),
      );
    } else {
      update((d) => d.main.elements.push({ id: rid(), type: "image", src: `asset:${a.id}`, duration: 3 }));
    }
  };

  const addText = () => {
    update((d) => {
      d.overlays = d.overlays ?? [];
      if (d.overlays.length === 0) d.overlays.push({ id: rid(), elements: [] });
      d.overlays[0].elements.push({
        id: rid(),
        type: "text",
        text: "Your text",
        fontSize: 64,
        startTime: Math.min(playheadRef.current, Math.max(0, total - 2)),
        duration: 3,
        x: 0.5,
        y: 0.42,
        align: "center",
        color: DEFAULT_TEXT_COLOR,
        background: DEFAULT_TEXT_BOX,
      });
      setSel({ area: "ovl", ti: 0, i: d.overlays[0].elements.length - 1 });
    });
  };

  // ── motion graphics (OpenMotion, client/motion.ts) ────────────────────────
  const [motionApps, setMotionApps] = useState<MotionApp[] | null>(null);
  const [motionBusy, setMotionBusy] = useState(false);
  const [motionNote, setMotionNote] = useState("");
  const [motionLink, setMotionLink] = useState<{ href: string; label: string } | null>(null);
  useEffect(() => {
    api
      .get<{ apps: MotionApp[] }>("/api/motion/apps")
      .then((r) => setMotionApps(r.apps))
      .catch(() => setMotionApps([]));
  }, []);

  /** Save now what is not saved yet: opening another app may reload this one. */
  const saveBeforeLeaving = async () => {
    if (!dirty.current) return;
    const now = latest.current;
    await api.send("PUT", `/api/projects/${initial.id}`, now);
    saved.current = now;
    dirty.current = false;
  };

  /** The shot under `t` as a picture, for OpenMotion to show behind the graphic. */
  const frameAt = async (t: number): Promise<string | null> => {
    const seg = segments.find((s) => t >= s.start && t < s.start + s.dur);
    if (!seg || seg.el.type !== "video" || !seg.el.src.startsWith("asset:") || seg.el.view360) return null;
    const asset = resolveAsset(seg.el.src);
    if (!asset?.media_uid) return null;
    const at = (seg.el.trimStart ?? 0) + (t - seg.start);
    return frameDataUri(`/api/assets/${asset.id}/still?t=${at.toFixed(3)}`);
  };

  /** Start a graphic in OpenMotion at the playhead, at the cut's size, and open it there. */
  const addGraphic = async () => {
    const app = motionApps?.[0];
    if (!app) return;
    setMotionBusy(true);
    setMotionNote("");
    setMotionLink(null);
    try {
      const at = Math.min(playheadRef.current, Math.max(0, total - 0.5));
      const frame = await frameAt(at);
      await saveBeforeLeaving();
      const made = await api.send<{ composition_id: string; app: MotionApp }>("POST", `/api/projects/${initial.id}/motion`, {
        app_id: app.id,
        element_id: rid(),
        at,
        duration: graphicLength(at, total),
        width: edl.output.width,
        height: edl.output.height,
        fps: edl.output.fps,
        ...(frame ? { frame } : {}),
      });
      const path = `/${made.composition_id}`;
      if (embedded) {
        openInDashboard({ kind: "app", slug: made.app.slug, path });
        setMotionNote(`Opening ${made.app.name}. When the graphic is ready, choose Use in edit there.`);
      } else {
        // On its own, this page opens the dashboard in a new tab, and a tab
        // opened this long after the click is blocked: offer it as a link.
        setMotionLink({ href: dashboardOpenUrl(made.app.slug, path), label: `Open ${made.app.name}` });
        setMotionNote(`The graphic is ready in ${made.app.name}. When it is done, choose Use in edit there.`);
      }
    } catch (e) {
      setMotionNote(String((e as Error).message || e));
    } finally {
      setMotionBusy(false);
    }
  };

  /** Reopen a graphic layer in the OpenMotion that made it. */
  const editGraphic = async (link: { app: string; composition: string }) => {
    const app = motionApps?.find((a) => a.id === link.app);
    if (!app) {
      setMotionNote("The OpenMotion that made this graphic is no longer in this workspace. The graphic stays as it is.");
      return;
    }
    const path = `/${link.composition}`;
    if (!embedded) {
      // A new tab: this page stays, so open while the click still counts and save after.
      openInDashboard({ kind: "app", slug: app.slug, path });
      await saveBeforeLeaving().catch(() => {});
      return;
    }
    await saveBeforeLeaving().catch(() => {});
    openInDashboard({ kind: "app", slug: app.slug, path });
  };

  // OpenMotion's "Use in edit" opens this page with the graphic to take
  // (client/motion.ts). It is copied into this app's storage, then put on its
  // layer as one undo step: the layer it came from keeps its start and place,
  // a new one starts where the graphic was asked for, over the whole frame.
  // A graphic that cannot be had leaves the layer as it was.
  const tookGraphic = useRef(false);
  useEffect(() => {
    if (tookGraphic.current) return;
    const ret = graphicReturn(window.location.search);
    if (!ret) return;
    tookGraphic.current = true;
    const clean = window.location.pathname + withoutGraphicReturn(window.location.search);
    window.history.replaceState(window.history.state, "", clean);
    reportLocation(clean); // the dashboard's address too, so a reload does not take it again
    setMotionNote("Bringing in the graphic…");
    api
      .send<Asset>("POST", "/api/motion/pull", { app_id: ret.app, composition_id: ret.composition, render_id: ret.render })
      .then((asset) => {
        setAssets((prev) => (prev.some((x) => x.id === asset.id) ? prev : [asset, ...prev]));
        const link = { app: ret.app, composition: ret.composition };
        const length = asset.duration && asset.duration > 0 ? asset.duration : 2;
        update((d) => {
          d.overlays = d.overlays ?? [];
          for (const [ti, track] of d.overlays.entries()) {
            const i = track.elements.findIndex((x) => x.id === ret.element);
            const el = track.elements[i];
            if (el && el.type !== "text") {
              // Where it starts and sits stay; how long it runs is the graphic's.
              el.src = `asset:${asset.id}`;
              el.duration = length;
              delete el.trimStart;
              delete el.trimEnd;
              el.motion = link;
              setSel({ area: "ovl", ti, i });
              return;
            }
          }
          if (d.overlays.length === 0) d.overlays.push({ id: rid(), elements: [] });
          d.overlays[0].elements.push({ id: ret.element, type: "video", src: `asset:${asset.id}`, startTime: ret.at, duration: length, x: 0, y: 0, width: 1, motion: link });
          setSel({ area: "ovl", ti: 0, i: d.overlays[0].elements.length - 1 });
        });
        setMotionNote("");
      })
      .catch((e) => {
        setTab("text");
        setMotionNote(`The graphic could not be brought in: ${String((e as Error).message || e)}`);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Cut the main-track clip under `t` in two, both halves the same source. */
  const splitAt = (requested: number) => {
    const t = nearBeat(requested, beats, 0.075);
    const seg = segments.find((s) => t > s.start + 0.05 && t < s.start + s.dur - 0.05);
    if (!seg) return;
    const off = t - seg.start;
    update((d) => {
      const el = d.main.elements[seg.i];
      if (el.type === "image") {
        const right = { ...structuredClone(el), id: rid(), duration: el.duration - off };
        el.duration = off;
        keepEdgeFades([el, right]);
        d.main.elements.splice(seg.i + 1, 0, right);
      } else {
        // Its own length, not the whole frames it is drawn at: a play window
        // rounded up could ask the export for more than the source has.
        const halves = splitClip(structuredClone(el), off, mainDur(el, srcDur), rid());
        if (halves) d.main.elements.splice(seg.i, 1, ...halves);
      }
    });
  };

  const splitAtPlayhead = () => splitAt(playheadRef.current);

  const deleteSelected = () => {
    if (!sel) return;
    update((d) => {
      if (sel.area === "main") d.main.elements.splice(sel.i, 1);
      if (sel.area === "cut") delete d.main.elements[sel.i]?.transition;
      if (sel.area === "ovl") d.overlays?.[sel.ti]?.elements.splice(sel.i, 1);
      if (sel.area === "aud") d.audio?.[sel.ti]?.elements.splice(sel.i, 1);
    });
    setSel(null);
  };

  // Delete or Backspace removes what is selected, as the trash button does.
  // Ignored while typing, so editing text never deletes a clip.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (!sel) return;
      e.preventDefault();
      deleteSelected();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Transport and edit shortcuts, the ones an editor is expected to answer to:
  // Space plays or pauses, Cmd/Ctrl+B splits at the playhead, the arrows step
  // the playhead (a frame, or a second with Shift), Home/End jump to the ends.
  // Ignored while typing; Space yields to a focused button so it still clicks,
  // and the arrows leave Cmd/Alt (browser history, word jumps) alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (e.key === " " && plain) {
        if (el?.closest("button, a, [role='button']")) return;
        e.preventDefault();
        setPlaying((p) => !p);
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        splitAtPlayhead();
      } else if (e.key === "ArrowLeft" && plain) {
        e.preventDefault();
        seek(playheadRef.current - (e.shiftKey ? 1 : 1 / edlRef.current.output.fps));
      } else if (e.key === "ArrowRight" && plain) {
        e.preventDefault();
        seek(playheadRef.current + (e.shiftKey ? 1 : 1 / edlRef.current.output.fps));
      } else if (e.key === "Home" && plain) {
        e.preventDefault();
        seek(0);
      } else if (e.key === "End" && plain) {
        e.preventDefault();
        seek(total);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Project bar. The name edits in place — there is no edit mode and no
          pencil: the value itself is the control. */}
      <div className="flex items-center gap-1 sm:gap-3 px-4 h-10 border-b border-border bg-surface shrink-0">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Video name"
          className="min-w-24 flex-1 lg:flex-none lg:w-64 bg-transparent text-sm font-semibold outline-none rounded-sm h-7 px-1.5 -mx-1.5 hover:bg-surface-sunken focus:bg-surface focus:shadow-edge"
        />
        <span
          className={`text-fine shrink-0 ${
            saveState === "saved" ? "text-faint" : saveState === "saving" ? "text-muted" : "text-danger"
          }`}
        >
          {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : saveState}
        </span>
        <VideoSwitcher videoId={initial.id} videos={videos.videos} reload={videos.reload} onOpen={onOpenProject} />
        {embedded && <JobStatus ask={ask} />}
        <div className="flex-1" />
        <button
          onClick={undo}
          disabled={past.current.length === 0}
          title="Undo (Cmd+Z)"
          aria-label="Undo"
          className={btnIcon}
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          onClick={redo}
          disabled={future.current.length === 0}
          title="Redo (Shift+Cmd+Z)"
          aria-label="Redo"
          className={btnIcon}
        >
          <Redo2 className="w-4 h-4" />
        </button>
        <button
          onClick={() => {
            if (embedded && openChat()) return;
            const open = !aiOpen;
            setAiOpen(open);
            // On a phone the conversation is its own pane.
            setPane(open ? "inspector" : "canvas");
          }}
          aria-pressed={aiOpen}
          className={btnSecondary}
          title="Ask AI to change the cut, in your own words"
          aria-label="AI"
        >
          {ask.active ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}{" "}
          <span className="hidden md:inline">AI</span>
        </button>
        <ShareControl projectId={initial.id} />
        <ExportControls
          projectId={initial.id}
          format={format}
          disabled={dirty.current || edl.main.elements.length === 0}
        />
      </div>

      {/* Row 2, small screens only: which pane is on screen. */}
      <div className="lg:hidden flex items-center px-4 h-11 border-b border-border bg-surface shrink-0">
        <div className="inline-flex items-center gap-0.5 rounded-full bg-surface-sunken p-0.5">
          {(
            [
              ["library", "Library"],
              ["canvas", "Edit"],
              ["inspector", aiOpen ? "AI" : "Options"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setPane(key)}
              aria-pressed={pane === key}
              className={`h-7 px-3 text-button rounded-sm ${
                pane === key ? "bg-surface text-foreground shadow-raised" : "text-muted"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {reframeOpen && (
        <ReframeDialog
          edl={edl}
          assets={assets}
          selected={sel?.area === "main" && edl.main.elements[sel.i]?.type === "video" ? sel.i : edl.main.elements.findIndex((e) => e.type === "video")}
          onClose={() => setReframeOpen(false)}
          onApply={(next, shown) => {
            commit(next);
            setFormatPick(shown);
            setSel(null);
          }}
        />
      )}
      {autocutOpen && (
        <AutocutModal
          prepareSoundtrack={prepareSoundtrack}
          projectId={initial.id}
          clips={timelineClips}
          brief={brief}
          setBrief={setBrief}
          onClose={() => setAutocutOpen(false)}
          onApplied={(next) => {
            // One step for the whole AI pass: undo puts the cut back as it was.
            commit(next);
            setSel(null);
            setAutocutOpen(false);
            seek(0);
          }}
        />
      )}

      {/* three-panel middle */}
      <div className="flex-1 flex min-h-0">
        <LeftPanel
          projectId={projectId ?? initial.id}
          initialFootage={initialFootage}
          onOpenHighlights={onOpenHighlights}
          pane={pane}
          tab={tab}
          setTab={setTab}
          assets={assets}
          setAssets={setAssets}
          onAdd={addAssetToTimeline}
          onAddText={addText}
          motion={{ apps: motionApps, busy: motionBusy, note: motionNote, link: motionLink, onAdd: addGraphic }}
          edl={view}
          update={update}
          transcripts={transcripts}
          setTranscript={setTranscript}
          segments={segments}
          seek={seek}
          comments={comments}
          onShowComment={showComment}
        />
        <div className={`${pane === "canvas" ? "flex" : "hidden"} lg:flex flex-1 flex-col min-w-0 min-h-0`}>
        <FormatBar
          edl={edl}
          active={format}
          onPick={setFormatPick}
          onAdd={(ratio) => {
            const next = addFormat(edlRef.current, ratio);
            if (next === edlRef.current) return;
            commit(next);
            setFormatPick(ratio);
          }}
          onRemove={(id) => {
            commit(removeFormat(edlRef.current, id));
            setFormatPick(null);
          }}
        />
        <Player
          pane={pane}
          edl={played}
          segments={playSegments}
          total={total}
          playhead={playhead}
          playheadRef={playheadRef}
          mediaClock={mediaClock}
          mediaReady={mediaReady}
          waiting={waiting}
          captions={captionLayer}
          playing={playing}
          resolveAsset={resolveAsset}
          aim360={aim360}
          sel={sel}
          setSel={setSel}
          update={update}
        />
        </div>
        {aiOpen ? (
          <AssistantPanel
            prepareSoundtrack={prepareSoundtrack}
            projectId={initial.id}
            ask={ask}
            pane={pane}
            saving={saveState === "saving"}
            canReframe={edl.main.elements.some((e) => e.type === "video")}
            onApplied={applyAi}
            onAutocut={() => setAutocutOpen(true)}
            onReframe={() => {
              setPlaying(false);
              setReframeOpen(true);
            }}
            onClose={() => {
              setAiOpen(false);
              setPane("canvas");
            }}
            onOpenProject={(id) => onOpenProject?.(id)}
          />
        ) : (
          <Inspector
            pane={pane}
            edl={view}
            doc={edl}
            musicMap={chosenAudio && musicMaps[chosenAudio.src]}
            updateDoc={updateDoc}
            sel={sel}
            update={update}
            srcDur={srcDur}
            resolveAsset={resolveAsset}
            segments={segments}
            onDelete={deleteSelected}
            brief={brief}
            setBrief={setBrief}
            playheadRef={playheadRef}
            projectId={projectId}
            renders={renders}
            gone={gone}
            is360={is360}
            onEditGraphic={motionApps?.length ? editGraphic : undefined}
          />
        )}
      </div>

      {/* timeline */}
      <TimelinePanel
        pane={pane}
        edl={view}
        played={played}
        clip360={clip360}
        aim360={aim360}
        segments={segments}
        total={total}
        playhead={playhead}
        playing={playing}
        setPlaying={setPlaying}
        seek={seek}
        sel={sel}
        setSel={setSel}
        update={update}
        srcDur={srcDur}
        resolveAsset={resolveAsset}
        guides={guides}
        beats={beats}
        beatControls={musicSources.some(a => musicMaps["asset:" + a.id]?.beats.length) ?
          <button type="button" className="shrink-0 flex items-center gap-1 text-fine" aria-pressed={snapMusic} title="Show the music grid and snap edits. Thick lines mark section changes, thin lines mark bar starts, and dashed lines mark beats." onClick={() => setSnapMusic(v => !v)}><Music className="w-4 h-4" />Snap to beats</button> : null}
        splitAtPlayhead={splitAtPlayhead}
        splitAt={splitAt}
        deleteSelected={deleteSelected}
        commentMarks={commentMarks}
        onShowComment={(c) => {
          showComment(c);
          setTab("comments");
        }}
      />
    </div>
  );
}

// ── auto-cut modal ──────────────────────────────────────────────────────────

function AutocutModal({
  prepareSoundtrack,
  projectId,
  clips,
  brief,
  setBrief,
  onClose,
  onApplied,
}: {
  projectId: string;
  clips: Asset[];
  prepareSoundtrack: () => Promise<void>;
  brief: string;
  setBrief: (b: string) => void;
  onClose: () => void;
  onApplied: (edl: Edl) => void;
}) {
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState("");

  const run = async () => {
    setRunning(true);
    setMsg("Watching all clips together — this takes a minute for long footage…");
    try {
      await prepareSoundtrack();
      const res = await api.send<EditProject & { notes?: string }>("POST", `/api/projects/${projectId}/autocut`, {
        asset_ids: clips.map((c) => c.id),
      });
      onApplied(res.edl);
      void res.notes;
    } catch (e) {
      setMsg(String((e as Error).message));
      setRunning(false);
    }
  };

  return (
    <Dialog
      title="Auto-cut"
      icon={<Sparkles className="w-4 h-4 text-muted" />}
      description="One pass watches every clip on your timeline together and assembles the strongest sequence for your brief: ordering, trims and captions included. The result replaces the main track, ready to adjust."
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className={btnGhost}>
            Cancel <Kbd>esc</Kbd>
          </button>
          <button
            onClick={run}
            data-autofocus
            disabled={running || clips.length === 0 || clips.length > 8}
            className={btnPrimary}
          >
            {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Assemble cut
          </button>
        </>
      }
    >
      <div className="mt-4">
        <Row label="What is this video for?">
          <textarea
            className={`${inputCls} min-h-16`}
            placeholder="e.g. 30-second product teaser for Instagram — energetic, lead with the best demo moment"
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
          />
        </Row>

        <Row label={`Clips on the timeline (${clips.length})`}>
          <div className="max-h-44 overflow-y-auto space-y-1 rounded-sm p-2 shadow-edge">
            {clips.length === 0 && (
              <div className="text-fine text-faint py-2 text-center">
                Add video clips to the timeline first (Media panel, then click a clip).
              </div>
            )}
            {clips.map((a, i) => (
              <div key={a.id} className="flex items-center gap-2 text-body-sm py-0.5">
                <span className="text-faint text-fine w-4 tabular-nums">{i + 1}.</span>
                <span className="truncate">{a.name}</span>
              </div>
            ))}
          </div>
        </Row>

        {clips.length > 8 && (
          <div className="text-fine text-danger">Auto-cut handles up to 8 clips at once.</div>
        )}
        {/* Work with an unknown duration says so in place, never a bare spinner. */}
        {msg && <div className="text-fine text-muted">{msg}</div>}
      </div>
    </Dialog>
  );
}

// ── left panel ──────────────────────────────────────────────────────────────

function LeftPanel({
  projectId,
  initialFootage,
  onOpenHighlights,
  pane,
  tab,
  setTab,
  assets,
  setAssets,
  onAdd,
  onAddText,
  motion,
  edl,
  update,
  transcripts,
  setTranscript,
  segments,
  seek,
  comments,
  onShowComment,
}: {
  projectId: string;
  initialFootage: FootageList;
  onOpenHighlights?: () => void;
  pane: Pane;
  tab: RailTab;
  setTab: (t: RailTab) => void;
  edl: Edl;
  update: (fn: (d: Edl) => void, coalesce?: boolean) => void;
  transcripts: Map<string, TranscriptState>;
  setTranscript: (src: string, vtt: string) => void;
  segments: Segment[];
  seek: (t: number) => void;
  assets: Asset[];
  setAssets: React.Dispatch<React.SetStateAction<Asset[]>>;
  onAdd: (a: Asset, range?: Range) => void;
  onAddText: () => void;
  /** Motion graphics from OpenMotion: which app, and what adding one is doing. */
  motion: { apps: MotionApp[] | null; busy: boolean; note: string; link: { href: string; label: string } | null; onAdd: () => void };
  comments: CommentsState;
  onShowComment: (c: ReviewComment) => void;
}) {
  const uploads = useUploads();
  useEffect(() => onUploaded((a) => setAssets((prev) => (prev.some((x) => x.id === a.id) ? prev : [a, ...prev]))), [setAssets]);
  // The project's clips from Drive are listed apart from the library, and
  // their readiness comes with that list: asking the media service about each
  // of a shoot's hundreds of clips one by one is what this avoids.
  const footage = useFootage(projectId, initialFootage, setAssets);
  const footageIds = useMemo(
    () => new Set(footage.list.items.flatMap((i) => (i.asset && i.source_kind !== "library" ? [i.asset.id] : []))),
    [footage.list],
  );
  const hasFootage = footage.list.counts.total > 0;
  const [view, setView] = useState<"project" | "library">(hasFootage ? "project" : "library");
  const [railW, setRailW] = useStoredSize(RAIL_W);
  const library = useMemo(() => assets.filter((a) => !footageIds.has(a.id)), [assets, footageIds]);
  const { ready: mediaReady, ingesting: mediaIngesting, failed: mediaFailed } = useMediaReady(library);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [deleteErr, setDeleteErr] = useState("");
  /** Why a transcript did not download, e.g. it is still being made. */
  const [transcriptNote, setTranscriptNote] = useState("");

  const deleteAsset = async (a: Asset) => {
    setDeleteErr("");
    try {
      await api.send("DELETE", `/api/assets/${a.id}`);
      setAssets((prev) => prev.filter((x) => x.id !== a.id));
      if (footageIds.has(a.id)) footage.refresh();
    } catch (e) {
      // Refused while a project still uses it: the message names the projects.
      setDeleteErr(String((e as Error).message));
    }
  };
  const [driveOpen, setDriveOpen] = useState(false);
  const closeDrive = useCallback(() => setDriveOpen(false), []);
  const [folderFrom, setFolderFrom] = useState<FolderFrom | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const list =
    tab === "media" ? library.filter((a) => isVideoAsset(a) || isImageAsset(a)) : tab === "audio" ? library.filter(isAudioAsset) : [];
  const showFootage = tab === "media" && hasFootage && view === "project";

  return (
    /* The rail is surface-sunken; the canvas beside it stays white. The step
       between them is small, and the border carries the separation. */
    <div
      className={`${pane === "library" ? "flex" : "hidden"} lg:flex relative w-full lg:w-[var(--rail-w)] shrink-0 border-r border-border bg-surface-sunken min-h-0`}
      style={{ "--rail-w": `${railW}px` } as React.CSSProperties}
    >
      <RailResizer width={railW} onWidth={setRailW} />
      {/* Icons only, each named in its tooltip and to screen readers. The
          column scrolls if even these do not fit a short screen. */}
      <div className="w-12 shrink-0 border-r border-border flex flex-col items-center py-3 gap-1 overflow-y-auto [scrollbar-width:none]">
        {(
          [
            ["media", Film, "Media"],
            ["highlights", Sparkles, "Highlights"],
            ["audio", Music, "Audio"],
            ["text", TypeIcon, "Text"],
            ["captions", CaptionsIcon, "Captions"],
            ["comments", MessageSquare, "Review"],
          ] as const
        ).map(([key, Icon, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            aria-pressed={tab === key}
            title={label}
            className={`relative w-9 h-9 shrink-0 rounded-sm grid place-items-center ${
              tab === key ? "bg-surface text-foreground shadow-raised" : "text-muted hover:text-foreground"
            }`}
          >
            <Icon className="w-4 h-4" />
            <span className="sr-only">{label}</span>
            {key === "comments" && comments.open > 0 && (
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-primary text-on-primary text-[10px] leading-4 tabular-nums">
                <span className="sr-only">, </span>
                {comments.open}
                <span className="sr-only"> open</span>
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="flex-1 min-w-0 overflow-y-auto p-3">
        {tab === "comments" ? (
          <CommentsPanel comments={comments} onShow={onShowComment} />
        ) : tab === "highlights" ? <SharedHighlights onAdd={h => {
          const asset = highlightAsset(h);
          // Its range is marked at once, even if the editor read the clip before it was found.
          const range: Range = [h.src_in, h.src_out];
          const withRange = (have: Range[] = []) =>
            have.some(([i, o]) => i === h.src_in && o === h.src_out) ? have : [...have, range].sort((x, y) => x[0] - y[0]);
          setAssets(prev => prev.some(a => a.id === asset.id)
            ? prev.map(a => a.id === asset.id ? { ...a, highlights: withRange(a.highlights) } : a)
            : [...prev, { ...asset, highlights: [range] }]);
          update(d => d.main.elements.push({ id: rid(), type: "video", src: `asset:${asset.id}`, trimStart: h.src_in, duration: h.src_out - h.src_in }));
        }} /> : tab === "captions" ? (
          <CaptionsPanel
            edl={edl}
            update={update}
            transcripts={transcripts}
            setTranscript={setTranscript}
            segments={segments}
            seek={seek}
            clips={[...new Set(edl.main.elements.filter((e) => e.type === "video" && e.src.startsWith("asset:")).map((e) => e.src.slice(6)))]
              .map((id) => assets.find((x) => x.id === id))
              .filter((x): x is Asset => !!x)}
          />
        ) : tab === "text" ? (
          <div className="space-y-2">
            <button
              onClick={onAddText}
              className="w-full h-8 rounded-sm border border-dashed border-border text-body-sm text-muted hover:text-foreground hover:border-faint flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" /> Add text
            </button>
            {motion.apps && motion.apps.length > 0 ? (
              <button
                onClick={motion.onAdd}
                disabled={motion.busy}
                title={`Draw a graphic over the shot at the playhead in ${motion.apps[0].name}`}
                className="w-full h-8 rounded-sm border border-dashed border-border text-body-sm text-muted hover:text-foreground hover:border-faint disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {motion.busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Add motion graphic
              </button>
            ) : motion.apps ? (
              <p className="text-fine text-faint">
                Add OpenMotion to this workspace to draw labels, arrows and outlines over a shot.{" "}
                <a href={MOTION_INSTALL_URL} target="_blank" rel="noreferrer" className="underline hover:text-muted">
                  Get OpenMotion
                </a>
              </p>
            ) : null}
            {motion.note && (
              <p className="text-fine text-muted" role="status">
                {motion.note}
              </p>
            )}
            {motion.link && (
              <a href={motion.link.href} target="_blank" rel="noreferrer" className="text-fine text-muted underline hover:text-foreground">
                {motion.link.label}
              </a>
            )}
          </div>
        ) : (
          <>
            {tab === "media" && onOpenHighlights && (
              <button onClick={onOpenHighlights} className={`${btnSecondary} w-full justify-center mb-3`}>
                <Sparkles className="w-4 h-4" /> Find highlights
              </button>
            )}
            {tab === "media" && hasFootage && (
              <div className="inline-grid grid-cols-2 gap-0.5 p-0.5 mb-3 rounded-sm bg-surface shadow-edge">
                {(
                  [
                    ["project", FolderOpen, "This project"],
                    ["library", Library, "Library"],
                  ] as const
                ).map(([key, Icon, label]) => (
                  <button
                    key={key}
                    onClick={() => setView(key)}
                    aria-pressed={view === key}
                    aria-label={label}
                    title={label}
                    className={`grid place-items-center w-9 h-7 rounded-xs ${
                      view === key ? "bg-surface-sunken text-foreground" : "text-muted hover:text-foreground"
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </button>
                ))}
              </div>
            )}
            {folderFrom === "link" && (
              <FolderLinkDialog
                title="Add a folder by its Drive link"
                submitLabel="Add folder"
                onSubmit={async (url) => {
                  await api.send("POST", `/api/projects/${projectId}/footage/folders`, { url });
                  footage.refresh();
                  setView("project");
                  setFolderFrom(null);
                }}
                onClose={() => setFolderFrom(null)}
              />
            )}
            {folderFrom === "drive" && (
              <DriveFolderDialog
                title="Add a Drive folder"
                submitLabel="Add folder"
                onSubmit={async (folder) => {
                  await api.send("POST", `/api/projects/${projectId}/footage/folders`, { folderId: folder.id });
                  footage.refresh();
                  setView("project");
                  setFolderFrom(null);
                }}
                onClose={() => setFolderFrom(null)}
              />
            )}
            {deleteErr && <div className="text-fine text-danger mb-2">{deleteErr}</div>}
            {transcriptNote && <div className="text-fine text-muted mb-2" role="status">{transcriptNote}</div>}
            {deleting && (
              <ConfirmDialog
                title={`Delete “${deleting.name}”?`}
                body={
                  footageIds.has(deleting.id)
                    ? "Its copy in this project is deleted. The original in Google Drive is not touched, and checking the folder for new files does not bring it back."
                    : "It is removed from the library for everyone in your workspace, and cannot be recovered here. The original in Google Drive, if it came from there, is not touched."
                }
                onConfirm={() => {
                  const a = deleting;
                  setDeleting(null);
                  void deleteAsset(a);
                }}
                onClose={() => setDeleting(null)}
              />
            )}
            {showFootage ? (
              <FootagePanel
                projectId={projectId}
                footage={footage}
                onAdd={onAdd}
                onDelete={(a) => { if (footageIds.has(a.id)) setDeleting(a); }}
                onAddFolder={setFolderFrom}
              />
            ) : (
          <>
            <button
              onClick={() => fileRef.current?.click()}
              className="w-full h-8 mb-2 rounded-sm border border-dashed border-border text-body-sm text-muted hover:text-foreground hover:border-faint flex items-center justify-center gap-1.5"
            >
              <Upload className="w-4 h-4" /> Upload
            </button>
            {tab === "media" ? (
              // One Drive button: single files for the library, or a whole
              // folder as this project's logged footage.
              <FolderMenu
                align="start"
                onFiles={() => setDriveOpen(true)}
                onPick={setFolderFrom}
                trigger={
                  <button className="w-full h-8 mb-3 rounded-sm border border-dashed border-border text-body-sm text-muted hover:text-foreground hover:border-faint flex items-center justify-center gap-1.5">
                    <Cloud className="w-4 h-4" /> Google Drive <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                }
              />
            ) : (
              <button onClick={() => setDriveOpen(true)} className="w-full h-8 mb-3 rounded-sm border border-dashed border-border text-body-sm text-muted hover:text-foreground hover:border-faint flex items-center justify-center gap-1.5">
                <Cloud className="w-4 h-4" /> Google Drive
              </button>
            )}
            {driveOpen && (
              <DriveDialog
                kind={tab === "audio" ? "audio" : "media"}
                onImported={(a) => setAssets((prev) => [a, ...prev.filter((item) => item.id !== a.id)])}
                onClose={closeDrive}
              />
            )}
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={tab === "audio" ? "audio/*" : "video/*,image/*"}
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                // Reset so re-picking the SAME file fires change again —
                // without this, retrying an upload silently does nothing.
                e.target.value = "";
                for (const f of files) startUpload(f);
              }}
            />
            {uploads.length > 0 && <UploadTray uploads={uploads} />}
            {list.length > 0 ? (
            <div className={TILE_GRID}>
              {list.map((a) => {
                const preparing = !!a.media_uid && !mediaReady.has(a.id);
                const about = highlightsText(a);
                return (
                <div key={a.id} className="relative group/tile min-w-0">
                <button
                  onClick={() => !preparing && onAdd(a)}
                  disabled={preparing}
                  title={mediaFailed.has(a.id) ? "This clip could not be prepared. Delete it and upload it again." : preparing ? "Still being prepared" : `${a.name}\nAdd to timeline`}
                  aria-label={`Add ${a.name} to the timeline`}
                  aria-describedby={about ? `about-${a.id}` : undefined}
                  className="block w-full text-left"
                >
                  {isVideoAsset(a) ? (
                    preparing ? (
                      <TileFace blank>
                        {mediaIngesting.has(a.id) && (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            Preparing
                          </>
                        )}
                        {mediaFailed.has(a.id) && <span className="text-danger">Could not be prepared</span>}
                      </TileFace>
                    ) : a.media_uid ? (
                      <ScrubFace asset={a} onPickHighlight={(r) => onAdd(a, r)} />
                    ) : (
                      <TileFace asset={a} onPickHighlight={(r) => onAdd(a, r)}>
                        <video src={assetUrl(a)} muted preload="metadata" className={FACE_MEDIA} />
                      </TileFace>
                    )
                  ) : isImageAsset(a) ? (
                    <TileFace asset={a}>
                      <img src={assetUrl(a)} alt="" loading="lazy" className={FACE_MEDIA} />
                    </TileFace>
                  ) : (
                    <TileFace asset={a} audio>
                      <Music className="w-5 h-5 text-track-audio" />
                    </TileFace>
                  )}
                  <span className="mt-1 block text-fine text-muted truncate group-hover/tile:text-foreground">{a.name}</span>
                </button>
                {about && <span id={`about-${a.id}`} className="sr-only">{about}</span>}
                {/* On the picture, so they take no width from the name. Shown on
                    hover or keyboard focus; screens without hover and agents
                    (data-hover-only) always see them. */}
                <span className="absolute left-1 top-1 flex gap-0.5">
                  {a.media_uid && isVideoAsset(a) && !preparing && (
                    <button
                      onClick={() => void downloadTranscript(a).then(setTranscriptNote)}
                      data-hover-only
                      className={tileAction}
                      aria-label={`Download the transcript of ${a.name}`}
                      title="Download transcript"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    onClick={() => setDeleting(a)}
                    data-hover-only
                    className={`${tileAction} hover:text-danger hover:bg-danger-tint`}
                    aria-label={`Delete ${a.name} from the library`}
                    title="Delete from the library"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </span>
                </div>
                );
              })}
            </div>
            ) : (
              <p className="text-fine text-muted py-4 text-center">
                {tab === "audio"
                  ? "No music or voiceover yet. Upload an audio file to mix it under the cut."
                  : "No footage yet. Upload a clip or a still, then click it to put it on the timeline."}
              </p>
            )}
          </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ── footage from Drive folders ──────────────────────────────────────────────

/**
 * The project's clips from its Drive folders. Each read moves their import
 * and logging on by a step, so it is read again while any are on their way;
 * a clip that has come in joins the editor's assets.
 */
function useFootage(
  projectId: string,
  initial: FootageList,
  setAssets: React.Dispatch<React.SetStateAction<Asset[]>>,
): { list: FootageList; refresh: () => void } {
  const [list, setList] = useState(initial);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (tick === 0 && initial.counts.total === 0) return;
    let dead = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const l = await api.get<FootageList>(`/api/projects/${projectId}/footage?logs=0`);
        if (dead) return;
        setList(l);
        const ready = readyFootage(l);
        setAssets((prev) => {
          const have = new Set(prev.map((a) => a.id));
          const add = ready.filter((a) => !have.has(a.id));
          // Highlights found since are marked on the clips already read.
          const fresh = new Map(ready.map((a) => [a.id, a.highlights]));
          let marked = false;
          const next = prev.map((a) => {
            const h = fresh.get(a.id);
            if (!h || JSON.stringify(h) === JSON.stringify(a.highlights ?? [])) return a;
            marked = true;
            return { ...a, highlights: h };
          });
          return add.length || marked ? [...next, ...add] : prev;
        });
        const c = l.counts;
        const inFlight = c.importing + c.logging;
        const queued = c.waiting + (c.ready - c.logged - c.log_failed - c.logging);
        // Held by a limit with nothing in flight: reading again changes nothing.
        const held = (l.imports_paused || l.logging_paused) && inFlight === 0;
        if (inFlight + queued > 0 && !held) timer = setTimeout(read, 10_000);
      } catch {
        if (!dead) timer = setTimeout(read, 30_000);
      }
    };
    void read();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [projectId, tick, setAssets, initial.sources.length]);

  return { list, refresh };
}

/** A small text action that fits the 184px media rail. */
const railAction =
  "inline-flex items-center gap-1 h-6 px-1.5 rounded-xs text-fine text-muted hover:text-foreground hover:bg-surface-sunken disabled:opacity-50";

const KIND_LABEL: Record<NonNullable<FootageItem["log"]>["kind"], string> = {
  interview: "Interview",
  stage: "Stage",
  "b-roll": "B-roll",
  other: "Other",
};

/** What a clip is doing, or what its log says it is. */
function footageLine(i: FootageItem): string {
  if (i.status === "waiting" && i.retry_at) {
    const at = new Date(i.retry_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return `Waiting for Google Drive, which is limiting downloads of this file. Trying again at ${at}`;
  }
  if (i.status === "waiting") return "Waiting to import";
  if (i.status === "importing" && i.received) {
    // All of it is in: the video host is making it playable.
    if (i.received.bytes >= i.received.size) return "Processing video";
    return `Importing: ${Math.floor((i.received.bytes / i.received.size) * 100)}% of ${fmtBytes(i.received.size)}`;
  }
  if (i.status === "importing") return "Importing";
  if (i.status === "failed") return `Not imported: ${i.error ?? "unknown error"}`;
  if (i.log_status === "done" && i.log) return i.log.summary;
  if (i.log_status === "failed") return `Not logged: ${i.log_error ?? "unknown error"}`;
  return "Logging";
}

function FootagePanel({
  projectId,
  footage,
  onAdd,
  onDelete,
  onAddFolder,
}: {
  projectId: string;
  footage: { list: FootageList; refresh: () => void };
  onAdd: (a: Asset, range?: Range) => void;
  onDelete: (a: Asset) => void;
  onAddFolder: (from: FolderFrom) => void;
}) {
  const { list, refresh } = footage;
  const c = list.counts;
  const [busy, setBusy] = useState<"sync" | "retry" | null>(null);
  const [note, setNote] = useState("");
  const groups = useMemo(() => {
    // With one folder its name heads the panel, so the groups drop it:
    // "Cam B", not "Day 1/Cam B" on every group.
    const single = list.sources.length === 1 ? `${list.sources[0].name}/` : null;
    const by = new Map<string, FootageItem[]>();
    for (const i of list.items) {
      // A library video with a folder is a render of a clip in it (a 360 render).
      const k = i.source_kind === "library" && !i.folder ? "From your library" : (single && i.folder.startsWith(single) ? i.folder.slice(single.length) : i.folder) || list.sources[0]?.name || "Drive folder";
      by.set(k, [...(by.get(k) ?? []), i]);
    }
    return [...by].map(([folder, items]) => ({ folder, items, prefix: sharedPrefix(items.map((i) => i.name)) }));
  }, [list.items, list.sources]);

  const act = async (kind: "sync" | "retry") => {
    setBusy(kind);
    setNote("");
    try {
      if (kind === "sync") {
        const r = await api.send<{ added: number }>("POST", `/api/projects/${projectId}/footage/sync`);
        setNote(r.added ? `${r.added} new ${r.added === 1 ? "clip" : "clips"} found` : "No new files");
      } else {
        await api.send("POST", `/api/projects/${projectId}/footage/retry`);
      }
      refresh();
    } catch (e) {
      setNote(String((e as Error).message));
    } finally {
      setBusy(null);
    }
  };

  const failed = c.failed + c.log_failed;
  const coming = c.waiting + c.importing;
  return (
    <div>
      <div className="mb-2 text-fine text-muted">
        <div className="text-foreground truncate" title={list.sources.map((s) => s.name).join(", ")}>
          {list.sources.map((s) => s.name).join(", ") || "This project"} · {c.total} {c.total === 1 ? "clip" : "clips"}
        </div>
        <div className="tabular-nums">
          {coming > 0 ? `${c.ready} of ${c.total} imported` : "Ready to edit"}
          {c.ready > 0 && ` · ${c.logged} logged`}
        </div>
      </div>
      {(list.imports_paused || list.logging_paused) && (
        <div className="mb-2 rounded-sm bg-warning-tint px-2 py-1.5 text-fine text-foreground">
          {list.imports_paused && <p>Importing is paused: {list.imports_paused}</p>}
          {list.logging_paused && <p>Logging is paused: {list.logging_paused}</p>}
          {/* Clips waiting on Drive are only tried at their time, so trying
              now means asking for them again, not just looking again. */}
          <button onClick={() => (c.drive_waiting ? act("retry") : refresh())} disabled={busy !== null} className="mt-1 text-link hover:underline">
            {c.drive_waiting ? "Try Google Drive again now" : "Try again"}
          </button>
        </div>
      )}
      <div className="flex flex-wrap gap-x-1 gap-y-0.5 mb-3 -ml-1.5">
        {list.sources.length > 0 && <button onClick={() => act("sync")} disabled={busy !== null} className={railAction} title="Look in the folders again for files added since">
          {busy === "sync" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Check for new files
        </button>}
        {failed > 0 && (
          <button onClick={() => act("retry")} disabled={busy !== null} className={railAction}>
            {busy === "retry" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Redo2 className="w-3.5 h-3.5" />} Retry {failed} failed
          </button>
        )}
        <FolderMenu
          onPick={onAddFolder}
          trigger={
            <button className={railAction}>
              <Plus className="w-3.5 h-3.5" /> Add folder
            </button>
          }
        />
      </div>
      {note && <p className="text-fine text-muted mb-2">{note}</p>}
      {groups.map(({ folder, items, prefix }) => (
        <details key={folder} open className="group/folder mb-2">
          <summary className="flex items-center gap-1 py-1 text-fine text-muted cursor-pointer list-none [&::-webkit-details-marker]:hidden hover:text-foreground">
            <ChevronRight className="w-3.5 h-3.5 shrink-0 transition-transform group-open/folder:rotate-90" />
            <span className="truncate">{folder}</span>
            <span className="ml-auto tabular-nums text-faint">{items.length}</span>
          </summary>
          <div className={`mt-1 ${TILE_GRID}`}>
            {items.map((i) => (
              <FootageTile key={i.id} item={i} label={i.name.slice(prefix.length)} onAdd={onAdd} onDelete={onDelete} />
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}

function FootageTile({
  item,
  label,
  onAdd,
  onDelete,
}: {
  item: FootageItem;
  /** The name less what the folder's names share. */
  label: string;
  onAdd: (a: Asset, range?: Range) => void;
  onDelete: (a: Asset) => void;
}) {
  const asset = item.status === "ready" ? item.asset : null;
  const line = footageLine(item);
  const about = useId();
  // The log is not shown: the picture and the name tell the clips apart. It
  // stays in the page, read by screen readers and by agents.
  const description = [
    item.log && `${KIND_LABEL[item.log.kind]}${item.log.quality === "unusable" ? ", unusable" : ""}`,
    line,
    asset && highlightsText(asset),
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <div className="relative group/tile min-w-0">
      <button
        onClick={() => asset && onAdd(asset)}
        disabled={!asset}
        title={asset ? `${item.name}\nAdd to timeline` : `${item.name}\n${line}`}
        aria-label={asset ? `Add ${item.name} to the timeline` : `${item.name}: ${line}`}
        aria-describedby={about}
        className="block w-full text-left"
      >
        {asset ? (
          <ScrubFace asset={asset} onPickHighlight={(r) => onAdd(asset, r)} />
        ) : (
          <TileFace blank>
            {item.status === "importing" ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : item.status === "failed" ? (
              <X className="w-4 h-4 text-danger" />
            ) : (
              <Film className="w-4 h-4" />
            )}
            <span className={`px-2 text-center line-clamp-2 ${item.status === "failed" ? "text-danger" : ""}`}>{line}</span>
          </TileFace>
        )}
        <span className="mt-1 block text-fine text-muted truncate group-hover/tile:text-foreground">{label}</span>
        {asset && item.log_status === "failed" && (
          <span className="block text-fine text-danger truncate" title={line}>
            Not logged
          </span>
        )}
      </button>
      <span id={about} className="sr-only">
        {description}
      </span>
      {asset && item.source_kind !== "library" && (
        <button
          onClick={() => onDelete(asset)}
          data-hover-only
          className={`absolute left-1 top-1 ${tileAction} hover:text-danger hover:bg-danger-tint`}
          aria-label={`Delete ${item.name} from this project`}
          title="Delete from this project"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

/** Tiles fill the rail: one column at its narrowest, two or more as it is dragged wider. */
const TILE_GRID = "grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-x-2 gap-y-3";
/** A tile's picture, the whole frame on black: a tall clip sits between bars, never cropped. */
const FACE_MEDIA = "absolute inset-0 w-full h-full object-contain";
/** A small button on a tile's picture, shown on hover or keyboard focus. */
const tileAction =
  "grid place-items-center w-6 h-6 rounded-xs bg-surface/90 text-muted hover:text-foreground opacity-0 transition-opacity group-hover/tile:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

/**
 * A tile's picture in the media rail: the clip's length at its top right and
 * its highlights along its foot. `blank` is the face of one with no picture
 * yet, holding its status.
 */
function TileFace({
  asset,
  blank,
  audio,
  at = null,
  onPointerMove,
  onPointerLeave,
  onPickHighlight,
  children,
}: {
  asset?: Asset;
  blank?: boolean;
  audio?: boolean;
  /** While scrubbing: the time shown, in place of the length. */
  at?: number | null;
  onPointerMove?: (e: React.PointerEvent<HTMLSpanElement>) => void;
  onPointerLeave?: () => void;
  /** Clicking a highlight's mark: adds only that part of the video. */
  onPickHighlight?: (range: Range) => void;
  children: React.ReactNode;
}) {
  const dur = asset?.duration ?? 0;
  return (
    <span
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      className={`relative block aspect-video overflow-hidden rounded-sm border border-border transition-shadow group-hover/tile:shadow-raised ${
        blank ? "bg-surface text-fine text-muted" : audio ? "bg-track-audio-tint" : "bg-black"
      }`}
    >
      {blank || audio ? <span className="absolute inset-0 flex flex-col items-center justify-center gap-1">{children}</span> : children}
      {dur > 0 && (
        // Backed, so it reads on a bright frame as well as a dark one.
        <span className={`absolute top-1 right-1 px-1 rounded-xs text-fine tabular-nums ${audio ? "text-track-audio" : "bg-black/50 text-white"}`}>
          {fmtClock(at ?? dur)}
        </span>
      )}
      {dur > 0 && asset?.highlights && <HighlightMarks ranges={asset.highlights} from={0} to={dur} onPick={onPickHighlight} />}
    </span>
  );
}

/**
 * A video tile's picture that follows a mouse across it: left to right is the
 * clip from start to end, in at most SCRUB_STEPS steps (one a second on a
 * short clip), so a frame already shown on this page is not fetched again.
 * The length gives way to the time shown. Touch has no hover, so there a tap
 * only adds the clip.
 */
function ScrubFace({ asset, onPickHighlight }: { asset: Asset; onPickHighlight?: (range: Range) => void }) {
  const [at, setAt] = useState<number | null>(null);
  const dur = asset.duration ?? 0;
  const steps = Math.max(1, Math.min(SCRUB_STEPS, Math.round(dur)));
  return (
    <TileFace
      asset={asset}
      at={at}
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse" || !(dur > 0)) return;
        const box = e.currentTarget.getBoundingClientRect();
        const k = Math.min(steps - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * steps)));
        setAt(((k + 0.5) * dur) / steps);
      }}
      onPointerLeave={() => setAt(null)}
      onPickHighlight={onPickHighlight}
    >
      {isInsta360Preview(asset.name) ? (
        // A 360 preview is shown flat, looking out of its front lens.
        <Still360 assetId={asset.id} t={at ?? 1} view={DEFAULT_VIEW} portrait={false} fit="contain" className={FACE_MEDIA} />
      ) : (
        <img src={frameUrl(asset, at ?? 1)} alt="" loading="lazy" className={FACE_MEDIA} />
      )}
    </TileFace>
  );
}

const SCRUB_STEPS = 30;

/** A video's highlights along the foot of a strip showing `from` to `to` of it. */
function HighlightMarks({ ranges, from, to, onPick }: { ranges: Range[]; from: number; to: number; onPick?: (range: Range) => void }) {
  const marks = ranges.flatMap((range) => marksIn([range], from, to).map((m) => ({ ...m, range })));
  if (!marks.length) return null;
  // With onPick (a library tile), a mark grows while the tile is hovered and a
  // click on it adds only that highlight. It is a span inside the tile's own
  // button, which may hold no other control, so it takes the click before the
  // tile does; keyboard and screen readers add one from the Highlights tab.
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute inset-x-0 bottom-0 h-1 ${onPick ? "transition-[height] duration-150 group-hover/tile:h-2.5" : ""}`}
    >
      {marks.map((m, k) => (
        <span
          key={k}
          onClick={
            onPick &&
            ((e) => {
              e.preventDefault();
              e.stopPropagation();
              onPick(m.range);
            })
          }
          title={onPick && `Add this highlight, ${fmtClock(m.range[0])} to ${fmtClock(m.range[1])}`}
          className={`highlight-fill absolute inset-y-0 min-w-1 rounded-[2px] ${onPick ? "pointer-events-auto cursor-pointer hover:brightness-125" : ""}`}
          style={{ left: `${m.left * 100}%`, width: `${m.width * 100}%` }}
        />
      ))}
    </span>
  );
}

/** A video's highlights in words, for its tile's description. */
function highlightsText(a: Asset): string {
  const h = a.highlights ?? [];
  if (!h.length) return "";
  const shown = h.slice(0, 8).map(([i, o]) => `${fmtClock(i)} to ${fmtClock(o)}`);
  return `${h.length} ${h.length === 1 ? "highlight" : "highlights"}: ${shown.join(", ")}${h.length > 8 ? ", and more" : ""}`;
}

/** The media rail's width on a wide screen: dragged by its edge, kept for the next visit. */
const RAIL_W = { min: 240, max: 720, initial: 240, key: "openvideo.railWidth" };

/** Whether the window is at least `px` wide, following it as it is resized. */
function useMinWidth(px: number) {
  const query = `(min-width: ${px}px)`;
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return wide;
}

/** A size the editor keeps on this device for the next visit, within its bounds. */
function useStoredSize(spec: { min: number; max: number; initial: number; key: string }) {
  const [n, setN] = useState(() => {
    try {
      const v = Number(localStorage.getItem(spec.key));
      return v >= spec.min ? Math.min(v, spec.max) : spec.initial;
    } catch {
      return spec.initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(spec.key, String(n));
    } catch {
      // Storage refused (a private window): the size lasts the visit.
    }
  }, [spec.key, n]);
  return [n, setN] as const;
}

/** The rail's right edge: drag it, or use the arrow keys; a double click puts it back. */
function RailResizer({ width, onWidth }: { width: number; onWidth: (w: number) => void }) {
  // Never more than half the window: the player beside it keeps the rest.
  const clamp = (w: number) => Math.round(Math.max(RAIL_W.min, Math.min(RAIL_W.max, window.innerWidth / 2, w)));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the media panel"
      aria-valuemin={RAIL_W.min}
      aria-valuemax={RAIL_W.max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize"
      onPointerDown={(e) => {
        e.preventDefault();
        const el = e.currentTarget;
        const x0 = e.clientX;
        el.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => onWidth(clamp(width + ev.clientX - x0));
        const end = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", end);
          el.removeEventListener("pointercancel", end);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", end);
        el.addEventListener("pointercancel", end);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          onWidth(clamp(width + (e.key === "ArrowRight" ? 32 : -32)));
        }
      }}
      onDoubleClick={() => onWidth(RAIL_W.initial)}
      className="hidden lg:block absolute top-0 bottom-0 -right-1 w-2 z-20 cursor-col-resize touch-none outline-none hover:bg-ring/30 focus-visible:bg-ring/30 active:bg-ring/40"
    />
  );
}

/** Where a folder of footage comes from: picked in the connected Drive, or a pasted link. */
type FolderFrom = "drive" | "link";

/**
 * The ways to bring a folder of footage in, as a menu on `trigger`. With
 * `onBlank`, starting empty is the first of them (a new project). With
 * `onFiles`, picking single files for the library is (the media rail's one
 * Google Drive button), and each item says where its clips end up.
 */
function FolderMenu({
  trigger,
  onBlank,
  onFiles,
  onPick,
  align = "end",
}: {
  trigger: React.ReactElement;
  onBlank?: () => void;
  onFiles?: () => void;
  onPick: (from: FolderFrom) => void;
  align?: "start" | "center" | "end";
}) {
  const [open, setOpen] = useState(false);
  const choose = (act: () => void) => () => {
    setOpen(false);
    act();
  };
  const item = (icon: React.ReactNode, label: string, hint: string) => (
    <>
      <span className="text-muted shrink-0">{icon}</span>
      <span className="min-w-0">
        <span className="block">{label}</span>
        <span className="block text-fine text-muted">{hint}</span>
      </span>
    </>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} width="w-80">
        <Command label={onBlank ? "Start a project" : "Add a folder"}>
          {onBlank && (
            <CommandItem value="blank" onSelect={choose(onBlank)}>
              {item(<FilePlus className="w-4 h-4" />, "Blank", "Start empty and upload clips")}
            </CommandItem>
          )}
          {onFiles && (
            <CommandItem value="files" onSelect={choose(onFiles)}>
              {item(<FileVideo className="w-4 h-4" />, "Files", "Copy videos or images into the library")}
            </CommandItem>
          )}
          <CommandItem value="drive" onSelect={choose(() => onPick("drive"))}>
            {onFiles
              ? item(<Folder className="w-4 h-4" />, "A whole folder", "Its clips come into this project, each one logged")
              : item(<Folder className="w-4 h-4" />, "From a Drive folder", "Pick one in your connected Google Drive")}
          </CommandItem>
          <CommandItem value="link" onSelect={choose(() => onPick("link"))}>
            {onFiles
              ? item(<Link2 className="w-4 h-4" />, "A folder by its link", "Paste a link to a folder anyone can view")
              : item(<Link2 className="w-4 h-4" />, "From a Drive link", "Paste a link to a folder anyone can view")}
          </CommandItem>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Where a Drive walk is, deepest last. A deep path keeps its start and its
 * end; the middle collapses.
 */
function DriveCrumbs({ trail, onGo }: { trail: DriveFolder[]; onGo: (at: number) => void }) {
  const crumbs: ({ folder: DriveFolder; at: number } | "gap")[] =
    trail.length > 3
      ? [{ folder: trail[0], at: 0 }, "gap", ...trail.slice(-2).map((f, i) => ({ folder: f, at: trail.length - 2 + i }))]
      : trail.map((f, i) => ({ folder: f, at: i }));
  return (
    <nav className="flex items-center gap-1 min-w-0 flex-1 text-fine text-muted">
      {crumbs.map((c, i) =>
        c === "gap" ? (
          <span key="gap" className="flex items-center gap-1 shrink-0 text-faint">
            <ChevronRight className="w-3 h-3" />…
          </span>
        ) : (
          <span key={c.folder.id} className="flex items-center gap-1 min-w-0">
            {i > 0 && <ChevronRight className="w-3 h-3 shrink-0 text-faint" />}
            <button
              onClick={() => onGo(c.at)}
              disabled={c.at === trail.length - 1}
              className="truncate hover:text-foreground disabled:text-foreground disabled:hover:text-foreground"
            >
              {c.folder.name}
            </button>
          </span>
        ),
      )}
    </nav>
  );
}

/**
 * A folder picked in the org's connected Google Drive: its videos, and those
 * in every folder inside it, become the project's footage, read through the
 * connection. It needn't be shared, and Drive's limit on shared links
 * doesn't apply. The walk starts at the org's folder limit when it has one.
 */
function DriveFolderDialog({
  title,
  submitLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  submitLabel: string;
  /** Throws with the reason the folder can't be used. */
  onSubmit: (folder: DriveFolder) => Promise<void>;
  onClose: () => void;
}) {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [trail, setTrail] = useState<DriveFolder[]>([]);
  const [folders, setFolders] = useState<DriveFolder[] | null>(null);
  const [videos, setVideos] = useState<DriveFile[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const here = trail[trail.length - 1];
  // My Drive's root and Shared with me are places to walk through, not folders to take.
  const pickable = !!here && here.id !== "root" && here.id !== "sharedWithMe";

  useEffect(() => {
    api
      .get<{ connected: boolean; folder: DriveFolder | null }>("/api/drive")
      .then((s) => {
        setConnected(s.connected);
        setTrail([s.folder ?? { id: "root", name: "My Drive" }]);
      })
      .catch((e) => setErr(String((e as Error).message)));
  }, []);

  const load = useCallback(
    async (page?: string) => {
      if (!here) return;
      const qs = new URLSearchParams({ kind: "media", folder: here.id });
      if (page) qs.set("page", page);
      const r = await api.get<{ folders: DriveFolder[]; files: DriveFile[]; nextPageToken: string | null }>(`/api/drive/files?${qs}`);
      const found = r.files.filter((f) => f.mimeType.startsWith("video/"));
      setFolders((cur) => (page && cur ? [...cur, ...r.folders] : r.folders));
      setVideos((cur) => (page ? [...cur, ...found] : found));
      setNext(r.nextPageToken);
    },
    [here],
  );

  useEffect(() => {
    if (!connected || !here) return;
    setErr("");
    load().catch((e) => setErr(String((e as Error).message)));
  }, [connected, here, load]);

  const go = (to: DriveFolder[]) => {
    setTrail(to);
    setFolders(null);
    setVideos([]);
    setNext(null);
  };

  const submit = async () => {
    if (!pickable || busy) return;
    setBusy(true);
    setErr("");
    try {
      await onSubmit(here);
    } catch (e) {
      setErr(String((e as Error).message));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={title}
      icon={<Folder className="w-4 h-4 text-muted" />}
      description="Pick a folder in your connected Google Drive. Every video in it, and in the folders inside it, is copied into this project and logged clip by clip, in the background. It comes through your Drive connection, so the folder doesn't need to be shared."
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button onClick={onClose} className={btnGhost}>
            Cancel <Kbd>esc</Kbd>
          </button>
          {connected && (
            <button onClick={submit} disabled={!pickable || busy} className={btnPrimary}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Folder className="w-4 h-4" />}
              {busy ? "Reading the folder" : submitLabel}
            </button>
          )}
        </>
      }
    >
      {connected === false ? (
        <p className="mt-4 text-body-sm text-muted">
          Google Drive isn't connected yet. Connect Google Drive in your Clawnify dashboard under Integrations, then open
          this again, or paste the folder's link instead.
        </p>
      ) : (
        <div className="mt-4">
          <div className="flex items-center gap-2 mb-2 min-h-7">
            <DriveCrumbs trail={trail} onGo={(at) => go(trail.slice(0, at + 1))} />
          </div>
          <div className="max-h-80 overflow-y-auto scroll-slim -ml-2 pr-1">
            {folders === null ? (
              /* Loading is the shape of the answer, never a spinner. */
              [0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-3 px-2 py-2">
                  <div className="w-12 h-9 rounded-sm bg-surface-sunken animate-pulse" />
                  <div className="h-3 w-1/2 rounded-full bg-surface-sunken animate-pulse" />
                </div>
              ))
            ) : folders.length === 0 && videos.length === 0 ? (
              <p className="px-2 py-4 text-center text-fine text-muted">No folders or videos in here.</p>
            ) : (
              <>
                {folders.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => go([...trail, f])}
                    className="w-full flex items-center gap-3 px-2 py-2 rounded-sm text-left hover:bg-surface-sunken"
                  >
                    <span className="grid place-items-center w-12 h-9 rounded-sm bg-surface-sunken text-muted shrink-0">
                      <Folder className="w-4 h-4" />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body-sm">{f.name}</span>
                    <ChevronRight className="w-4 h-4 text-faint shrink-0" />
                  </button>
                ))}
                {/* What taking this folder brings in: shown, not picked one by one. */}
                {videos.map((f) => (
                  <div key={f.id} className="flex items-center gap-3 px-2 py-2 text-muted">
                    <span className="grid place-items-center w-12 h-9 rounded-sm bg-surface-sunken shrink-0 overflow-hidden">
                      {f.thumbnail ? <img src={f.thumbnail} alt="" className="w-full h-full object-cover" loading="lazy" /> : <Film className="w-4 h-4" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body-sm">{f.name}</span>
                      <span className="block text-fine text-faint tabular-nums">
                        {[fmtBytes(f.size), f.duration ? fmtTime(f.duration) : ""].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </div>
                ))}
                {next && (
                  <button onClick={() => load(next).catch((e) => setErr(String((e as Error).message)))} className={`${btnGhost} ${stretch} mt-1`}>
                    Load more
                  </button>
                )}
              </>
            )}
          </div>
          {here && (
            <p className="mt-2 text-fine text-muted">
              {pickable ? `Takes “${here.name}” and every folder inside it.` : "Open a folder to choose it."}
            </p>
          )}
          {err && <p className="mt-2 text-fine text-danger break-words">{err}</p>}
        </div>
      )}
    </Dialog>
  );
}

/**
 * A link to a Drive folder anyone with the link can view: its videos, and
 * those in every folder inside it, become the project's footage.
 */
function FolderLinkDialog({
  title,
  submitLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  submitLabel: string;
  /** Throws with the reason the folder can't be used. */
  onSubmit: (url: string) => Promise<void>;
  onClose: () => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      await onSubmit(url.trim());
    } catch (e) {
      setErr(String((e as Error).message));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={title}
      icon={<Folder className="w-4 h-4 text-muted" />}
      description="Paste the link to a Google Drive folder that anyone with the link can view. Every video in it, and in the folders inside it, is copied into this project and logged clip by clip: what it shows, what is said, and its best moments. That runs in the background, so you can close the project meanwhile."
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className={btnGhost}>
            Cancel <Kbd>esc</Kbd>
          </button>
          <button onClick={submit} disabled={!url.trim() || busy} className={btnPrimary}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Folder className="w-4 h-4" />}
            {busy ? "Reading the folder" : submitLabel}
          </button>
        </>
      }
    >
      <form
        className="mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          className={inputCls}
          placeholder="https://drive.google.com/drive/folders/…"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-label="Google Drive folder link"
          data-autofocus
        />
      </form>
      {err && <p className="mt-2 text-fine text-danger">{err}</p>}
    </Dialog>
  );
}

// ── ask for a change ────────────────────────────────────────────────────────

/**
 * Change the cut by asking. The model calls checked operations on the server
 * rather than writing the document, and the answer says what it did, so an
 * edit is reviewable instead of a black box. The whole pass is one undo step.
 */
// ── Google Drive picker ─────────────────────────────────────────────────────

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  modifiedTime: string | null;
  duration: number | null;
  thumbnail: string | null;
}

interface DriveFolder {
  id: string;
  name: string;
}

/**
 * Files on their way into the library, one row each: how far along, and a
 * way to stop it. A failed one says why and offers Retry, which resumes a
 * video from where it stopped rather than sending it again.
 */
function UploadTray({ uploads }: { uploads: UploadItem[] }) {
  return (
    <ul className="mb-3 space-y-1.5" aria-label="Uploads">
      {uploads.map((u) => {
        const pct = u.size ? Math.min(100, Math.round((u.sent / u.size) * 100)) : 0;
        return (
          <li key={u.id} className="rounded-sm bg-surface shadow-edge px-2 py-1.5">
            <div className="flex items-center gap-1.5">
              <span className="flex-1 min-w-0 truncate text-fine" title={u.name}>
                {u.name}
              </span>
              {u.status === "failed" && (
                <button onClick={() => retryUpload(u.id)} className="text-fine text-foreground hover:underline shrink-0">
                  Retry
                </button>
              )}
              <button
                onClick={() => cancelUpload(u.id)}
                className="grid place-items-center w-5 h-5 rounded-xs text-faint hover:text-foreground hover:bg-surface-sunken shrink-0"
                aria-label={u.status === "failed" ? `Discard ${u.name}` : `Cancel uploading ${u.name}`}
                title={u.status === "failed" ? "Discard" : "Cancel upload"}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            {u.status === "failed" ? (
              <p className="text-fine text-danger mt-0.5">{u.error}</p>
            ) : (
              <>
                <div
                  className="mt-1 h-1 rounded-full bg-border overflow-hidden"
                  role="progressbar"
                  aria-label={`Uploading ${u.name}`}
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
                </div>
                <p className="text-fine text-muted mt-0.5 tabular-nums">
                  {u.status === "finishing"
                    ? "Adding to the library…"
                    : `${pct}% of ${fmtBytes(u.size)}`}
                </p>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function fmtBytes(n: number | null): string {
  if (!n) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

/**
 * Footage handed to the media service is not playable while it ingests, so
 * the library says so and the clip stays out of the timeline until it is.
 * Polls only while something is still pending.
 */
function useMediaReady(assets: Asset[]): { ready: Set<string>; ingesting: Set<string>; failed: Set<string> } {
  const [ready, setReady] = useState<Set<string>>(new Set());
  // Only what the service has actually reported as not ready yet. Until the
  // first answer a clip is merely unknown, and calling it "Preparing" flashed
  // that label on every page load for footage that had long been ready.
  const [ingesting, setIngesting] = useState<Set<string>>(new Set());
  // Footage the service gave up on never becomes ready, so it is not asked
  // about again; otherwise an open editor asks every 5 s for as long as it is open.
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const pending = assets.filter((a) => a.media_uid && !ready.has(a.id) && !failed.has(a.id)).map((a) => a.id);
  const key = pending.join(",");

  // One pass at a time, 5 s apart, and none left running once the set changes:
  // a pass over hundreds of clips takes minutes, and a fixed interval stacked
  // them up, every one asking about every clip.
  useEffect(() => {
    if (!key) return;
    return repeatPasses(async (stopped) => {
      const done: string[] = [];
      const waiting: string[] = [];
      const broken: string[] = [];
      for (const id of key.split(",")) {
        if (stopped()) return;
        let verdict: ReturnType<typeof playbackVerdict>;
        try {
          verdict = playbackVerdict(await api.get<{ ready: boolean; state?: string }>(`/api/assets/${id}/playback`));
        } catch (err) {
          verdict = playbackVerdict(err as { status?: number; code?: string });
        }
        // A retry is a hiccup: asked again on the next pass.
        if (verdict === "ready") done.push(id);
        else if (verdict === "failed") broken.push(id);
        else if (verdict === "waiting") waiting.push(id);
      }
      if (stopped()) return;
      if (done.length) setReady((cur) => new Set([...cur, ...done]));
      if (broken.length) setFailed((cur) => new Set([...cur, ...broken]));
      setIngesting(new Set(waiting));
    }, 5000);
  }, [key]);

  return { ready, ingesting, failed };
}

// ── captions ────────────────────────────────────────────────────────────────

interface TranscriptState {
  status: "loading" | "ready" | "no_speech" | "unavailable" | "preparing" | "transcribing" | "error";
  cues: Cue[];
}

/**
 * The transcripts of the clips on the timeline, in the captions' language.
 * The media service makes one in minutes, so pending ones are asked again
 * until they arrive. Footage in app storage has none.
 */
function useTranscripts(
  assetIds: string[],
  lang: string,
  active: boolean,
): [Map<string, TranscriptState>, (src: string, vtt: string) => void] {
  const [states, setStates] = useState<Map<string, TranscriptState>>(new Map());
  const key = `${lang}|${assetIds.join(",")}`;

  useEffect(() => {
    if (!active || assetIds.length === 0) return;
    let dead = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Set<string>();

    const pass = async () => {
      const next = new Map<string, TranscriptState>();
      let waiting = false;
      for (const id of assetIds) {
        if (done.has(id)) continue;
        try {
          const r = await api.get<{ status: TranscriptState["status"]; vtt?: string }>(
            `/api/assets/${id}/transcript?lang=${lang}`,
          );
          next.set(`asset:${id}`, { status: r.status, cues: r.vtt ? parseVtt(r.vtt) : [] });
          if (r.status === "preparing" || r.status === "transcribing") waiting = true;
          else done.add(id);
        } catch {
          next.set(`asset:${id}`, { status: "error", cues: [] });
        }
      }
      if (dead) return;
      setStates((cur) => new Map([...cur, ...next]));
      if (waiting) timer = setTimeout(pass, 10_000);
    };
    void pass();
    return () => {
      dead = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, active]);

  /** A transcript changed here (a corrected cue): show it without asking again. */
  const set = useCallback(
    (src: string, vtt: string) => setStates((cur) => new Map(cur).set(src, { status: "ready", cues: parseVtt(vtt) })),
    [],
  );
  return [states, set];
}

const CAPTION_LANGUAGES: [string, string][] = [
  ["en", "English"],
  ["it", "Italiano"],
  ["es", "Español"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["nl", "Nederlands"],
  ["pt", "Português"],
  ["pl", "Polski"],
  ["cs", "Čeština"],
  ["ru", "Русский"],
  ["ja", "日本語"],
  ["ko", "한국어"],
];

const TRANSCRIPT_LABEL: Record<TranscriptState["status"], string> = {
  loading: "Checking…",
  ready: "Transcript ready",
  no_speech: "No speech found",
  unavailable: "Kept in the app's own storage, which has no transcripts. Upload it again to get one.",
  preparing: "Still being prepared…",
  transcribing: "Transcribing…",
  error: "Could not load the transcript",
};

/**
 * Save a video's transcript as a text file. Asking is also what starts a
 * transcript that was never made, so the answer may be to come back for it.
 * Returns what to tell the person when there is no file yet, else "".
 */
async function downloadTranscript(a: Asset, lang?: string): Promise<string> {
  const r = await fetch(`/api/assets/${a.id}/transcript/text${lang ? `?lang=${lang}` : ""}`).catch(() => null);
  if (!r?.ok) return (r && (await errJson(r)).error) || "The transcript could not be downloaded. Try again.";
  const url = URL.createObjectURL(await r.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `${a.name.replace(/\.[^.]+$/, "")} transcript.txt`;
  link.click();
  URL.revokeObjectURL(url);
  return "";
}

/** One segmented choice, the pattern the panel uses for every setting. */
function Choice<T extends string | number | boolean>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="inline-flex w-full items-center gap-0.5 rounded-sm bg-surface p-0.5 shadow-edge" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={String(v)}
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          className={`flex-1 h-6 rounded-xs text-fine ${value === v ? "bg-surface-sunken text-foreground" : "text-muted hover:text-foreground"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function CaptionsPanel({
  edl,
  update,
  transcripts,
  setTranscript,
  segments,
  seek,
  clips,
}: {
  edl: Edl;
  update: (fn: (d: Edl) => void, coalesce?: boolean) => void;
  transcripts: Map<string, TranscriptState>;
  setTranscript: (src: string, vtt: string) => void;
  segments: Segment[];
  seek: (t: number) => void;
  clips: Asset[];
}) {
  const cfg = edl.captions ?? DEFAULT_CAPTIONS;
  const set = (patch: Partial<ProjectCaptions>) =>
    update((d) => {
      d.captions = { ...(d.captions ?? DEFAULT_CAPTIONS), ...patch };
    });
  const setStyle = (patch: Partial<CaptionStyle>) => set({ style: { ...cfg.style, ...patch } });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-body-sm">Show captions</span>
        <button
          role="switch"
          aria-checked={cfg.enabled}
          aria-label="Show captions"
          onClick={() => set({ enabled: !cfg.enabled })}
          className={`relative w-9 h-5 rounded-full transition-colors ${cfg.enabled ? "bg-primary" : "bg-border"}`}
        >
          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-surface shadow-raised transition-all ${cfg.enabled ? "left-4.5" : "left-0.5"}`} />
        </button>
      </div>
      <p className="text-fine text-faint">
        Captions come from each clip's transcript, so they follow every trim, split and reorder. One style for the
        whole video.
      </p>

      <div>
        <Zone>Language</Zone>
        <div className="grid grid-cols-2 gap-1">
          {CAPTION_LANGUAGES.map(([code, name]) => (
            <button
              key={code}
              onClick={() => set({ lang: code })}
              aria-pressed={cfg.lang === code}
              className={`h-7 rounded-xs text-fine truncate px-1 ${cfg.lang === code ? "bg-surface text-foreground shadow-edge" : "text-muted hover:text-foreground"}`}
            >
              {name}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <Zone>Style</Zone>
        <Choice
          label="Position"
          value={cfg.style.position}
          options={[["bottom", "Bottom"], ["top", "Top"]]}
          onChange={(position) => setStyle({ position })}
        />
        {/* 0.08 is the default and 0.2 what clips made for social use, clear of the apps' own buttons. */}
        <div className="text-fine text-muted">
          <div className="mb-1">Distance from edge</div>
          <Choice
            label="Distance from edge"
            value={cfg.style.margin}
            options={[[0.03, "XS"], [0.08, "S"], [0.14, "M"], [0.2, "L"]]}
            onChange={(margin) => setStyle({ margin })}
          />
        </div>
        <div className="text-fine text-muted">
          <div className="mb-1">Size</div>
          <Choice
            label="Size"
            value={cfg.style.size}
            options={[[0.035, "XS"], [0.045, "S"], [0.055, "M"], [0.07, "L"]]}
            onChange={(size) => setStyle({ size })}
          />
        </div>
        <Choice
          label="Line length"
          value={cfg.style.maxChars}
          options={[[22, "Short"], [32, "Medium"], [44, "Long"]]}
          onChange={(maxChars) => setStyle({ maxChars })}
        />
        <Choice
          label="Background"
          value={cfg.style.background}
          options={[[true, "Box"], [false, "No box"]]}
          onChange={(background) => setStyle({ background })}
        />
        <Choice
          label="Outline"
          value={!!cfg.style.outline}
          options={[[true, "Outline"], [false, "No outline"]]}
          onChange={(outline) => setStyle({ outline })}
        />
        <label className="flex items-center justify-between gap-2 text-fine text-muted">
          Text color
          {/* The value is a colour authored into the video, not app chrome. */}
          <input type="color" className="field p-1 w-16" value={cfg.style.color.slice(0, 7)} onChange={(e) => setStyle({ color: e.target.value })} />
        </label>
      </div>

      <div>
        <Zone>Clips</Zone>
        {clips.length === 0 ? (
          <p className="text-fine text-faint">Put a video on the timeline to caption it.</p>
        ) : (
          <ul className="space-y-1.5">
            {clips.map((a) => {
              const state = transcripts.get(`asset:${a.id}`)?.status ?? "loading";
              return (
                <li key={a.id} className="text-fine">
                  <div className="truncate text-foreground">{a.name}</div>
                  <div className={state === "ready" ? "text-success" : "text-faint"}>{TRANSCRIPT_LABEL[state]}</div>
                  {state === "ready" && (
                    <a
                      href={`/api/assets/${a.id}/transcript/text?lang=${cfg.lang}`}
                      download
                      className="inline-flex items-center gap-1 text-link underline decoration-border underline-offset-2"
                    >
                      <Download className="w-3 h-3" /> Download transcript
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <CaptionWords lang={cfg.lang} segments={segments} transcripts={transcripts} setTranscript={setTranscript} seek={seek} />
    </div>
  );
}

/**
 * What the captions say, cue by cue, for the speech on the timeline. A cue is
 * corrected in the clip's transcript, so the fix shows in every video cut
 * from that clip.
 */
function CaptionWords({
  lang,
  segments,
  transcripts,
  setTranscript,
  seek,
}: {
  lang: string;
  segments: Segment[];
  transcripts: Map<string, TranscriptState>;
  setTranscript: (src: string, vtt: string) => void;
  seek: (t: number) => void;
}) {
  const [error, setError] = useState("");
  const rows = segments.flatMap((sg) => {
    if (sg.el.type !== "video" || !sg.el.src.startsWith("asset:")) return [];
    const src = sg.el.src;
    const from = (sg.el as MainVideo).trimStart ?? 0;
    const cues = transcripts.get(src)?.cues ?? [];
    return cues
      .filter((cue) => cue.end > from && cue.start < from + sg.dur)
      .map((cue) => ({ src, cue, at: sg.start + Math.max(0, cue.start - from) }));
  });
  if (rows.length === 0) return null;

  const save = async (src: string, cue: Cue, text: string) => {
    const next = text.replace(/\s+/g, " ").trim();
    if (!next || next === cue.text) return;
    setError("");
    try {
      const r = await api.send<{ vtt: string }>("PUT", `/api/assets/${src.slice(6)}/transcript/cues`, { lang, start: cue.start, text: next });
      setTranscript(src, r.vtt);
    } catch (e) {
      setError(`That correction was not saved: ${(e as Error).message}`);
    }
  };

  return (
    <div>
      <Zone>Words</Zone>
      <p className="text-fine text-faint mb-2">Fix a misheard word or a name's spelling. It changes in every video cut from that clip.</p>
      {error && <p className="text-fine text-danger mb-2" role="alert">{error}</p>}
      <ul className="space-y-2">
        {rows.map(({ src, cue, at }, n) => (
          <li key={`${src}-${cue.start}-${n}`}>
            <button onClick={() => seek(at)} className="text-fine text-muted hover:text-foreground tabular-nums" aria-label={`Go to ${fmtTime(at)}`}>
              {fmtTime(at)}
            </button>
            <textarea
              // Remounts with the saved text, so a correction the server tidied shows as kept.
              key={cue.text}
              defaultValue={cue.text}
              rows={2}
              maxLength={500}
              aria-label={`Caption at ${fmtTime(at)}`}
              className="field w-full h-auto px-2 py-1.5 text-fine resize-none"
              onBlur={(e) => void save(src, cue, e.target.value)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

interface DriveImportJob {
  id: string; file_id: string; name: string;
  state: "queued" | "uploading" | "processing" | "ready" | "failed" | "cancelling" | "cancelled";
  received: number; size: number; asset_id: string | null;
  error: { code: string; message: string } | null;
}
const IMPORT_LABEL: Record<DriveImportJob["state"], string> = {
  queued: "Queued", uploading: "Importing", processing: "Processing video", ready: "In your library",
  failed: "Import failed", cancelling: "Cancelling", cancelled: "Cancelled",
};
const importActive = (j: DriveImportJob) => ["queued", "uploading", "processing", "cancelling"].includes(j.state);

/** Search the org's Google Drive and copy picked files into the library. */
function DriveDialog({
  kind,
  onImported,
  onClose,
}: {
  kind: "media" | "audio";
  onImported: (a: Asset) => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<{ connected: boolean; folder: DriveFolder | null } | null>(null);
  // Where we are, deepest last. The first entry is the org's folder limit, or
  // My Drive when there is none; the picker can never walk above it.
  const [trail, setTrail] = useState<DriveFolder[]>([]);
  const [search, setSearch] = useState("");
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [files, setFiles] = useState<DriveFile[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [picked, setPicked] = useState<DriveFile | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [imports, setImports] = useState<DriveImportJob[]>([]);
  const delivered = useRef(new Set<string>());
  const onAsset = useRef(onImported);
  onAsset.current = onImported;
  const refreshImports = useCallback(async () => {
    const r = await api.get<{ imports: DriveImportJob[] }>("/api/drive/imports");
    setImports(r.imports);
    const ready = r.imports.filter((j) => j.state === "ready" && j.asset_id && !delivered.current.has(j.id));
    if (ready.length) {
      const assets = await api.get<Asset[]>("/api/assets");
      for (const j of ready) {
        const asset = assets.find((a) => a.id === j.asset_id);
        if (asset) { onAsset.current(asset); delivered.current.add(j.id); setImported((cur) => new Set(cur).add(j.file_id)); }
      }
    }
  }, []);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { await refreshImports(); } catch { /* a transient poll failure does not stop the import */ }
      if (!stopped) timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [refreshImports]);
  const [savingFolder, setSavingFolder] = useState(false);
  const [err, setErr] = useState("");

  const here = trail[trail.length - 1];

  useEffect(() => {
    api
      .get<{ connected: boolean; folder: DriveFolder | null }>("/api/drive")
      .then((s) => {
        setStatus(s);
        setTrail([s.folder ?? { id: "root", name: "My Drive" }]);
      })
      .catch((e) => setErr(String((e as Error).message)));
  }, []);

  const load = useCallback(
    async (page?: string) => {
      if (!here) return;
      const qs = new URLSearchParams({ kind, folder: here.id });
      if (search.trim()) qs.set("q", search.trim());
      if (page) qs.set("page", page);
      const r = await api.get<{ folders: DriveFolder[]; files: DriveFile[]; nextPageToken: string | null }>(
        `/api/drive/files?${qs}`,
      );
      setFolders(page ? (cur) => [...cur, ...r.folders] : r.folders);
      setFiles((cur) => (page && cur ? [...cur, ...r.files] : r.files));
      setNext(r.nextPageToken);
    },
    [kind, search, here],
  );

  // Search as you type, a beat after the last key; also reloads on a move.
  useEffect(() => {
    if (!status?.connected || !here) return;
    const t = setTimeout(() => {
      setErr("");
      load().catch((e) => setErr(String((e as Error).message)));
    }, 300);
    return () => clearTimeout(t);
  }, [status, load, here]);

  const openFolder = (f: DriveFolder) => {
    setTrail((cur) => [...cur, f]);
    setFiles(null);
    setFolders([]);
    setPicked(null);
    setSearch("");
  };

  const goTo = (i: number) => {
    setTrail((cur) => cur.slice(0, i + 1));
    setFiles(null);
    setFolders([]);
    setPicked(null);
    setSearch("");
  };

  const setLimit = async (folderId: string | null) => {
    setSavingFolder(true);
    setErr("");
    try {
      const r = await api.send<{ folder: DriveFolder | null }>("PUT", "/api/drive/folder", { folderId });
      setStatus((cur) => (cur ? { ...cur, folder: r.folder } : cur));
      setTrail([r.folder ?? { id: "root", name: "My Drive" }]);
      setFiles(null);
      setFolders([]);
      setPicked(null);
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setSavingFolder(false);
    }
  };

  const importFile = async (f: DriveFile) => {
    setImporting(f.id);
    setErr("");
    try {
      const result = await api.send<Asset | { import: DriveImportJob }>("POST", "/api/drive/import", {
        fileId: f.id,
        ...(f.duration ? { duration: f.duration } : {}),
      });
      if ("import" in result) {
        setImports((cur) => [result.import, ...cur.filter((j) => j.id !== result.import.id)]);
      } else {
        onImported(result);
        setImported((cur) => new Set(cur).add(f.id));
      }
    } catch (e) {
      setErr(`${f.name}: ${String((e as Error).message)}`);
    } finally {
      setImporting(null);
    }
  };

  const actOnImport = async (job: DriveImportJob, action: "cancel" | "retry") => {
    setErr("");
    try {
      await api.send("POST", `/api/drive/imports/${job.id}/${action}`);
      await refreshImports();
    } catch (e) { setErr(String((e as Error).message)); }
  };

  const kindIcon = (t: string) =>
    t.startsWith("video/") ? <Film className="w-4 h-4" /> : t.startsWith("audio/") ? <Music className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />;

  const limited = !!status?.folder;
  const atLimitRoot = trail.length === 1;
  const atRoot = !limited && here?.id === "root";
  const canLimitHere = !atLimitRoot && here?.id !== "sharedWithMe";

  return (
    <Dialog
      title="Import from Google Drive"
      icon={<Cloud className="w-4 h-4 text-muted" />}
      description="Files are copied into your media library, so an edit keeps working if the original is moved or deleted."
      onClose={onClose}
      size="lg"
      footer={
        <button onClick={onClose} className={btnGhost}>
          Done <Kbd>esc</Kbd>
        </button>
      }
    >
      {status?.connected === false ? (
        <p className="mt-4 text-body-sm text-muted">
          Google Drive isn't connected yet. Connect Google Drive in your Clawnify dashboard under
          Integrations, then open this again.
        </p>
      ) : (
        <div className="mt-4">
          {imports.length > 0 && (
            <section aria-label="Drive imports" className="mb-3 space-y-2">
              <p className="text-fine text-muted">Imports continue when you close this window.</p>
              {imports.filter((j) => j.state !== "cancelled").slice(0, 8).map((job) => (
                <div key={job.id} className="rounded-sm bg-surface-sunken p-2 space-y-1">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-fine break-words">{job.name}</div>
                      <div className={job.state === "failed" ? "text-fine text-danger" : "text-fine text-muted"}>
                        {IMPORT_LABEL[job.state]}{job.state === "uploading" ? ` · ${fmtBytes(job.received)} of ${fmtBytes(job.size)}` : ""}
                      </div>
                    </div>
                    {importActive(job) && job.state !== "cancelling" && (
                      <button className={btnGhost} onClick={() => actOnImport(job, "cancel")} aria-label={`Cancel import of ${job.name}`}>Cancel</button>
                    )}
                    {job.state === "failed" && (
                      <button className={btnGhost} onClick={() => actOnImport(job, "retry")} aria-label={`Retry import of ${job.name}`}>Retry</button>
                    )}
                  </div>
                  {job.state === "uploading" && <progress className="w-full h-1" value={job.received} max={job.size} aria-label={`Import progress for ${job.name}`} />}
                  {job.error && <p className="text-fine text-danger break-words">{job.error.message}</p>}
                </div>
              ))}
            </section>
          )}
          {/* Where you are, and the org's one folder rule. */}
          <div className="flex items-center gap-2 mb-2 min-h-7">
            <DriveCrumbs trail={trail} onGo={goTo} />
            {limited && atLimitRoot ? (
              <button onClick={() => setLimit(null)} disabled={savingFolder} className={`${btnGhost} shrink-0`}>
                Show all of Drive
              </button>
            ) : (
              canLimitHere && (
                <button onClick={() => here && setLimit(here.id)} disabled={savingFolder} className={`${btnGhost} shrink-0`}>
                  Limit to this folder
                </button>
              )
            )}
          </div>

          <input
            className={inputCls}
            placeholder={kind === "audio" ? "Search audio in this folder" : "Search videos and images in this folder"}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search Google Drive"
            data-autofocus
          />

          <div className="mt-2 flex flex-col sm:flex-row gap-3">
            <div className="flex-1 min-w-0 max-h-80 overflow-y-auto scroll-slim -ml-2 pr-1">
              {files === null ? (
                /* Loading is the shape of the answer, never a spinner. */
                [0, 1, 2].map((i) => (
                  <div key={i} className="flex items-center gap-3 px-2 py-2">
                    <div className="w-12 h-9 rounded-sm bg-surface-sunken animate-pulse" />
                    <div className="flex-1 space-y-1.5">
                      <div className="h-3 w-2/3 rounded-full bg-surface-sunken animate-pulse" />
                      <div className="h-2.5 w-1/3 rounded-full bg-surface-sunken animate-pulse" />
                    </div>
                  </div>
                ))
              ) : folders.length === 0 && files.length === 0 ? (
                <p className="px-2 py-4 text-center text-fine text-muted">
                  {search.trim() ? "Nothing in this folder matches that name." : "This folder is empty."}
                </p>
              ) : (
                <>
                  {atRoot && files.length === 0 && folders.length === 1 && (
                    <p className="px-2 pt-1 pb-2 text-fine text-faint">
                      Nothing here in your own Drive. Files people shared with you are below.
                    </p>
                  )}
                  {folders.map((f) => (
                    <button
                      key={f.id}
                      onClick={() => openFolder(f)}
                      className="w-full flex items-center gap-3 px-2 py-2 rounded-sm text-left hover:bg-surface-sunken"
                    >
                      <span className="grid place-items-center w-12 h-9 rounded-sm bg-surface-sunken text-muted shrink-0">
                        <Folder className="w-4 h-4" />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-body-sm">{f.name}</span>
                      <ChevronRight className="w-4 h-4 text-faint shrink-0" />
                    </button>
                  ))}
                  {files.map((f) => {
                    const done = imported.has(f.id);
                    return (
                      <button
                        key={f.id}
                        onClick={() => setPicked(f)}
                        className={`w-full flex items-center gap-3 px-2 py-2 rounded-sm text-left hover:bg-surface-sunken ${picked?.id === f.id ? "bg-surface-sunken" : ""}`}
                      >
                        <span className="grid place-items-center w-12 h-9 rounded-sm bg-surface-sunken text-muted shrink-0 overflow-hidden">
                          {f.thumbnail ? (
                            <img src={f.thumbnail} alt="" className="w-full h-full object-cover" loading="lazy" />
                          ) : (
                            kindIcon(f.mimeType)
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body-sm">{f.name}</span>
                          <span className="block text-fine text-faint tabular-nums">
                            {[fmtBytes(f.size), f.duration ? fmtTime(f.duration) : ""].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        {done && <Check className="w-4 h-4 text-success shrink-0" />}
                      </button>
                    );
                  })}
                  {next && (
                    <button
                      onClick={() => load(next).catch((e) => setErr(String((e as Error).message)))}
                      className={`${btnGhost} ${stretch} mt-1`}
                    >
                      Load more
                    </button>
                  )}
                </>
              )}
            </div>

            {/* What you picked, before you commit to copying it. */}
            {picked && (
            <div className="w-full sm:w-56 shrink-0">
              <>
                <div className="space-y-2">
                  <div className="aspect-video rounded-sm bg-surface-sunken grid place-items-center overflow-hidden text-muted">
                    {picked.thumbnail ? (
                      <img src={picked.thumbnail} alt="" className="w-full h-full object-contain" />
                    ) : (
                      kindIcon(picked.mimeType)
                    )}
                  </div>
                  <div className="text-body-sm break-words">{picked.name}</div>
                  <div className="text-fine text-faint tabular-nums">
                    {[
                      fmtBytes(picked.size),
                      picked.duration ? fmtTime(picked.duration) : "",
                      picked.modifiedTime ? new Date(picked.modifiedTime).toLocaleDateString() : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                  {imported.has(picked.id) ? (
                    <div className="flex items-center gap-1.5 text-fine text-success">
                      <Check className="w-4 h-4" /> In your library
                    </div>
                  ) : (
                    <button
                      onClick={() => importFile(picked)}
                      disabled={importing !== null || imports.some((j) => j.file_id === picked.id && importActive(j))}
                      className={`${btnPrimary} ${stretch}`}
                    >
                      {importing === picked.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                      Import
                    </button>
                  )}
                  {importing === picked.id && (
                    <div className="text-fine text-muted">Starting the import…</div>
                  )}
                </div>
              </>
            </div>
            )}
          </div>
          {err && <div className="mt-2 text-fine text-danger break-words">{err}</div>}
        </div>
      )}
    </Dialog>
  );
}

// ── player ──────────────────────────────────────────────────────────────────

function Player({
  pane,
  edl,
  segments,
  total,
  playhead,
  playheadRef,
  mediaClock,
  mediaReady,
  waiting,
  captions,
  playing,
  resolveAsset,
  aim360,
  sel,
  setSel,
  update,
}: {
  pane: Pane;
  edl: Edl;
  segments: ReturnType<typeof mainSegments>;
  total: number;
  playhead: number;
  playheadRef: React.MutableRefObject<number>;
  /** Filled here so the master clock can follow the playing video. */
  mediaClock: React.MutableRefObject<(() => number | null) | null>;
  /** Filled here: whether everything due at the playhead can play now. The clock waits until it can. */
  mediaReady: React.MutableRefObject<(() => boolean) | null>;
  /** The clock is holding for media to load: everything stays paused where it is. */
  waiting: boolean;
  /** The project's captions, already laid onto the timeline, or null when off. */
  captions: { lines: CaptionLine[]; style: CaptionStyle } | null;
  playing: boolean;
  resolveAsset: (src: string) => Asset | undefined;
  /** How a clip of a 360 preview is aimed, drawn flat; null for any other clip (render360.tsx). */
  aim360: (el: { type: string; src: string; view360?: View; render360?: { id: string }; path360?: PathPoint[] }) => Aim | null;
  sel: Sel;
  setSel: (s: Sel) => void;
  /** `coalesce` folds this edit into the previous undo step (one drag, one step). */
  update: (fn: (d: Edl) => void, coalesce?: boolean) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  // Scale to FIT: the limiting dimension wins. `aspect-ratio` alone sized the
  // stage from the full width and let it run off the bottom of the pane
  // (max-height never applied, because the parent's height is indefinite), so
  // the frame was clipped.
  const [fit, setFit] = useState({ w: 0, h: 0, scale: 1 });
  const scale = fit.scale;
  const videoRefs = useRef(new Map<string, HTMLMediaElement>());
  const overlayRefs = useRef(new Map<string, HTMLMediaElement>());
  const audioRefs = useRef(new Map<string, HTMLMediaElement>());
  /** A ref callback that keeps `map` to the elements actually mounted. */
  const keep = (map: Map<string, HTMLMediaElement>, id: string) => (m: HTMLMediaElement | null) => {
    if (m) map.set(id, m);
    else map.delete(id);
  };
  // Media is mounted from just behind the playhead to a few seconds ahead of
  // it, not all at once: a clip has its first seconds buffered before its cut
  // comes up, and only a handful of sources share the connection at a time.
  // Everything mounted all at once had the clip about to play queue behind
  // twenty others, so it started late and the cut fell out of step.
  const AHEAD = 8;
  const BEHIND = 1;
  const near = (from: number, to: number) => to > playhead - BEHIND && from < playhead + AHEAD;

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => {
      // Content box, not border box: the pane carries padding, and measuring
      // through it puts the stage back over the edge it was meant to clear.
      const cs = getComputedStyle(box);
      const width = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const height = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const s = Math.min(width / edl.output.width, height / edl.output.height);
      if (s > 0 && Number.isFinite(s)) {
        setFit({ w: edl.output.width * s, h: edl.output.height * s, scale: s });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [edl.output.width, edl.output.height]);

  const cutLength = cutEnd(segments);
  const active = playhead >= cutLength ? segments.at(-1) : segments.find(s => playhead >= s.start && playhead < s.start + s.dur);
  // A transition under way, centred on its cut: both clips on screen from
  // `before` ahead of the cut to `after` past it. The clip under the playhead
  // stays `active`, the one the clock follows; the other plays alongside it,
  // into the footage past its trim.
  const across = segments.find(
    (s) => s.i > 0 && s.before + s.after > 0 && playhead >= s.start - s.before && playhead < s.start + s.after,
  );
  const blend =
    across?.el.transition
      ? {
          from: segments[across.i - 1],
          to: across,
          look: transitionLook(across.el.transition.type, (playhead - (across.start - across.before)) / (across.before + across.after), edl.output),
        }
      : null;
  type Seg = (typeof segments)[number];
  /** On screen and playing: the active clip, and both sides of a transition. */
  const live = (seg: Seg) => seg.dur > 0 && (seg === active || (!!blend && (seg === blend.from || seg === blend.to)));
  /** How a clip's layer is drawn now: as itself, or partway through a transition. */
  const layerLook = (seg: Seg) => (blend && seg === blend.from ? blend.look.from : blend && seg === blend.to ? blend.look.to : undefined);
  /** A clip's sound in a transition, on acrossfade's curve; 1 otherwise. */
  const crossGain = (seg: Seg) => (blend && seg === blend.from ? blend.look.gains[0] : blend && seg === blend.to ? blend.look.gains[1] : 1);
  const filterId = useId().replace(/:/g, "");
  // An element id can be any string; a url(#…) reference cannot.
  const adjustId = (elementId: string) => `${filterId}-adj-${elementId.replace(/[^\w-]/g, "_")}`;
  /** An overlay's opacity right now: its own times its fades. */
  const overlayOpacity = (el: { startTime: number; duration: number; opacity?: number; fadeIn?: number; fadeOut?: number }) =>
    (el.opacity ?? 1) * fadeGain(el, heardFor(el.startTime, el.duration, cutLength), playhead - el.startTime);

  // A cropped clip is placed from its source's own size (shared/crop.ts).
  const cropped: Asset[] = [];
  for (const el of [...edl.main.elements, ...(edl.overlays ?? []).flatMap((t) => t.elements)]) {
    const a = el.type !== "text" && (el.crop || ("split" in el && el.split)) ? resolveAsset(el.src) : undefined;
    if (a) cropped.push(a);
  }
  const shapes = useShapes(cropped);
  // The decoded frame's own size wins once the element has it: it is the
  // upright picture the export crops, whatever the media service reports.
  const [decoded, setDecoded] = useState(new Map<string, Shape>());
  const noteSize = (id: string) => (e: React.SyntheticEvent<HTMLVideoElement | HTMLImageElement>) => {
    const m = e.currentTarget;
    const width = m instanceof HTMLVideoElement ? m.videoWidth : m.naturalWidth;
    const height = m instanceof HTMLVideoElement ? m.videoHeight : m.naturalHeight;
    if (!width || !height) return;
    setDecoded((cur) => {
      const was = cur.get(id);
      return was && was.width === width && was.height === height ? cur : new Map(cur).set(id, { width, height });
    });
  };
  const shapeFor = (a: Asset) => decoded.get(a.id) ?? shapes.get(a.id);

  // The playing video's position on the timeline, for the master clock.
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    mediaClock.current = () => {
      const seg = activeRef.current;
      if (!seg || seg.el.type !== "video" || seg.dur <= 0) return null;
      const v = videoRefs.current.get(seg.el.id);
      // A paused or starved element is not a clock: let the wall clock carry
      // on rather than freezing the playhead while the buffer fills.
      if (!v || v.paused || v.readyState < 2) return null;
      // Never before the clip's own start. The clip coming in can sit a little
      // short of its trim at the cut (a transition's incoming side is only
      // nudged into step, and a browser may report a frame early for a trim
      // that falls between frames). Read as is, that put the playhead back on
      // the previous clip, which played on past the cut and handed back, and
      // the preview bounced between the two clips at that one cut.
      return Math.max(seg.start, seg.start + (v.currentTime - (seg.el.trimStart ?? 0)));
    };
    return () => {
      mediaClock.current = null;
    };
  }, [mediaClock]);

  // What must be able to play at the playhead for the preview to carry on in
  // step: the clip on screen (both, in a transition), the cutaways showing,
  // and the sound heard there. The clock waits for these rather than running
  // on while one of them is still loading.
  // Shown only when a wait lasts: most are a frame or two.
  const [showWait, setShowWait] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setShowWait(false);
      return;
    }
    const timer = setTimeout(() => setShowWait(true), 300);
    return () => clearTimeout(timer);
  }, [waiting]);
  const dueRef = useRef<() => HTMLMediaElement[]>(() => []);
  dueRef.current = () => {
    const out: (HTMLMediaElement | undefined)[] = [];
    for (const seg of segments) if (seg.el.type === "video" && live(seg)) { out.push(videoRefs.current.get(seg.el.id)); if(seg.el.split) out.push(videoRefs.current.get(`${seg.el.id}:bottom`)); }
    for (const track of edl.overlays ?? []) {
      if (track.hidden) continue;
      for (const el of track.elements) {
        if (el.type === "video" && playhead >= el.startTime && playhead < el.startTime + el.duration) out.push(overlayRefs.current.get(el.id));
      }
    }
    for (const track of edl.audio ?? []) {
      if (track.muted) continue;
      for (const el of track.elements) {
        const dur = el.duration ?? Math.max(0, (durCache.get(el.src) ?? 0) - (el.trimStart ?? 0) - (el.trimEnd ?? 0));
        if (playhead >= el.startTime && playhead < el.startTime + dur) out.push(audioRefs.current.get(el.id));
      }
    }
    // Not mounted yet counts as not ready: a stand-in that never loads.
    return out.map((m) => m ?? ({ readyState: 0, seeking: false } as HTMLMediaElement));
  };
  useEffect(() => {
    mediaReady.current = () => dueRef.current().every((m) => m.readyState >= 3 && !m.seeking);
    return () => {
      mediaReady.current = null;
    };
  }, [mediaReady]);

  // Sync media elements to the master clock.
  useEffect(() => {
    const t = playhead;
    // Waiting for media to load, everything holds where it is, together.
    const going = playing && !waiting;
    for (const seg of segments) {
      for (const view of seg.el.type === "video" && seg.el.split ? [seg.el.id, `${seg.el.id}:bottom`] : [seg.el.id]) {
      const v = videoRefs.current.get(view);
      if (!v || seg.el.type !== "video") continue;
      if (live(seg)) {
        // In a transition a clip plays past its trims. Where its source has
        // nothing there (it starts at 0:00, or ends) the edge frame holds, as
        // in the export; play() on an ended video would start it over instead.
        const end = Number.isFinite(v.duration) ? v.duration : Infinity;
        const raw = (seg.el.trimStart ?? 0) + (t - seg.start);
        const wanted = Math.max(0, Math.min(raw, end));
        const hold = raw < 0 || raw >= end - 0.05;
        // Playing, the video leads and needs no correction; only a real jump
        // (a scrub, or a cut to another clip) is worth a seek, because each
        // one empties the buffer. Paused, follow the playhead closely.
        if (seg === active && view === seg.el.id) {
          // The clip the clock follows needs no correction while it plays.
          const jumped = Math.abs(v.currentTime - wanted) > (going && !hold ? 0.75 : 0.05);
          if (jumped && !v.seeking) v.currentTime = wanted;
        } else {
          follow(v, wanted, going && !hold);
        }
        v.volume = Math.min(1, Math.min(1, seg.el.volume ?? 1) * fadeGain(seg.el, seg.dur, t - seg.start) * crossGain(seg));
        v.muted = view !== seg.el.id || seg.el.sourceAudio === false;
        if (going && !hold && v.paused) v.play().catch(() => {});
        if ((!going || hold) && !v.paused) v.pause();
      } else {
        if (!v.paused) v.pause();
        // The clip after the active one waits where it will start playing: its
        // first frame, or as far before it as its transition in reaches. A clip
        // that starts where it was last left, within the seek tolerance above,
        // runs ahead of the clock, and the playhead jumps when it takes over.
        // Every clip mounted ahead waits there, not only the next one: a
        // montage of one-second shots has several cuts inside the look-ahead.
        const first = Math.max(0, (seg.el.trimStart ?? 0) - seg.before);
        if (seg.start > t && !v.seeking && Math.abs(v.currentTime - first) > 0.05) v.currentTime = first;
      }
      }
    }
    // Cutaways and other video laid over the cut: they play, in step, as in
    // the export. Their own sound is not part of the cut.
    for (const track of edl.overlays ?? []) {
      for (const el of track.elements) {
        if (el.type !== "video") continue;
        const v = overlayRefs.current.get(el.id);
        if (!v) continue;
        v.muted = true;
        const showing = !track.hidden && t >= el.startTime && t < el.startTime + el.duration;
        if (showing) {
          follow(v, (el.trimStart ?? 0) + (t - el.startTime), going);
          if (going && v.paused) v.play().catch(() => {});
          if (!going && !v.paused) v.pause();
        } else {
          if (!v.paused) v.pause();
          if (el.startTime > t && !v.seeking && Math.abs(v.currentTime - (el.trimStart ?? 0)) > 0.05) v.currentTime = el.trimStart ?? 0;
        }
      }
    }
    for (const [ti, track] of (edl.audio ?? []).entries()) {
      for (const el of track.elements) {
        const a = audioRefs.current.get(el.id);
        if (!a) continue;
        const dur = el.duration ?? Math.max(0, (durCache.get(el.src) ?? 0) - (el.trimStart ?? 0) - (el.trimEnd ?? 0));
        const inWindow = t >= el.startTime && t < el.startTime + dur;
        const wanted = (el.trimStart ?? 0) + (t - el.startTime);
        if (inWindow && !track.muted) {
          follow(a, wanted, going);
          // The export's afade envelope, so fades sound in the preview as they will in the file.
          const gain = fadeGain(el, heardFor(el.startTime, dur, cutLength), t - el.startTime);
          a.volume = Math.min(1, el.volume ?? 1) * gain;
          if (going && a.paused) a.play().catch(() => {});
          if (!going && !a.paused) a.pause();
        } else {
          if (!a.paused) a.pause();
          // Waiting at its in-point, ready for when it comes in.
          if (el.startTime > t && !a.seeking && Math.abs(a.currentTime - (el.trimStart ?? 0)) > 0.05) a.currentTime = el.trimStart ?? 0;
        }
      }
      void ti;
    }
  }, [playhead, playing, waiting, segments, active, blend?.to, edl.audio, edl.overlays]);

  // Drag overlays on the stage (position as canvas fractions).
  const dragOverlay = (ti: number, i: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setSel({ area: "ovl", ti, i });
    const stage = stageRef.current!;
    const rect = stage.getBoundingClientRect();
    const el = (edl.overlays ?? [])[ti].elements[i];
    const startX = e.clientX;
    const startY = e.clientY;
    const ox = el.x;
    const oy = el.y;
    const move = (ev: PointerEvent) => {
      const nx = Math.max(0, Math.min(1, ox + (ev.clientX - startX) / rect.width));
      const ny = Math.max(0, Math.min(1, oy + (ev.clientY - startY) / rect.height));
      update((d) => {
        const t = d.overlays?.[ti]?.elements[i];
        if (t) {
          t.x = Math.round(nx * 1000) / 1000;
          t.y = Math.round(ny * 1000) / 1000;
        }
      }, true);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Clicking the picture selects the clip on screen, the way it would in any
  // editor; pressing on a filled clip and dragging also reframes it, in the
  // same gesture. Titles stop the event themselves, so they keep their drag.
  const onScreen = active && active.dur > 0 ? active.el : undefined;
  const reframable = onScreen?.fit === "cover" && !("split" in onScreen && onScreen.split);

  const stagePointerDown = (e: React.PointerEvent) => {
    if (!onScreen) return setSel(null);
    const i = edl.main.elements.findIndex((el) => el.id === onScreen.id);
    if (i < 0) return setSel(null);
    if (!(sel?.area === "main" && sel.i === i)) setSel({ area: "main", i });
    if (!reframable) return;

    const media = stageRef.current?.querySelector(`[data-clip="${CSS.escape(onScreen.id)}"]`);
    // A 360 clip is reframed in its flat view, the shape its render will have.
    const natural = aim360(onScreen)
      ? renderShape(edl.output)
      : media instanceof HTMLVideoElement
        ? { width: media.videoWidth, height: media.videoHeight }
        : media instanceof HTMLImageElement
          ? { width: media.naturalWidth, height: media.naturalHeight }
          : null;
    // Until the clip has loaded there is no frame to slide.
    if (!natural?.width || !natural.height) return;
    e.preventDefault();
    const overflow = coverOverflow(croppedShape(natural, onScreen.crop), edl.output);
    const rect = stageRef.current!.getBoundingClientRect();
    const from = onScreen.anchor ?? CENTRE;
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    const move = (ev: PointerEvent) => {
      // A plain click only selects; a few pixels of travel starts the reframe.
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return;
      moved = true;
      const next = dragAnchor(from, (ev.clientX - startX) / rect.width, (ev.clientY - startY) / rect.height, overflow);
      update((d) => {
        const el = d.main.elements[i];
        if (el) el.anchor = next;
      }, true);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div
      ref={boxRef}
      className={`${pane === "canvas" ? "grid" : "hidden"} lg:grid flex-1 min-w-0 min-h-0 bg-surface-sunken place-items-center p-4 overflow-hidden`}
      // The grey around the frame is where a click lets go of the selection.
      onPointerDown={(e) => e.target === e.currentTarget && setSel(null)}
    >
      <div style={{ width: fit.w || undefined, height: fit.h || undefined }}>
        <div
          ref={stageRef}
          className={`relative w-full h-full overflow-hidden rounded-md shadow-edge ${reframable ? "cursor-grab active:cursor-grabbing" : onScreen ? "cursor-pointer" : ""}`}
          style={{ background: edl.output.background ?? "#000" }}
          onPointerDown={stagePointerDown}
        >
          {/* main track media: a full-frame layer per clip, the active one shown,
              and in a transition the clip coming in drawn over it */}
          {blend?.look.through && (
            <div className="absolute inset-0 pointer-events-none" style={{ background: blend.look.through }} />
          )}
          {blend && (blend.look.blurBox || blend.look.block) ? (
            <TransitionFilter id={filterId} blurBox={blend.look.blurBox} block={blend.look.block} scale={scale} />
          ) : null}
          {segments.map((seg) => {
            const a = resolveAsset(seg.el.src);
            if (!a) return null;
            if (!near(seg.start - seg.before, seg.start + seg.dur + 1)) return null;
            const visible = live(seg);
            const look = layerLook(seg);
            const effect = look && ((blend?.look.blurBox ?? 0) > 1 || (blend?.look.block ?? 0) * scale >= 1) ? `url(#${filterId})` : undefined;
            // The clip's own fade, as the export draws it before any transition
            // joins it to the next: the whole frame to black.
            const gain = visible ? fadeGain(seg.el, seg.dur, playhead - seg.start) : 1;
            const fit = seg.el.fit ?? "contain";
            const at = fit === "cover" ? (seg.el.anchor ?? CENTRE) : CENTRE;
            // A 360 clip not playing from a render yet is drawn flat, in the shape its render will have.
            const aim = aim360(seg.el);
            const shape = aim ? renderShape(edl.output) : shapeFor(a);
            const views = seg.el.type === "video" && seg.el.split ? [seg.el.split.top, seg.el.split.bottom] : [seg.el.crop];
            return (
              <div
                key={seg.el.id}
                className={`absolute inset-0 ${visible ? "" : "hidden"}`}
                // The background fills the bars, so a clip blends, wipes and
                // slides together with them, as each is one frame in the export.
                style={{
                  background: edl.output.background ?? "#000",
                  opacity: look?.opacity,
                  transform: look?.transform,
                  clipPath: look?.clipPath,
                  filter: effect,
                }}
              >
              {seg.el.adjust && <AdjustFilter id={adjustId(seg.el.id)} adjust={seg.el.adjust} />}
              {/* Its colour is adjusted, never the bars around it: both views of a stacked clip. */}
              {views.map((crop, view) => {
                const topHeight = 2 * Math.floor(edl.output.height / 4);
                const height = views.length === 2 ? (view ? edl.output.height-topHeight : topHeight) : edl.output.height;
                const localFit = views.length === 2 ? "cover" : fit;
                const place = shape ? placeClip(shape,crop,{width:edl.output.width,height},localFit,views.length===2?undefined:seg.el.anchor) : undefined;
                const key = view ? `${seg.el.id}:bottom` : seg.el.id;
                const common = {
                  className: place ? "absolute max-w-none" : "absolute inset-0 w-full h-full",
                  style: (place ? {...pct(place.source),objectFit:"fill"} : {objectFit:localFit,objectPosition:`${at.x*100}% ${at.y*100}%`}) as React.CSSProperties,
                  "data-clip":seg.el.id,onLoadedMetadata:noteSize(a.id),onLoad:noteSize(a.id),
                };
                return <div key={key} className="absolute w-full overflow-hidden" style={{top:view ? `${topHeight/edl.output.height*100}%` : 0,height:`${height/edl.output.height*100}%`}}>
                  <div className={`absolute ${place ? "overflow-hidden" : "inset-0"}`} style={{ ...(place ? pct(place.box) : {}), filter: adjustUrl(adjustId(seg.el.id), seg.el.adjust) }}>
                    {seg.el.type === "video" && aim ? (
                      <>
                        {/* the clip's video plays here unseen: the player's clock and its sound */}
                        {a.media_uid
                          ? <MediaVideo asset={a} drawable elementRef={keep(videoRefs.current,key)} startAt={Math.max(0,(seg.el.trimStart??0)-seg.before)} preload="auto" playsInline {...common} style={{...common.style,opacity:0}}/>
                          : <video ref={keep(videoRefs.current,key)} src={assetUrl(a)} crossOrigin="anonymous" preload="auto" playsInline {...common} style={{...common.style,opacity:0}}/>}
                        <FlatView360 media={() => videoRefs.current.get(key) as HTMLVideoElement | undefined} view={aim} still={stillUrl(a.id, seg.el.trimStart ?? 0)} stillAt={seg.el.trimStart ?? 0} shape={renderShape(edl.output)} className={common.className} style={common.style} data-clip={seg.el.id}/>
                      </>
                    ) : seg.el.type === "video" ? (a.media_uid ? <MediaVideo asset={a} elementRef={keep(videoRefs.current,key)} startAt={Math.max(0,(seg.el.trimStart??0)-seg.before)} poster={frameUrl(a,seg.el.trimStart??0)} preload="auto" playsInline {...common}/> : <video ref={keep(videoRefs.current,key)} src={assetUrl(a)} preload="auto" playsInline {...common}/>) : <img src={assetUrl(a)} {...common}/>}
                  </div>
                </div>;
              })}
              {/* its fade to black, over the clip and under everything laid on it */}
              {gain < 1 && (
                // The export's fade colour, whatever the project's background.
                <div className="absolute inset-0 pointer-events-none" style={{ background: "#000", opacity: 1 - gain }} />
              )}
              </div>
            );
          })}

          {/* project captions, under the overlays so a title placed by hand stays on top */}
          {captions &&
            captions.lines
              .filter((line) => playhead >= line.from && playhead < line.to)
              .map((line, n) => (
                <TextOnStage
                  key={`caption-${line.from}-${n}`}
                  t={captionText(line, captions.style, edl.output, `caption-${n}`)}
                  frame={edl.output}
                  scale={scale}
                />
              ))}

          {/* overlays */}
          {(edl.overlays ?? []).map((track, ti) =>
            track.hidden
              ? null
              : track.elements.map((el, i) => {
                  const show = playhead >= el.startTime && playhead < el.startTime + el.duration;
                  // A video is mounted a few seconds early, hidden, so it is
                  // loaded and waiting at its in-point when its moment comes.
                  if (!show && !(el.type === "video" && near(el.startTime, el.startTime + el.duration))) return null;
                  const selected = sel?.area === "ovl" && sel.ti === ti && sel.i === i;
                  if (el.type === "text") {
                    return (
                      <TextOnStage
                        key={el.id}
                        t={{ ...(el as OverlayText), opacity: overlayOpacity(el) }}
                        frame={edl.output}
                        scale={scale}
                        selected={selected}
                        onPointerDown={dragOverlay(ti, i)}
                      />
                    );
                  }
                  const m = el as OverlayMedia;
                  const a = resolveAsset(m.src);
                  if (!a) return null;
                  // Streamed when it lives on the media service, like a clip on the main track.
                  const overlayVideo = (props: React.VideoHTMLAttributes<HTMLVideoElement>) =>
                    a.media_uid ? (
                      <MediaVideo asset={a} elementRef={keep(overlayRefs.current, m.id)} startAt={m.trimStart ?? 0} preload="auto" playsInline muted {...props} />
                    ) : (
                      <video ref={keep(overlayRefs.current, m.id)} src={assetUrl(a)} preload="auto" playsInline muted {...props} />
                    );
                  const colour = adjustUrl(adjustId(m.id), m.adjust);
                  const adjustDefs = m.adjust && <AdjustFilter id={adjustId(m.id)} adjust={m.adjust} />;
                  const shape = m.crop ? shapeFor(a) : undefined;
                  if (shape && m.crop) {
                    const kept = croppedShape(shape, m.crop);
                    const { source } = placeClip(shape, m.crop, kept, "contain");
                    return (
                      <div
                        key={el.id}
                        onPointerDown={dragOverlay(ti, i)}
                        className={`absolute cursor-move overflow-hidden ${selected ? "outline outline-2 outline-ring" : ""}`}
                        style={{
                          left: `${m.x * 100}%`,
                          top: `${m.y * 100}%`,
                          width: `${m.width * 100}%`,
                          aspectRatio: `${kept.width} / ${kept.height}`,
                          opacity: overlayOpacity(m),
                          display: show ? undefined : "none",
                        }}
                      >
                        {adjustDefs}
                        {m.type === "image" ? (
                          <img src={assetUrl(a)} className="absolute max-w-none pointer-events-none" style={{ ...pct(source), filter: colour }} />
                        ) : (
                          overlayVideo({ className: "absolute max-w-none pointer-events-none", style: { ...pct(source), objectFit: "fill", filter: colour } })
                        )}
                      </div>
                    );
                  }
                  return (
                    <div
                      key={el.id}
                      onPointerDown={dragOverlay(ti, i)}
                      className={`absolute cursor-move ${selected ? "outline outline-2 outline-ring" : ""}`}
                      style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.width * 100}%`, opacity: overlayOpacity(m), display: show ? undefined : "none" }}
                    >
                      {adjustDefs}
                      {m.type === "image" ? (
                        <img src={assetUrl(a)} onLoad={noteSize(a.id)} className="w-full h-auto pointer-events-none" style={{ filter: colour }} />
                      ) : (
                        overlayVideo({ onLoadedMetadata: noteSize(a.id), className: "w-full h-auto pointer-events-none", style: { filter: colour } })
                      )}
                    </div>
                  );
                }),
          )}

          {/* audio elements live off-stage, mounted as they come near */}
          {(edl.audio ?? []).flatMap((track) =>
            track.elements.map((el) => {
              const a = resolveAsset(el.src);
              if (!a) return null;
              const dur = el.duration ?? Math.max(0, (durCache.get(el.src) ?? 0) - (el.trimStart ?? 0) - (el.trimEnd ?? 0));
              if (!near(el.startTime, el.startTime + (dur || 1))) return null;
              // Sound taken from footage on the media service: its stream, not
              // the camera file (a 45-minute interview is 20 GB).
              return a.media_uid ? (
                <MediaVideo key={el.id} as="audio" asset={a} elementRef={keep(audioRefs.current, el.id)} startAt={el.trimStart ?? 0} preload="auto" />
              ) : (
                <audio key={el.id} ref={keep(audioRefs.current, el.id)} src={assetUrl(a)} preload="auto" />
              );
            }),
          )}

          {total === 0 && (
            <div className="absolute inset-0 grid place-items-center px-6 text-center text-body-sm text-faint">
              Add clips from the Media panel to start the cut
            </div>
          )}
          {showWait && (
            <div
              role="status"
              className="absolute top-2 right-2 flex items-center gap-1.5 rounded-xs bg-foreground/70 px-2 py-1 text-fine text-on-primary pointer-events-none"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Buffering
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A blur or pixelate transition's effect, as an SVG filter both clips' layers
 * use. Sizes come in output pixels (shared/transition.ts) and are drawn at the
 * stage's scale. The blur is centred where xfade's box runs right of each
 * pixel, which does not read at half a frame's spread; the blocks sample each
 * square at its centre, as xfade does.
 */
function TransitionFilter({ id, blurBox, block, scale }: { id: string; blurBox?: number; block?: number; scale: number }) {
  const b = (block ?? 0) * scale;
  return (
    <svg className="absolute w-0 h-0" aria-hidden>
      <filter id={id} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        {blurBox && blurBox > 1 ? (
          // A box of width w spreads like a Gaussian of deviation w/√12.
          <feGaussianBlur stdDeviation={`${(blurBox / Math.sqrt(12)) * scale} 0`} edgeMode="duplicate" />
        ) : b >= 1 ? (
          <>
            <feFlood x={b / 2} y={b / 2} width={1} height={1} />
            <feComposite width={b} height={b} />
            <feTile result="grid" />
            <feComposite in="SourceGraphic" in2="grid" operator="in" />
            <feMorphology operator="dilate" radius={b / 2} />
          </>
        ) : null}
      </filter>
    </svg>
  );
}

/**
 * A clip's colour adjustment as an SVG filter: step 1 one colour matrix,
 * step 2 the red and blue gains, each clamped, in the encoded RGB the export
 * works in (sRGB interpolation, not SVG's default linear light).
 */
function AdjustFilter({ id, adjust }: { id: string; adjust: Adjust }) {
  const { matrix, offset, warmth } = adjustSteps(adjust);
  return (
    <svg className="absolute w-0 h-0" aria-hidden>
      <filter id={id} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        {matrix && (
          <feColorMatrix type="matrix" values={matrix.map((row) => `${row.join(" ")} 0 ${offset}`).join(" ") + " 0 0 0 1 0"} />
        )}
        {warmth && (
          <feComponentTransfer>
            <feFuncR type="linear" slope={warmth[0]} />
            <feFuncB type="linear" slope={warmth[1]} />
          </feComponentTransfer>
        )}
      </filter>
    </svg>
  );
}

/** The CSS `filter` that draws an element's adjustment, if it has one. */
const adjustUrl = (id: string, adjust: Adjust | undefined) => (cleanAdjust(adjust) ? `url(#${id})` : undefined);

/** A rectangle in shares of its container, as CSS. */
const pct = (r: { left: number; top: number; width: number; height: number }): React.CSSProperties => ({
  left: `${r.left * 100}%`,
  top: `${r.top * 100}%`,
  width: `${r.width * 100}%`,
  height: `${r.height * 100}%`,
});

// ── format ──────────────────────────────────────────────────────────────────

type Shape = { width: number; height: number };

/** Each asset's own frame size, looked up once per page load. */
const shapeCache = new Map<string, Promise<Shape | null>>();

function shapeOf(a: Asset): Promise<Shape | null> {
  let found = shapeCache.get(a.id);
  if (!found) {
    found = findShape(a).catch(() => null);
    // Footage still ingesting has no size yet: ask again next time.
    found.then((shape) => shape || shapeCache.delete(a.id));
    shapeCache.set(a.id, found);
  }
  return found;
}

async function findShape(a: Asset): Promise<Shape | null> {
  if (a.media_uid) {
    const r = await api.get<{ ready: boolean; width?: number | null; height?: number | null }>(`/api/assets/${a.id}/playback`);
    return r.ready && r.width && r.height ? { width: r.width, height: r.height } : null;
  }
  if (isImageAsset(a)) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve(null);
      img.src = assetUrl(a);
    });
  }
  if (!isVideoAsset(a)) return null;
  // Only the header is read; the element lets go of the file straight after.
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const done = (shape: Shape | null) => {
      v.removeAttribute("src");
      v.load();
      resolve(shape);
    };
    v.onloadedmetadata = () => done(v.videoWidth && v.videoHeight ? { width: v.videoWidth, height: v.videoHeight } : null);
    v.onerror = () => done(null);
    v.src = assetUrl(a);
  });
}

function useShapes(assets: Asset[]): Map<string, Shape> {
  const [shapes, setShapes] = useState(new Map<string, Shape>());
  const key = assets.map((a) => a.id).join(",");
  useEffect(() => {
    let dead = false;
    for (const a of assets) {
      shapeOf(a).then((shape) => {
        if (!dead && shape) setShapes((cur) => (cur.has(a.id) ? cur : new Map(cur).set(a.id, shape)));
      });
    }
    return () => {
      dead = true;
    };
    // The ids are the dependency: the array is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return shapes;
}

/**
 * The shapes this cut is delivered in, and the one on screen. Every control
 * edits the cut as that one sees it. An added format starts with every shot
 * whole; removing one drops what was framed for it (undo brings it back).
 */
function FormatBar({
  edl,
  active,
  onPick,
  onAdd,
  onRemove,
}: {
  edl: Edl;
  active: string | null;
  onPick: (id: string | null) => void;
  onAdd: (ratio: string) => void;
  onRemove: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const all: { id: string | null; width: number; height: number }[] = [
    { id: null, width: edl.output.width, height: edl.output.height },
    ...(edl.formats ?? []),
  ];
  const missing = FORMAT_PRESETS.filter((p) => {
    const r = parseRatio(p.ratio)!;
    return !all.some((f) => sameShape(f, { width: r.w, height: r.h }));
  });
  const whole = wholeShotClips(edl, active);
  return (
    <div className="flex items-center gap-2 px-3 h-10 shrink-0 border-b border-border bg-surface overflow-x-auto">
      <div role="tablist" aria-label="Formats" className="inline-flex items-center gap-0.5 rounded-full bg-surface-sunken p-0.5 shrink-0">
        {all.map((f) => {
          const on = f.id === active;
          const label = f.id ?? ratioLabel(f.width, f.height);
          const name = presetFor(f.width, f.height)?.name;
          return (
            <div key={label} className={`inline-flex items-center rounded-full ${on ? "bg-surface shadow-raised" : ""}`}>
              <button
                role="tab"
                aria-selected={on}
                onClick={() => onPick(f.id)}
                className={`h-7 pl-2.5 ${f.id ? "pr-1" : "pr-3"} inline-flex items-center gap-1.5 text-button ${on ? "text-foreground" : "text-muted hover:text-foreground"}`}
              >
                <ShapeGlyph width={f.width} height={f.height} />
                <span className="tabular-nums">{label}</span>
                {name && <span className="max-sm:hidden text-faint">{name}</span>}
              </button>
              {f.id && (
                <button
                  aria-label={`Remove the ${label} version`}
                  title={`Remove the ${label} version`}
                  onClick={() => onRemove(f.id!)}
                  className="grid place-items-center w-6 h-6 mr-0.5 rounded-full text-faint hover:text-foreground hover:bg-surface-sunken"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {missing.length > 0 && (edl.formats?.length ?? 0) < MAX_FORMATS && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button className={`${btnGhost} shrink-0`} title="Deliver the same cut in another shape too">
              <Plus className="w-4 h-4" /> Format
            </button>
          </PopoverTrigger>
          <PopoverContent>
            <Command label="Add a format">
              {missing.map((p) => {
                const r = parseRatio(p.ratio)!;
                return (
                  <CommandItem
                    key={p.ratio}
                    value={p.ratio}
                    onSelect={() => {
                      setOpen(false);
                      onAdd(p.ratio);
                    }}
                  >
                    <ShapeGlyph width={r.w} height={r.h} />
                    <span className="flex-1 min-w-0">
                      <span className="block truncate">{p.name}</span>
                      <span className="block truncate text-fine text-faint">{p.hint}</span>
                    </span>
                    <span className="text-fine text-muted tabular-nums">{p.ratio}</span>
                  </CommandItem>
                );
              })}
            </Command>
          </PopoverContent>
        </Popover>
      )}
      {whole > 0 && (
        // Gives way to the tabs: it shortens rather than making the bar scroll.
        <span
          className="ml-auto pl-2 min-w-0 truncate text-fine text-muted max-md:hidden"
          title={`${whole === 1 ? "1 shot shows" : `${whole} shots show`} the whole picture in ${active}. Select one to frame it.`}
        >
          {whole === 1 ? "1 shot shows" : `${whole} shots show`} the whole picture. Select one to frame it.
        </span>
      )}
    </div>
  );
}

/** A shape drawn to scale in a fixed square, so shapes compare at a glance. */
function ShapeGlyph({ width, height }: Shape) {
  return (
    <span className="grid place-items-center w-4 h-4 shrink-0" aria-hidden>
      <span
        className="rounded-[2px] border-[1.5px] border-current"
        style={{ aspectRatio: `${width} / ${height}`, [width >= height ? "width" : "height"]: "100%" }}
      />
    </span>
  );
}

/**
 * The video's shape. The presets cover where videos are posted; "Original"
 * offers the shapes of the footage on the timeline, so a project can match
 * its clips. Changing it keeps the resolution and rescales titles and logos
 * (shared/format.ts, which Ask uses too), as one undo step.
 */
function FormatPicker({
  edl,
  update,
  resolveAsset,
}: {
  edl: Edl;
  update: (fn: (d: Edl) => void) => void;
  resolveAsset: (src: string) => Asset | undefined;
}) {
  const [open, setOpen] = useState(false);
  const frame = edl.output;
  const clips = useMemo(() => {
    const seen = new Map<string, Asset>();
    for (const el of edl.main.elements) {
      const a = resolveAsset(el.src);
      if (a && !seen.has(a.id)) seen.set(a.id, a);
    }
    return [...seen.values()];
  }, [edl.main.elements, resolveAsset]);
  const shapes = useShapes(clips);

  // One choice per distinct shape, named after the first clip that has it.
  const originals: { shape: Shape; clip: Asset }[] = [];
  for (const clip of clips) {
    const shape = shapes.get(clip.id);
    if (shape && !originals.some((o) => sameShape(o.shape, shape))) originals.push({ shape, clip });
  }

  const preset = presetFor(frame.width, frame.height);
  const choose = (shape: Shape) => {
    setOpen(false);
    const size = sizeFor(`${shape.width}:${shape.height}`, Math.max(frame.width, frame.height));
    if (!size || (size.width === frame.width && size.height === frame.height)) return;
    update((d) => Object.assign(d, reshape(d, size.width, size.height)));
  };

  // The current shape, as the one entry it matches: a preset first, then a clip's own shape.
  const chosenPreset = FORMAT_PRESETS.find((p) => {
    const r = parseRatio(p.ratio)!;
    return sameShape({ width: r.w, height: r.h }, frame);
  });
  const chosenOriginal = originals.find((o) => sameShape(o.shape, frame));
  const chosenKey = chosenPreset
    ? `preset ${chosenPreset.ratio}`
    : chosenOriginal
      ? `original ${chosenOriginal.clip.id}`
      : undefined;

  // A shape the project already delivers as another format is chosen there, not here.
  const taken = (shape: Shape) => (edl.formats ?? []).some((f) => sameShape(f, shape));
  const item = (value: string, shape: Shape, name: string, detail: string) => taken(shape) ? null : (
    <CommandItem key={value} value={value} chosen={value === chosenKey} onSelect={() => choose(shape)}>
      <ShapeGlyph {...shape} />
      <span className="flex-1 min-w-0">
        <span className="block truncate">{name}</span>
        <span className="block truncate text-fine text-faint">{detail}</span>
      </span>
      <span className="text-fine text-muted tabular-nums">{ratioLabel(shape.width, shape.height)}</span>
    </CommandItem>
  );

  return (
    <Row label={edl.formats?.length ? "Main format" : "Format"}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <SelectTrigger kind="field">
            <ShapeGlyph {...frame} />
            <span className="flex-1 truncate">{preset ? preset.name : "Custom"}</span>
            <span className="text-fine text-muted tabular-nums">{ratioLabel(frame.width, frame.height)}</span>
          </SelectTrigger>
        </PopoverTrigger>
        <PopoverContent>
          <Command label="Format" chosen={chosenKey}>
            <CommandGroup heading="Presets">
              {FORMAT_PRESETS.map((p) => {
                const r = parseRatio(p.ratio)!;
                return item(`preset ${p.ratio}`, { width: r.w, height: r.h }, p.name, p.hint);
              })}
            </CommandGroup>
            {originals.length > 0 && (
              <CommandGroup heading="Original">
                {originals.map(({ shape, clip }) =>
                  item(`original ${clip.id}`, shape, clip.name, `${shape.width}×${shape.height}`),
                )}
              </CommandGroup>
            )}
          </Command>
        </PopoverContent>
      </Popover>
    </Row>
  );
}

const FONTS: { value: NonNullable<OverlayText["fontFamily"]>; name: string; css: string }[] = [
  { value: "sans", name: "Sans", css: "Inter, sans-serif" },
  { value: "serif", name: "Serif", css: "serif" },
  { value: "mono", name: "Mono", css: "monospace" },
];

/** A title's typeface, each choice written in its own face. */
function FontPicker({
  value,
  onChange,
}: {
  value: NonNullable<OverlayText["fontFamily"]>;
  onChange: (f: NonNullable<OverlayText["fontFamily"]>) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = FONTS.find((f) => f.value === value) ?? FONTS[0];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <SelectTrigger kind="field">
          <span className="flex-1 truncate" style={{ fontFamily: current.css }}>
            {current.name}
          </span>
        </SelectTrigger>
      </PopoverTrigger>
      <PopoverContent>
        <Command label="Font" chosen={current.value}>
          {FONTS.map((f) => (
            <CommandItem
              key={f.value}
              value={f.value}
              chosen={f.value === value}
              onSelect={() => {
                onChange(f.value);
                setOpen(false);
              }}
            >
              <span className="flex-1" style={{ fontFamily: f.css }}>
                {f.name}
              </span>
            </CommandItem>
          ))}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** A labelled group of buttons. A <label> would pass a click on its text to the first button. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <span className="block text-label text-muted mb-1">{label}</span>
      {children}
    </div>
  );
}

type Fit = "contain" | "cover";
const FIT_CHOICES: [Fit, string][] = [
  ["contain", "Fit with bars"],
  ["cover", "Fill and crop"],
];

/** Letterbox or fill, for every clip at once: what a change of format usually needs next. */
function ClipsFit({ edl, update }: { edl: Edl; update: (fn: (d: Edl) => void) => void }) {
  if (edl.main.elements.length === 0) return null;
  const fits = new Set(edl.main.elements.map((e) => e.fit ?? "contain"));
  return (
    <Field label="How clips fill the frame">
      <Choice<Fit | "mixed">
        label="How clips fill the frame"
        value={fits.size === 1 ? [...fits][0] : "mixed"}
        options={FIT_CHOICES}
        onChange={(fit) =>
          update((d) => {
            for (const el of d.main.elements) el.fit = fit as Fit;
          })
        }
      />
    </Field>
  );
}

/**
 * Which part of a filled clip stays in frame. Only the side that spills over
 * the frame can move, so only its three choices are offered; dragging the
 * clip in the preview is the fine control.
 */
function ClipFraming({
  asset,
  crop,
  frame,
  aim,
  onChange,
}: {
  asset: Asset | undefined;
  crop: Crop | undefined;
  frame: Edl["output"];
  /** Set for a 360 clip: its picture is the flat view, in its render's shape. */
  aim?: Aim | null;
  onChange: (anchor: Anchor) => void;
}) {
  const shapes = useShapes(asset ? [asset] : []);
  const shape = aim ? renderShape(frame) : asset && shapes.get(asset.id);
  if (!shape) return null;
  const overflow = coverOverflow(croppedShape(shape, crop), frame);
  const sideways = overflow.x > 0.005;
  if (!sideways && overflow.y <= 0.005) return null;

  const group = "inline-flex items-center gap-0.5 rounded-sm bg-surface-sunken p-0.5";
  const cell = "grid place-items-center w-7 h-6 rounded-xs text-muted hover:text-foreground hover:bg-surface";
  const choices: [number, string, React.ReactNode][] = sideways
    ? [
        [0, "Keep the left side", <AlignStartVertical key="l" className="w-4 h-4" />],
        [0.5, "Keep the middle", <AlignCenterVertical key="c" className="w-4 h-4" />],
        [1, "Keep the right side", <AlignEndVertical key="r" className="w-4 h-4" />],
      ]
    : [
        [0, "Keep the top", <AlignStartHorizontal key="t" className="w-4 h-4" />],
        [0.5, "Keep the middle", <AlignCenterHorizontal key="m" className="w-4 h-4" />],
        [1, "Keep the bottom", <AlignEndHorizontal key="b" className="w-4 h-4" />],
      ];

  return (
    <Field label="Framing">
      <div className="flex items-center gap-2">
        <div className={group} role="group" aria-label="Framing">
          {choices.map(([v, label, icon]) => (
            <button
              key={label}
              className={cell}
              aria-label={label}
              title={label}
              onClick={() => onChange(sideways ? { x: v, y: 0.5 } : { x: 0.5, y: v })}
            >
              {icon}
            </button>
          ))}
        </div>
        <span className="text-fine text-faint">or drag it in the preview</span>
      </div>
    </Field>
  );
}

/** Letterbox or fill, for one clip. */
function ClipFit({ value, onChange }: { value?: Fit; onChange: (fit: Fit) => void }) {
  return (
    <Field label="How it fills the frame">
      <Choice<Fit> label="How it fills the frame" value={value ?? "contain"} options={FIT_CHOICES} onChange={onChange} />
    </Field>
  );
}

// ── crop ────────────────────────────────────────────────────────────────────

/** The shapes a crop can be held to. "frame" is the video's own shape. */
const CROP_RATIOS = ["free", "frame", "16:9", "9:16", "1:1", "4:5"] as const;
type CropRatio = (typeof CROP_RATIOS)[number];

const HANDLES: { h: Handle; at: string; cursor: string }[] = [
  { h: "nw", at: "left-0 top-0", cursor: "nwse-resize" },
  { h: "n", at: "left-1/2 top-0", cursor: "ns-resize" },
  { h: "ne", at: "left-full top-0", cursor: "nesw-resize" },
  { h: "e", at: "left-full top-1/2", cursor: "ew-resize" },
  { h: "se", at: "left-full top-full", cursor: "nwse-resize" },
  { h: "s", at: "left-1/2 top-full", cursor: "ns-resize" },
  { h: "sw", at: "left-0 top-full", cursor: "nesw-resize" },
  { h: "w", at: "left-0 top-1/2", cursor: "ew-resize" },
];

/**
 * The part of the picture a clip keeps. Opens the crop dialog; the crop is
 * applied before the clip fits or fills the frame, so what is kept is scaled
 * up the way footage shot at that size would be.
 */
function CropField({
  asset,
  crop,
  frame,
  aim,
  window,
  startAt,
  hint,
  onChange,
}: {
  asset: Asset | undefined;
  crop: Crop | undefined;
  frame: Edl["output"];
  /** Set for a 360 clip: it is cropped in its flat view, as its render will be. */
  aim?: Aim | null;
  /** The part of a video the clip plays, in source seconds, for the scrubber. */
  window?: { from: number; to: number };
  /** Where the scrubber starts: the source second under the playhead. */
  startAt: () => number;
  hint: string;
  onChange: (crop: Crop | undefined) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  if (!asset) return null;
  return (
    <Field label="Crop">
      <div className="flex items-center gap-2">
        <button className={btnSecondary} onClick={() => setOpen(startAt())}>
          <CropIcon className="w-4 h-4" /> {crop ? "Change crop" : "Crop"}
        </button>
        {crop && (
          <button className={btnGhost} onClick={() => onChange(undefined)}>
            Remove
          </button>
        )}
      </div>
      {open !== null && (
        <CropDialog
          asset={asset}
          initial={crop}
          frame={frame}
          aim={aim}
          window={window}
          startAt={open}
          hint={hint}
          onClose={() => setOpen(null)}
          onApply={(next) => {
            onChange(next);
            setOpen(null);
          }}
        />
      )}
    </Field>
  );
}

function CropDialog({
  asset,
  initial,
  frame,
  aim,
  window: span,
  startAt,
  hint,
  onClose,
  onApply,
}: {
  asset: Asset;
  initial: Crop | undefined;
  frame: Edl["output"];
  aim?: Aim | null;
  window?: { from: number; to: number };
  startAt: number;
  hint: string;
  onClose: () => void;
  onApply: (crop: Crop | undefined) => void;
}) {
  // As in the preview: the decoded frame's size, once the element has it.
  const [decoded, setDecoded] = useState<Shape | null>(null);
  const reported = useShapes([asset]).get(asset.id);
  const shape = aim ? renderShape(frame) : (decoded ?? reported);
  const noteSize = (e: React.SyntheticEvent<HTMLVideoElement | HTMLImageElement>) => {
    const m = e.currentTarget;
    const width = m instanceof HTMLVideoElement ? m.videoWidth : m.naturalWidth;
    const height = m instanceof HTMLVideoElement ? m.videoHeight : m.naturalHeight;
    if (width && height && (decoded?.width !== width || decoded?.height !== height)) setDecoded({ width, height });
  };
  const [crop, setCrop] = useState<Crop>(initial ?? FULL);
  const [ratioKey, setRatioKey] = useState<CropRatio>("free");
  const [t, setT] = useState(span ? Math.min(span.to, Math.max(span.from, startAt)) : 0);
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const ratioOfKey = (key: CropRatio): number | undefined => {
    if (key === "free") return undefined;
    if (key === "frame") return frame.width / frame.height;
    const r = parseRatio(key)!;
    return r.w / r.h;
  };
  const ratio = ratioOfKey(ratioKey);

  useEffect(() => {
    const v = videoRef.current;
    if (v && v.readyState > 0 && Math.abs(v.currentTime - t) > 0.01) v.currentTime = t;
  }, [t]);

  const pickRatio = (key: CropRatio) => {
    setRatioKey(key);
    const r = ratioOfKey(key);
    if (r && shape) setCrop(cropToRatio(shape, r, { x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 }));
  };

  const drag = (handle: Handle | "move") => (e: React.PointerEvent) => {
    if (!shape) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = boxRef.current!.getBoundingClientRect();
    const from = crop;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / rect.width;
      const dy = (ev.clientY - sy) / rect.height;
      setCrop(handle === "move" ? moveCrop(from, dx, dy) : resizeCrop(from, handle, dx, dy, shape, ratio));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Arrow keys move the kept area; Shift moves it further.
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    setCrop((c) => moveCrop(c, d[0], d[1]));
  };

  const video = isVideoAsset(asset);
  const kept = shape && croppedShape(shape, crop);
  // "Video 9:16" already says 9:16: don't offer it twice.
  const isFrameShape = (key: CropRatio) => {
    const r = key !== "free" && key !== "frame" ? parseRatio(key) : null;
    return !!r && sameShape({ width: r.w, height: r.h }, frame);
  };
  const ratioLabelFor = (key: CropRatio) =>
    key === "free" ? "Free" : key === "frame" ? `Video ${ratioLabel(frame.width, frame.height)}` : key;

  return (
    <Dialog
      title="Crop"
      icon={<CropIcon className="w-4 h-4 text-muted" />}
      description={hint}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button
            className={`${btnGhost} mr-auto`}
            disabled={isFull(crop)}
            onClick={() => {
              setCrop(FULL);
              setRatioKey("free");
            }}
          >
            Reset
          </button>
          <button onClick={onClose} className={btnGhost}>
            Cancel <Kbd>esc</Kbd>
          </button>
          <button onClick={() => onApply(tidyCrop(crop))} className={btnPrimary} disabled={!shape} data-autofocus>
            <Check className="w-4 h-4" /> Done
          </button>
        </>
      }
    >
      <div className="mt-4">
        <Choice<CropRatio>
          label="Shape"
          value={ratioKey}
          options={CROP_RATIOS.filter((k) => !isFrameShape(k)).map((k) => [k, ratioLabelFor(k)])}
          onChange={pickRatio}
        />
      </div>
      <div className="mt-3 grid place-items-center rounded-md bg-surface-sunken p-3">
        {shape ? (
          <div
            ref={boxRef}
            className="relative select-none touch-none"
            style={{
              aspectRatio: `${shape.width} / ${shape.height}`,
              width: `min(100%, calc(50vh * ${shape.width / shape.height}))`,
            }}
          >
            {/* The picture and its dimming are clipped; the handles are not, so a corner on the edge stays whole. */}
            <div className="absolute inset-0 overflow-hidden">
              <FrameMedia asset={asset} t={t} videoRef={videoRef} onSize={noteSize} aim={aim} shape={shape} />
              <div
                className="absolute pointer-events-none"
                style={{ ...pct({ left: crop.x, top: crop.y, width: crop.width, height: crop.height }), boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.55)" }}
              />
            </div>
            {/* The kept area. */}
            <div
              role="group"
              aria-label="Kept area. Arrow keys move it."
              tabIndex={0}
              onKeyDown={onKey}
              onPointerDown={drag("move")}
              className="absolute cursor-move outline outline-2 outline-white focus-visible:outline-ring"
              style={pct({ left: crop.x, top: crop.y, width: crop.width, height: crop.height })}
            >
              {HANDLES.map(({ h, at, cursor }) => (
                <span
                  key={h}
                  onPointerDown={drag(h)}
                  className={`absolute ${at} -translate-x-1/2 -translate-y-1/2 grid place-items-center w-6 h-6`}
                  style={{ cursor }}
                  aria-hidden
                >
                  <span className="block w-2.5 h-2.5 rounded-xs bg-white shadow-raised" />
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 py-16 text-body-sm text-muted">
            <Loader2 className="w-4 h-4 animate-spin" /> Loading the picture…
          </div>
        )}
      </div>
      <div className="mt-2 flex items-center gap-3">
        {video && span && span.to - span.from > 0.05 && (
          <input
            type="range"
            className="flex-1"
            aria-label="Frame to look at"
            min={span.from}
            max={span.to}
            step={0.01}
            value={t}
            onChange={(e) => setT(Number(e.target.value))}
          />
        )}
        {kept && shape && (
          <span className="ml-auto text-fine text-faint tabular-nums">
            Keeps {Math.round(kept.width)}×{Math.round(kept.height)} of {shape.width}×{shape.height}
            {ratio === undefined && !isFull(crop) ? ` (${ratioLabel(Math.round(kept.width), Math.round(kept.height))})` : ""}
          </span>
        )}
      </div>
    </Dialog>
  );
}

/** The source picture a framing dialog draws on: the video, seeked to `t` once it loads, or the still. */
function FrameMedia({
  asset,
  t,
  videoRef,
  onSize,
  aim,
  shape,
}: {
  asset: Asset;
  t: number;
  videoRef: React.MutableRefObject<HTMLVideoElement | null>;
  onSize: (e: React.SyntheticEvent<HTMLVideoElement | HTMLImageElement>) => void;
  /** Set for a 360 clip: the frame is drawn flat through it, the video under it unseen. */
  aim?: Aim | null;
  /** The render's shape, with aim. */
  shape?: Shape | null;
}) {
  const media = {
    className: "absolute inset-0 w-full h-full pointer-events-none",
    style: { objectFit: "fill" } as React.CSSProperties,
  };
  if (!isVideoAsset(asset)) return <img src={assetUrl(asset)} alt="" onLoad={onSize} {...media} />;
  const loaded = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    e.currentTarget.currentTime = t;
    onSize(e);
  };
  if (aim && shape) {
    const hidden = { ...media, style: { ...media.style, opacity: 0 } };
    return (
      <>
        {asset.media_uid ? (
          <MediaVideo asset={asset} drawable elementRef={(v) => (videoRef.current = v as HTMLVideoElement | null)} onLoadedMetadata={loaded} muted playsInline preload="auto" {...hidden} />
        ) : (
          <video ref={videoRef} src={assetUrl(asset)} crossOrigin="anonymous" onLoadedMetadata={loaded} muted playsInline preload="auto" {...hidden} />
        )}
        <FlatView360 media={() => videoRef.current} view={aim} still={stillUrl(asset.id, t)} stillAt={t} shape={shape} className={media.className} />
      </>
    );
  }
  return asset.media_uid ? (
    <MediaVideo
      asset={asset}
      elementRef={(v) => (videoRef.current = v as HTMLVideoElement | null)}
      onLoadedMetadata={loaded}
      muted
      playsInline
      preload="auto"
      {...media}
    />
  ) : (
    <video ref={videoRef} src={assetUrl(asset)} onLoadedMetadata={loaded} muted playsInline preload="auto" {...media} />
  );
}

type Stack = { top: Crop; bottom: Crop };

/** How each stacked view is told apart on the source frame and in the result. */
const VIEW_TONES = [
  { name: "Top", box: "outline-accent bg-accent/15", tag: "bg-accent" },
  { name: "Bottom", box: "outline-info-solid bg-info-solid/15", tag: "bg-info-solid" },
] as const;

/**
 * Two views of one shot stacked top and bottom: two people seated side by
 * side or facing each other, one above the other in a tall frame. Off: a
 * button that starts from the shot's left and right halves.
 */
function StackField({
  asset,
  split,
  frame,
  aim,
  window,
  startAt,
  onChange,
}: {
  asset: Asset | undefined;
  split: Stack | undefined;
  frame: Edl["output"];
  /** Set for a 360 clip: both views are parts of its flat view, as its render will be. */
  aim?: Aim | null;
  window?: { from: number; to: number };
  startAt: () => number;
  onChange: (split: Stack | undefined) => void;
}) {
  const reported = useShapes(asset ? [asset] : []).get(asset?.id ?? "");
  const shape = aim ? renderShape(frame) : reported;
  const [open, setOpen] = useState<number | null>(null);
  if (!asset || !isVideoAsset(asset)) return null;
  if (!split) {
    return (
      <Field label="Two people in the shot">
        <button className={btnSecondary} disabled={!shape} onClick={() => shape && onChange(sideBySide(shape, frame))}>
          <Rows2 className="w-4 h-4" /> Stack two views
        </button>
        <p className="text-fine text-muted mt-1.5">Shows two parts of the shot one above the other, both at the same moment.</p>
      </Field>
    );
  }
  return (
    <Field label="Two stacked views">
      <div className="flex flex-wrap items-center gap-2">
        <button className={btnSecondary} onClick={() => setOpen(startAt())}>
          <CropIcon className="w-4 h-4" /> Adjust views
        </button>
        <button className={btnGhost} onClick={() => onChange({ top: split.bottom, bottom: split.top })} title="Swap top and bottom">
          <ArrowUpDown className="w-4 h-4" /> Swap
        </button>
        <button className={btnGhost} onClick={() => onChange(undefined)}>
          One view
        </button>
      </div>
      {open !== null && (
        <StackDialog
          asset={asset}
          initial={split}
          frame={frame}
          aim={aim}
          window={window}
          startAt={open}
          onClose={() => setOpen(null)}
          onApply={(next) => {
            onChange(next);
            setOpen(null);
          }}
        />
      )}
    </Field>
  );
}

/**
 * Both stacked views drawn on the source frame at once, each in its own
 * colour, so it is clear where the top and the bottom come from. Each box
 * keeps the shape of its half of the frame: what it holds is exactly what
 * that half shows.
 */
function StackDialog({
  asset,
  initial,
  frame,
  aim,
  window: span,
  startAt,
  onClose,
  onApply,
}: {
  asset: Asset;
  initial: Stack;
  frame: Edl["output"];
  aim?: Aim | null;
  window?: { from: number; to: number };
  startAt: number;
  onClose: () => void;
  onApply: (split: Stack) => void;
}) {
  const [decoded, setDecoded] = useState<Shape | null>(null);
  const reported = useShapes([asset]).get(asset.id);
  const shape = aim ? renderShape(frame) : (decoded ?? reported);
  const noteSize = (e: React.SyntheticEvent<HTMLVideoElement | HTMLImageElement>) => {
    const m = e.currentTarget;
    const width = m instanceof HTMLVideoElement ? m.videoWidth : m.naturalWidth;
    const height = m instanceof HTMLVideoElement ? m.videoHeight : m.naturalHeight;
    if (width && height && (decoded?.width !== width || decoded?.height !== height)) setDecoded({ width, height });
  };
  const [views, setViews] = useState<[Crop, Crop]>([initial.top, initial.bottom]);
  const [t, setT] = useState(span ? Math.min(span.to, Math.max(span.from, startAt)) : 0);
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const halves = stackHalves(frame);

  useEffect(() => {
    const v = videoRef.current;
    if (v && v.readyState > 0 && Math.abs(v.currentTime - t) > 0.01) v.currentTime = t;
  }, [t]);

  const set = (k: number, crop: Crop) => setViews((v) => (k ? [v[0], crop] : [crop, v[1]]));

  const drag = (k: number, handle: Handle | "move") => (e: React.PointerEvent) => {
    if (!shape) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = boxRef.current!.getBoundingClientRect();
    const from = views[k];
    const ratio = halves[k].width / halves[k].height;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / rect.width;
      const dy = (ev.clientY - sy) / rect.height;
      set(k, handle === "move" ? moveCrop(from, dx, dy) : resizeCrop(from, handle, dx, dy, shape, ratio));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Arrow keys move the focused view; Shift moves it further.
  const onKey = (k: number) => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.01;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    set(k, moveCrop(views[k], d[0], d[1]));
  };

  return (
    <Dialog
      title="Two stacked views"
      icon={<Rows2 className="w-4 h-4 text-muted" />}
      description="Drag each box over what that half of the frame should show. Both play the same moment, with one sound."
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button className={`${btnGhost} mr-auto`} disabled={!shape} onClick={() => shape && setViews(Object.values(sideBySide(shape, frame)) as [Crop, Crop])}>
            Reset
          </button>
          <button className={btnGhost} onClick={() => setViews(([a, b]) => [b, a])}>
            <ArrowUpDown className="w-4 h-4" /> Swap
          </button>
          <button onClick={onClose} className={btnGhost}>
            Cancel <Kbd>esc</Kbd>
          </button>
          <button onClick={() => onApply({ top: views[0], bottom: views[1] })} className={btnPrimary} disabled={!shape} data-autofocus>
            <Check className="w-4 h-4" /> Done
          </button>
        </>
      }
    >
      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] items-start">
        <div className="grid place-items-center rounded-md bg-surface-sunken p-3 min-w-0">
          {shape ? (
            <div
              ref={boxRef}
              className="relative select-none touch-none"
              style={{ aspectRatio: `${shape.width} / ${shape.height}`, width: `min(100%, calc(50vh * ${shape.width / shape.height}))` }}
            >
              <div className="absolute inset-0 overflow-hidden">
                <FrameMedia asset={asset} t={t} videoRef={videoRef} onSize={noteSize} aim={aim} shape={shape} />
              </div>
              {views.map((c, k) => (
                <div
                  key={k}
                  role="group"
                  aria-label={`${VIEW_TONES[k].name} view. Arrow keys move it.`}
                  tabIndex={0}
                  onKeyDown={onKey(k)}
                  onPointerDown={drag(k, "move")}
                  className={`absolute cursor-move outline outline-2 focus-visible:outline-ring ${VIEW_TONES[k].box}`}
                  style={pct({ left: c.x, top: c.y, width: c.width, height: c.height })}
                >
                  <span className={`absolute left-1 top-1 rounded-xs px-1.5 text-fine text-white ${VIEW_TONES[k].tag}`}>{VIEW_TONES[k].name}</span>
                  {HANDLES.filter(({ h }) => h.length === 2).map(({ h, at, cursor }) => (
                    <span
                      key={h}
                      onPointerDown={drag(k, h)}
                      className={`absolute ${at} -translate-x-1/2 -translate-y-1/2 grid place-items-center w-6 h-6`}
                      style={{ cursor }}
                      aria-hidden
                    >
                      <span className="block w-2.5 h-2.5 rounded-xs bg-white shadow-raised" />
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-2 py-16 text-body-sm text-muted">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading the picture…
            </div>
          )}
        </div>
        {shape && (
          // The result, small: the two views as the frame stacks them.
          <div
            className="relative mx-auto overflow-hidden rounded-md shadow-edge bg-black"
            style={{ aspectRatio: `${frame.width} / ${frame.height}`, width: `min(9rem, calc(50vh * ${frame.width / frame.height}))` }}
            aria-label="How the frame will look"
            role="img"
          >
            {views.map((c, k) => {
              const place = placeClip(shape, c, halves[k], "cover");
              return (
                <div
                  key={k}
                  className="absolute inset-x-0 overflow-hidden"
                  style={{ top: k ? `${(halves[0].height / frame.height) * 100}%` : 0, height: `${(halves[k].height / frame.height) * 100}%` }}
                >
                  <div className="absolute overflow-hidden" style={pct(place.box)}>
                    {aim ? (
                      <Still360 assetId={asset.id} t={t} view={aim} portrait={frame.height > frame.width} className="absolute max-w-none" style={pct(place.source)} />
                    ) : (
                      <img alt="" src={frameUrl(asset, t)} className="absolute max-w-none" style={pct(place.source)} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {span && span.to - span.from > 0.05 && (
        <input
          type="range"
          className="mt-2 w-full"
          aria-label="Frame to look at"
          min={span.from}
          max={span.to}
          step={0.01}
          value={t}
          onChange={(e) => setT(Number(e.target.value))}
        />
      )}
    </Dialog>
  );
}

// ── inspector ───────────────────────────────────────────────────────────────

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block mb-3">
      <span className="block text-label text-muted mb-1">{label}</span>
      {children}
    </label>
  );
}

/** Section title inside the inspector rail — sentence case in `label`, never
 *  the 11px tracked style (that one belongs above a KPI number). */
function Zone({ children }: { children: React.ReactNode }) {
  return <div className="text-label text-muted mb-3">{children}</div>;
}

const inputCls = "field";

function NumberRow({ label, value, onChange, step = 0.1, min, max }: { label: string; value: number; onChange: (n: number) => void; step?: number; min?: number; max?: number }) {
  return (
    <Row label={label}>
      <input type="number" className={inputCls} value={Number(value.toFixed(3))} step={step} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} />
    </Row>
  );
}

function SliderRow({ label, value, onChange, min = 0, max = 1, step = 0.01 }: { label: string; value: number; onChange: (n: number) => void; min?: number; max?: number; step?: number }) {
  return (
    <Row label={`${label} — ${value.toFixed(2)}`}>
      <input type="range" className="w-full" value={value} min={min} max={max} step={step} onChange={(e) => onChange(Number(e.target.value))} />
    </Row>
  );
}

/**
 * Fade in and out for any clip. `heard` is how long it is seen or heard: the
 * fade-out ends there, so music or a logo running past the cut fades out with
 * the video.
 */
function Fades({
  el,
  heard,
  onChange,
}: {
  el: { fadeIn?: number; fadeOut?: number };
  heard: number;
  onChange: (key: "fadeIn" | "fadeOut", seconds: number) => void;
}) {
  const row = (key: "fadeIn" | "fadeOut", label: string) => {
    // Ten seconds covers fades set by hand; a longer one set by an agent widens
    // the slider rather than being misreported. Past what is heard a fade does
    // nothing more, so the slider stops there.
    const set = el[key] ?? 0;
    const max = Math.max(0.1, Math.floor(Math.min(heard, Math.max(10, set)) * 10) / 10);
    const v = Math.min(set, max);
    return (
      <Row label={`${label} — ${v > 0 ? `${v.toFixed(1)}s` : "off"}`}>
        <input
          type="range"
          className="w-full"
          aria-label={label}
          value={v}
          min={0}
          max={max}
          step={0.1}
          onChange={(e) => onChange(key, Number(e.target.value))}
        />
      </Row>
    );
  };
  return (
    <>
      {row("fadeIn", "Fade in")}
      {row("fadeOut", "Fade out")}
    </>
  );
}

const ADJUST_LABELS: Record<AdjustKey, string> = {
  brightness: "Brightness",
  contrast: "Contrast",
  saturation: "Saturation",
  temperature: "Temperature",
};

/**
 * A clip's colour: -100..100 here, -1..1 in the EDL, drawn in the preview as
 * the export renders it (shared/adjust.ts). Double-click a slider to zero it.
 * `onApplyAll` gives every clip on the main track the same look: footage from
 * one camera usually needs one fix throughout.
 */
function ColourAdjust({
  adjust,
  onChange,
  onApplyAll,
}: {
  adjust?: Adjust;
  onChange: (a: Adjust | undefined) => void;
  onApplyAll?: () => void;
}) {
  const a = cleanAdjust(adjust);
  const set = (k: AdjustKey, v: number) => onChange(cleanAdjust({ ...a, [k]: v / 100 }));
  return (
    <Field label="Colour">
      {ADJUST_KEYS.map((k) => {
        const v = Math.round((a?.[k] ?? 0) * 100);
        return (
          <label key={k} className="block mb-1.5">
            <span className="flex justify-between text-fine text-muted">
              <span>{ADJUST_LABELS[k]}</span>
              <span className="tabular-nums">{v > 0 ? `+${v}` : v}</span>
            </span>
            <input
              type="range"
              className="w-full"
              min={-100}
              max={100}
              step={1}
              value={v}
              onChange={(e) => set(k, Number(e.target.value))}
              onDoubleClick={() => set(k, 0)}
            />
          </label>
        );
      })}
      {(a || onApplyAll) && (
        <div className="flex gap-1 -ml-2">
          {a && (
            <button className={btnGhost} onClick={() => onChange(undefined)}>
              Reset
            </button>
          )}
          {onApplyAll && (
            <button className={btnGhost} onClick={onApplyAll}>
              Apply to all clips
            </button>
          )}
        </div>
      )}
    </Field>
  );
}

/**
 * A style's icon: how the picture changes, drawn small. Wipes and slides are
 * drawn moving left and turned for the other directions.
 */
function TransitionIcon({ type, className = "w-4 h-4" }: { type?: TransitionType; className?: string }) {
  const turn = type?.endsWith("-right") ? 180 : type?.endsWith("-up") ? 90 : type?.endsWith("-down") ? -90 : 0;
  const glyph = (() => {
    switch (type) {
      case undefined:
        // A cut: two clips meeting, the mark editors put on an edit.
        return <path d="M2.5 4v8l5.5-4zM13.5 4v8L8 8z" fill="currentColor" stroke="none" />;
      case "dissolve":
        return (
          <>
            <rect x="1.75" y="3.25" width="8.5" height="8.5" rx="1.5" />
            <rect x="5.75" y="4.25" width="8.5" height="8.5" rx="1.5" fill="currentColor" fillOpacity={0.35} />
          </>
        );
      case "fade-black":
      case "fade-white":
        // Out of one frame, through a solid one (or a blank one), into the next.
        return (
          <>
            <rect x="1" y="4.5" width="4" height="7" rx="1" />
            <rect x="6" y="4.5" width="4" height="7" rx="1" fill={type === "fade-black" ? "currentColor" : "none"} />
            <rect x="11" y="4.5" width="4" height="7" rx="1" />
          </>
        );
      case "blur":
        return (
          <>
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
            <path d="M4.5 6.5h7M3.5 8h9M5 9.5h5.5" />
          </>
        );
      case "pixelize":
        return (
          <>
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
            <path d="M2 3h6v5H2zM8 8h6v5H8z" fill="currentColor" fillOpacity={0.45} stroke="none" />
          </>
        );
      default:
        return type.startsWith("wipe") ? (
          // The edge sweeping across the frame.
          <>
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" />
            <path d="M8 2.75v10.5" />
            <path d="M8.75 3h4a1.25 1.25 0 0 1 1.25 1.25v7.5A1.25 1.25 0 0 1 12.75 13h-4z" fill="currentColor" fillOpacity={0.35} stroke="none" />
            <path d="M6.5 8H3.5M5 6.5 3.5 8 5 9.5" />
          </>
        ) : (
          // The next frame pushing in, the arrow its way.
          <>
            <rect x="6.25" y="3.75" width="8" height="8.5" rx="1.5" fill="currentColor" fillOpacity={0.35} />
            <path d="M4.25 8H1M2.5 6.5 1 8l1.5 1.5" />
          </>
        );
    }
  })();
  return (
    <svg
      viewBox="0 0 16 16"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={turn ? { transform: `rotate(${turn}deg)` } : undefined}
      aria-hidden
    >
      {glyph}
    </svg>
  );
}

/** A tile's short name: its group says the rest ("Wipe" over "Left"). */
const tileName = (name: string) => {
  const short = name.replace(/^(Wipe|Slide|Fade) /, "");
  return short.charAt(0).toUpperCase() + short.slice(1);
};

/**
 * The transition on one cut: a style from the tiles (or none, a cut), its
 * length, and a way to put the same one on every cut. `plays` is what it
 * actually gets once shortened to fit the clips on either side
 * (shared/transition.ts).
 */
function TransitionPanel({
  value,
  plays,
  shortened,
  onChange,
  onApplyToAll,
}: {
  value?: Transition;
  plays: number;
  shortened: boolean;
  onChange: (t: Transition | undefined, coalesce?: boolean) => void;
  onApplyToAll: (t: Transition) => void;
}) {
  const tile = (key: string, chosen: boolean, title: string, label: string, icon: React.ReactNode, pick: () => void) => (
    <button
      key={key}
      onClick={pick}
      title={title}
      aria-pressed={chosen}
      className={`flex flex-col items-center gap-1 rounded-sm px-1 py-2 text-fine leading-tight text-center ${
        chosen ? "bg-surface-sunken text-foreground shadow-edge" : "text-muted hover:bg-surface-sunken hover:text-foreground"
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
  return (
    <>
      <div className="grid grid-cols-3 gap-1 mb-3">
        {tile("cut", !value, "Cut: no transition", "Cut", <TransitionIcon className="w-6 h-6" />, () => onChange(undefined))}
      </div>
      {TRANSITION_GROUPS.map((group) => (
        <div key={group.label} className="mb-3">
          <span className="block text-label text-muted mb-1">{group.label}</span>
          <div className="grid grid-cols-3 gap-1">
            {group.items.map((item) =>
              tile(item.type, item.type === value?.type, item.name, tileName(item.name), <TransitionIcon type={item.type} className="w-6 h-6" />, () =>
                onChange({ type: item.type, duration: value?.duration ?? DEFAULT_TRANSITION_SECONDS }),
              ),
            )}
          </div>
        </div>
      ))}
      {value && (
        <Row label={`Length: ${value.duration.toFixed(1)}s`}>
          <input
            type="range"
            className="w-full"
            aria-label="Transition length"
            value={value.duration}
            min={0.1}
            max={MAX_TRANSITION_SECONDS}
            step={0.1}
            // One drag, one undo step, as on the fade sliders.
            onChange={(e) => onChange({ ...value, duration: Number(e.target.value) }, true)}
          />
        </Row>
      )}
      {value && shortened && (
        <p className="text-fine text-muted -mt-2 mb-3">
          Plays {plays.toFixed(1)}s: the clips on either side are too short for more.
        </p>
      )}
      {value && (
        <button onClick={() => onApplyToAll(value)} className={`${btnSecondary} ${stretch}`}>
          Apply to every cut
        </button>
      )}
    </>
  );
}

function Inspector({
  musicMap,
  pane,
  edl,
  doc,
  updateDoc,
  sel,
  update,
  srcDur,
  resolveAsset,
  segments,
  onDelete,
  brief,
  setBrief,
  playheadRef,
  projectId,
  renders,
  gone,
  is360,
  onEditGraphic,
}: {
  pane: Pane;
  /** The cut as the format on screen sees it. */
  edl: Edl;
  musicMap?: MusicMap;
  /** The document itself: the main format's shape is chosen on it. */
  doc: Edl;
  updateDoc: (fn: (d: Edl) => void) => void;
  sel: Sel;
  /** `coalesce` folds this edit into the previous undo step (one drag, one step). */
  update: (fn: (d: Edl) => void, coalesce?: boolean) => void;
  srcDur: (src: string) => number | undefined;
  resolveAsset: (src: string) => Asset | undefined;
  segments: ReturnType<typeof mainSegments>;
  onDelete: () => void;
  brief: string;
  setBrief: (b: string) => void;
  /** Read when the crop dialog opens, so the inspector need not re-render with the playhead. */
  playheadRef: React.MutableRefObject<number>;
  /** The project the footage is in: a 360 clip renders from its camera original there. */
  projectId?: string;
  /** The renders the cut's 360 clips name (render360.tsx). */
  renders: Map<string, Render>;
  gone: (id: string) => boolean;
  is360: (src: string) => boolean;
  /** Reopens a graphic layer in OpenMotion; absent when the workspace has none. */
  onEditGraphic?: (link: { app: string; composition: string }) => void;
}) {
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeMsg, setAnalyzeMsg] = useState("");

  const body = () => {
    if (!sel)
      return (
        <div className="mt-2">
          <FormatPicker edl={doc} update={updateDoc} resolveAsset={resolveAsset} />
          <ClipsFit edl={edl} update={update} />
          <Row label="Project brief: what is this video for?">
            <textarea
              className={`${inputCls} min-h-20`}
              placeholder="e.g. 30-second product teaser for Instagram — energetic"
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
            />
          </Row>
          <p className="text-fine text-muted">
            The brief anchors every AI action: cuts are only “effective” relative to a goal.
          </p>
          <div className="mt-4 text-fine text-faint text-center tabular-nums">
            {edl.output.width}×{edl.output.height} at {edl.output.fps}fps
            <br />
            Select a clip to edit it
          </div>
        </div>
      );

    if (sel.area === "cut") {
      const el = edl.main.elements[sel.i];
      const seg = segments.find((x) => x.i === sel.i);
      if (!el || !seg || sel.i === 0) return null;
      const plays = seg.before + seg.after;
      return (
        <>
          <Zone>Transition</Zone>
          <TransitionPanel
            value={el.transition}
            plays={plays}
            // Within half a frame is the length asked for, rounded to frames.
            shortened={!!el.transition && plays < el.transition.duration - 0.5 / edl.output.fps}
            onChange={(t, coalesce) =>
              update((d) => {
                const clip = d.main.elements[sel.i];
                if (t) clip.transition = t;
                else delete clip.transition;
              }, coalesce)
            }
            onApplyToAll={(t) => update((d) => d.main.elements.forEach((clip, k) => k > 0 && (clip.transition = { ...t })))}
          />
        </>
      );
    }

    if (sel.area === "main") {
      const el = edl.main.elements[sel.i];
      if (!el) return null;
      const set = (fn: (e: MainElement) => void) => update((d) => fn(d.main.elements[sel.i]));
      const dur = srcDur(el.src);
      const seg = segments.find((x) => x.i === sel.i);
      // A 360 clip is framed in its flat view, the picture its render will be.
      const aim =
        el.type === "video" && is360(el.src) ? withPath(el.view360 ?? (el.render360 && renders.get(el.render360.id)?.view) ?? DEFAULT_VIEW, el.path360) : null;
      const mainCrop = (clip: MainElement) => {
        const from = clip.type === "video" ? (clip.trimStart ?? 0) : 0;
        return (
          <CropField
            asset={resolveAsset(clip.src)}
            crop={clip.crop}
            frame={edl.output}
            aim={aim}
            window={clip.type === "video" && seg ? { from, to: from + seg.dur } : undefined}
            // The frame under the playhead when it is on this clip, else the clip's first.
            startAt={() => from + (seg ? Math.min(seg.dur, Math.max(0, playheadRef.current - seg.start)) : 0)}
            hint="Keep part of the picture. What you keep fills the clip's place in the frame, scaled up the way it fits or fills."
            onChange={(crop) =>
              set((x) => {
                if (crop) x.crop = crop;
                else delete x.crop;
              })
            }
          />
        );
      };
      const mainFades = seg && (
        <>
          <Fades
            el={el}
            heard={seg.dur}
            // One drag, one undo step, as on audio clips.
            onChange={(k, n) => update((d) => void (d.main.elements[sel.i][k] = n > 0 ? n : undefined), true)}
          />
          {(el.fadeIn || el.fadeOut) && (
            <p className="text-fine text-muted -mt-2 mb-3">
              {el.type === "video" ? "Fades from and to black, with the clip's sound." : "Fades from and to black."} A fade out
              here and a fade in on the next clip make a fade through black.
            </p>
          )}
        </>
      );
      const mainColour = (
        <ColourAdjust
          adjust={el.adjust}
          // One drag, one undo step.
          onChange={(adj) => update((d) => void (d.main.elements[sel.i].adjust = adj), true)}
          onApplyAll={
            edl.main.elements.length > 1
              ? () => update((d) => d.main.elements.forEach((e) => (e.adjust = cleanAdjust(el.adjust))))
              : undefined
          }
        />
      );
      return (
        <>
          <Zone>{el.type === "video" ? "Video clip" : "Image"}</Zone>
          {el.type === "video" ? (
            <>
              {projectId && seg && is360(el.src) && (
                <Clip360
                  projectId={projectId}
                  assetId={el.src.slice("asset:".length)}
                  clip={el}
                  dur={seg.dur}
                  previewDur={dur}
                  render={el.render360 ? renders.get(el.render360.id) : undefined}
                  gone={!!el.render360 && gone(el.render360.id)}
                  frame={edl.output}
                  // The clip keeps its aim. Rendered, it names its render, and its
                  // play window is fixed in the form the render is measured against
                  // (shared/render360.ts).
                  onAim={({ view: aimed, path, render }) =>
                    set((x) => {
                      const v = x as MainVideo;
                      v.view360 = aimed;
                      if (path) v.path360 = path;
                      else delete v.path360;
                      if (!render) return;
                      v.render360 = { id: render };
                      v.trimStart = el.trimStart ?? 0;
                      v.duration = seg.dur;
                      delete v.trimEnd;
                    })
                  }
                />
              )}
              <NumberRow label="Trim start (s)" value={el.trimStart ?? 0} min={0} onChange={(n) => set((e) => ((e as MainVideo).trimStart = Math.max(0, n)))} />
              {el.duration !== undefined ? (
                <NumberRow label="Play duration (s)" value={el.duration} min={0.1} onChange={(n) => set((e) => ((e as MainVideo).duration = Math.max(0.1, n)))} />
              ) : (
                <NumberRow label="Trim end (s)" value={el.trimEnd ?? 0} min={0} onChange={(n) => set((e) => ((e as MainVideo).trimEnd = Math.max(0, n)))} />
              )}
              {!el.split && (
                <>
                  <ClipFit value={el.fit} onChange={(fit) => set((x) => ((x as MainVideo).fit = fit))} />
                  {el.fit === "cover" && (
                    <ClipFraming
                      asset={resolveAsset(el.src)}
                      crop={el.crop}
                      frame={edl.output}
                      aim={aim}
                      onChange={(anchor) => set((x) => ((x as MainVideo).anchor = anchor))}
                    />
                  )}
                  {mainCrop(el)}
                </>
              )}
              {/* Stacking suits a frame at least as tall as it is wide; one already stacked stays editable anywhere. */}
              {(el.split || edl.output.height >= edl.output.width) && (
                <StackField
                  asset={resolveAsset(el.src)}
                  split={el.split}
                  frame={edl.output}
                  aim={aim}
                  window={seg ? { from: el.trimStart ?? 0, to: (el.trimStart ?? 0) + seg.dur } : undefined}
                  startAt={() => (el.trimStart ?? 0) + (seg ? Math.min(seg.dur, Math.max(0, playheadRef.current - seg.start)) : 0)}
                  onChange={(split) =>
                    set((x) => {
                      const v = x as MainVideo;
                      if (split) v.split = split;
                      else {
                        delete v.split;
                        v.fit = "contain";
                      }
                    })
                  }
                />
              )}
              {mainColour}
              <Row label="Clip audio">
                <button
                  className={`${inputCls} text-left`}
                  onClick={() => set((e) => ((e as MainVideo).sourceAudio = (e as MainVideo).sourceAudio === false ? undefined : false))}
                >
                  {el.sourceAudio === false ? "Muted — click to enable" : "On — click to mute"}
                </button>
              </Row>
              <SliderRow label="Volume" value={el.volume ?? 1} max={2} onChange={(n) => set((e) => ((e as MainVideo).volume = n))} />
              {mainFades}
              <button
                disabled={analyzing}
                onClick={async () => {
                  const a = resolveAsset(el.src);
                  if (!a) return;
                  setAnalyzing(true);
                  setAnalyzeMsg("");
                  try {
                    // Give the model the purpose + surroundings — even cleanup
                    // shouldn't be blind to what the clip sits inside.
                    const others = segments
                      .filter((s) => s.i !== sel.i)
                      .map((s) => resolveAsset(s.el.src)?.name)
                      .filter(Boolean)
                      .join(", ");
                    const context = [
                      brief && `Project purpose: ${brief}.`,
                      others && `On the timeline it sits alongside: ${others}.`,
                    ]
                      .filter(Boolean)
                      .join(" ");
                    // The part of the source this clip plays now: the analysis
                    // stays inside it instead of undoing the trims already made.
                    const seg = segments.find((x) => x.i === sel.i);
                    const from = (el as MainVideo).trimStart ?? 0;
                    const window = seg ? { start: from, end: from + seg.dur } : undefined;
                    const r = await api.send<AnalyzeResult>("POST", `/api/assets/${a.id}/analyze`, {
                      // Cuts only. Captions are their own deliberate step: added
                      // here they landed on top of subtitles already in the footage.
                      mode: "cuts",
                      ...(context ? { prompt: context } : {}),
                      ...(window ? { window } : {}),
                    });
                    const keeps = r.cuts.filter((c) => c.keep).sort((x, y) => x.start_ms - y.start_ms);
                    if (keeps.length === 0) {
                      setAnalyzeMsg("No keep-segments proposed.");
                      return;
                    }
                    update((d) => {
                      const base = d.main.elements[sel.i] as MainVideo;
                      const parts: MainVideo[] = keeps.map((k) => {
                        const p = { ...structuredClone(base), id: rid(), trimStart: k.start_ms / 1000, duration: (k.end_ms - k.start_ms) / 1000 };
                        delete p.trimEnd;
                        return p;
                      });
                      keepEdgeFades(parts);
                      d.main.elements.splice(sel.i, 1, ...parts);
                    });
                    setAnalyzeMsg(
                      keeps.length === 1 ? "Nothing to cut: the clip was kept whole." : `Kept ${keeps.length} parts.`,
                    );
                  } catch (e) {
                    setAnalyzeMsg(String((e as Error).message));
                  } finally {
                    setAnalyzing(false);
                  }
                }}
                /* Secondary, not solid: Export is this screen's one ink action. */
                className={`${btnSecondary} ${stretch} mt-1 mb-2`}
              >
                {analyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Clean up clip (AI)
              </button>
              {analyzing && (
                <div className="text-fine text-muted mb-2">Watching the clip — this takes a moment…</div>
              )}
              {analyzeMsg && <div className="text-fine text-muted mb-2">{analyzeMsg}</div>}
            </>
          ) : (
            <>
              <NumberRow label="Duration (s)" value={el.duration} min={0.1} onChange={(n) => set((e) => ((e as MainImage).duration = Math.max(0.1, n)))} />
              <ClipFit value={el.fit} onChange={(fit) => set((x) => ((x as MainImage).fit = fit))} />
              {el.fit === "cover" && (
                <ClipFraming
                  asset={resolveAsset(el.src)}
                  crop={el.crop}
                  frame={edl.output}
                  onChange={(anchor) => set((x) => ((x as MainImage).anchor = anchor))}
                />
              )}
              {mainCrop(el)}
              {mainColour}
              {mainFades}
            </>
          )}
        </>
      );
    }

    if (sel.area === "ovl") {
      const el = edl.overlays?.[sel.ti]?.elements[sel.i];
      if (!el) return null;
      const set = (fn: (e: OverlayElement) => void) => update((d) => fn(d.overlays![sel.ti].elements[sel.i]));
      return (
        <>
          <Zone>{el.type === "text" ? "Text" : el.type === "image" ? "Image overlay" : "Video overlay"}</Zone>
          {el.type === "text" && (
            <>
              <Row label="Text">
                <textarea className={`${inputCls} min-h-16`} value={el.text} onChange={(e) => set((x) => ((x as OverlayText).text = e.target.value))} />
              </Row>
              <NumberRow label="Font size (px)" value={el.fontSize} step={1} min={8} max={400} onChange={(n) => set((x) => ((x as OverlayText).fontSize = Math.round(n)))} />
              <Row label="Font">
                <FontPicker value={el.fontFamily ?? "sans"} onChange={(f) => set((x) => ((x as OverlayText).fontFamily = f))} />
              </Row>
              <div className="grid grid-cols-2 gap-2">
                <Row label="Color">
                  {/* The value IS a colour the user is authoring into the video,
                      not app chrome — a colour input is the right control. */}
                  <input type="color" className="field p-1" value={(el.color ?? DEFAULT_TEXT_COLOR).slice(0, 7)} onChange={(e) => set((x) => ((x as OverlayText).color = e.target.value))} />
                </Row>
                <Row label="Box (hex+alpha)">
                  <input className={inputCls} value={el.background ?? ""} placeholder="#00000080" onChange={(e) => set((x) => ((x as OverlayText).background = e.target.value || undefined))} />
                </Row>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Row label="Stroke">
                  {/* Dimmed while there is no outline; picking a colour adds one. */}
                  <input
                    type="color"
                    className={`field p-1 ${el.stroke ? "" : "opacity-40"}`}
                    title={el.stroke ? undefined : "No outline: pick a colour to add one"}
                    value={(el.stroke?.color ?? DEFAULT_TEXT_STROKE.color).slice(0, 7)}
                    onChange={(e) =>
                      set((x) => {
                        const t = x as OverlayText;
                        t.stroke = { color: e.target.value, width: t.stroke?.width ?? Math.min(DEFAULT_TEXT_STROKE.width, maxStrokeWidth(t.fontSize)) };
                      })
                    }
                  />
                </Row>
                <NumberRow
                  label="Width (px)"
                  value={el.stroke?.width ?? 0}
                  step={1}
                  min={0}
                  max={maxStrokeWidth(el.fontSize)}
                  onChange={(n) =>
                    set((x) => {
                      const t = x as OverlayText;
                      const width = Math.round(Math.min(maxStrokeWidth(t.fontSize), Math.max(0, n || 0)));
                      t.stroke = width > 0 ? { color: t.stroke?.color ?? DEFAULT_TEXT_STROKE.color, width } : undefined;
                    })
                  }
                />
              </div>
              {el.stroke && el.stroke.width > maxStrokeWidth(el.fontSize) && (
                <p className="text-fine text-muted -mt-2 mb-3">
                  Drawn at {maxStrokeWidth(el.fontSize)} px: an outline is at most a fifth of the font size.
                </p>
              )}
            </>
          )}
          {el.type !== "text" && el.motion && onEditGraphic && (
            <button onClick={() => onEditGraphic(el.motion!)} className={`${btnSecondary} w-full justify-center mb-2`}>
              <Sparkles className="w-4 h-4" /> Edit in OpenMotion
            </button>
          )}
          {el.type !== "text" && <SliderRow label="Width" value={(el as OverlayMedia).width} min={0.02} onChange={(n) => set((x) => ((x as OverlayMedia).width = n))} />}
          {el.type !== "text" && (
            <CropField
              asset={resolveAsset(el.src)}
              crop={el.crop}
              frame={edl.output}
              window={
                el.type === "video"
                  ? { from: el.trimStart ?? 0, to: (el.trimStart ?? 0) + el.duration }
                  : undefined
              }
              startAt={() => (el.trimStart ?? 0) + Math.min(el.duration, Math.max(0, playheadRef.current - el.startTime))}
              hint="Keep part of the picture. It keeps its width on screen, and its height follows what you keep."
              onChange={(crop) =>
                set((x) => {
                  const m = x as OverlayMedia;
                  if (crop) m.crop = crop;
                  else delete m.crop;
                })
              }
            />
          )}
          {el.type !== "text" && (
            <ColourAdjust
              adjust={el.adjust}
              onChange={(adj) => update((d) => void ((d.overlays![sel.ti].elements[sel.i] as OverlayMedia).adjust = adj), true)}
            />
          )}
          <PositionRow
            el={el}
            frame={edl.output}
            onPlace={(place) => set((x) => Object.assign(x, place))}
          />
          <SliderRow label="Opacity" value={el.opacity ?? 1} onChange={(n) => set((x) => (x.opacity = n))} />
          <Fades
            el={el}
            heard={heardFor(el.startTime, el.duration, cutEnd(segments))}
            onChange={(k, n) => update((d) => void (d.overlays![sel.ti].elements[sel.i][k] = n > 0 ? n : undefined), true)}
          />
          <div className="grid grid-cols-2 gap-2">
            <NumberRow label="Start (s)" value={el.startTime} min={0} onChange={(n) => set((x) => (x.startTime = Math.max(0, n)))} />
            <NumberRow label="Duration (s)" value={el.duration} min={0.1} onChange={(n) => set((x) => (x.duration = Math.max(0.1, n)))} />
          </div>
        </>
      );
    }

    const el = edl.audio?.[sel.ti]?.elements[sel.i];
    if (!el) return null;
    const set = (fn: (e: AudioElement) => void) => update((d) => fn(d.audio![sel.ti].elements[sel.i]));
    const clipDur = el.duration ?? Math.max(0, (srcDur(el.src) ?? 0) - (el.trimStart ?? 0) - (el.trimEnd ?? 0));
    const heard = heardFor(el.startTime, clipDur, cutEnd(segments));
    return (
      <>
        <Zone>Audio</Zone>
        {musicMap && <details className="text-fine text-muted">
          <summary className="cursor-pointer">Music structure · {musicMap.beats.length} beats</summary>
          {musicMap.segments?.map(part => <div key={part.start} className="flex items-center justify-between gap-2">
            <span className="tabular-nums">{part.start.toFixed(2)} – {part.end.toFixed(2)} s</span><span>{part.label}</span>
          </div>)}
          {musicMap.cues.map(cue => <div key={cue.at} className="flex items-center justify-between gap-2">
            <span className="tabular-nums">{cue.at.toFixed(2)} s</span>
            <span>{cue.kind === "pulse_enters" ? "First measured beat" : "Beat returns"}</span>
          </div>)}
          <ol className="mt-1 max-h-36 overflow-auto">
            {musicMap.sections.map(part => <li key={part.start} className="flex items-center justify-between gap-2">
              <span className="tabular-nums">{fmtClock(part.start)} – {fmtClock(part.end)}</span>
              <span>{part.energy} energy</span>
            </li>)}
          </ol>
          <a className="underline" href={`/api/assets/${encodeURIComponent(el.src.slice(6))}/music-map`} download="music-map.json">Download recording map</a>
        </details>}
        <SliderRow label="Volume" value={el.volume ?? 1} max={2} onChange={(n) => set((x) => (x.volume = n))} />
        <Fades
          el={el}
          heard={heard}
          // One drag, one undo step: commit() folds edits under 600 ms apart.
          onChange={(k, n) => update((d) => void (d.audio![sel.ti].elements[sel.i][k] = n > 0 ? n : undefined), true)}
        />
        <div className="grid grid-cols-2 gap-2">
          <NumberRow label="Start (s)" value={el.startTime} min={0} onChange={(n) => set((x) => (x.startTime = Math.max(0, n)))} />
          <NumberRow label="Trim start (s)" value={el.trimStart ?? 0} min={0} onChange={(n) => set((x) => (x.trimStart = Math.max(0, n)))} />
        </div>
        <NumberRow label="Duration (s, blank = source)" value={el.duration ?? 0} min={0} onChange={(n) => set((x) => (x.duration = n > 0 ? n : undefined))} />
      </>
    );
  };

  return (
    <div className={`${pane === "inspector" ? "block" : "hidden"} lg:block w-full lg:w-64 shrink-0 border-l border-border bg-surface overflow-y-auto p-4`}>
      {body()}
      {sel && (sel.area !== "cut" || edl.main.elements[sel.i]?.transition) && (
        <button onClick={onDelete} className={`${btnDanger} ${stretch} mt-2`}>
          <Trash2 className="w-4 h-4" /> {sel.area === "cut" ? "Remove transition" : "Delete"}
        </button>
      )}
    </div>
  );
}

// ── overlay position ────────────────────────────────────────────────────────

/** How far from the frame's edge an aligned overlay sits, as a share of it. */
const EDGE = 0.06;

/**
 * Place an overlay by intent (left, centre, bottom) instead of coordinates;
 * dragging it on the canvas stays the fine control. Text moves on both axes.
 * An image or video overlay moves only sideways here: its height follows the
 * source's shape, which this panel does not know.
 */
function PositionRow({
  el,
  frame,
  onPlace,
}: {
  el: OverlayText | OverlayMedia;
  frame: Edl["output"];
  onPlace: (place: { x?: number; y?: number; align?: OverlayText["align"] }) => void;
}) {
  const isText = el.type === "text";
  const text = el as OverlayText;
  const width = isText ? 0 : (el as OverlayMedia).width;

  const horizontal = (side: "left" | "center" | "right") => {
    if (isText) {
      onPlace({ align: side, x: side === "left" ? EDGE : side === "center" ? 0.5 : 1 - EDGE });
    } else {
      onPlace({ x: side === "left" ? EDGE : side === "center" ? (1 - width) / 2 : 1 - EDGE - width });
    }
  };

  const vertical = (side: "top" | "middle" | "bottom") => {
    const h =
      blockHeight(text.text, text.fontSize, frame.width, text.fontFamily ?? "sans", !!text.background) / frame.height;
    const y = side === "top" ? EDGE : side === "middle" ? (1 - h) / 2 : 1 - EDGE - h;
    onPlace({ y: Math.max(0, Math.min(1, Math.round(y * 1000) / 1000)) });
  };

  const group = "inline-flex items-center gap-0.5 rounded-sm bg-surface-sunken p-0.5";
  const cell = "grid place-items-center w-7 h-6 rounded-xs text-muted hover:text-foreground hover:bg-surface";

  return (
    <Row label="Position">
      <div className="flex items-center gap-2">
        <div className={group} role="group" aria-label="Horizontal position">
          <button className={cell} onClick={() => horizontal("left")} aria-label="Align left" title="Align left">
            <AlignStartVertical className="w-4 h-4" />
          </button>
          <button className={cell} onClick={() => horizontal("center")} aria-label="Centre horizontally" title="Centre horizontally">
            <AlignCenterVertical className="w-4 h-4" />
          </button>
          <button className={cell} onClick={() => horizontal("right")} aria-label="Align right" title="Align right">
            <AlignEndVertical className="w-4 h-4" />
          </button>
        </div>
        {isText && (
          <div className={group} role="group" aria-label="Vertical position">
            <button className={cell} onClick={() => vertical("top")} aria-label="Align top" title="Align top">
              <AlignStartHorizontal className="w-4 h-4" />
            </button>
            <button className={cell} onClick={() => vertical("middle")} aria-label="Centre vertically" title="Centre vertically">
              <AlignCenterHorizontal className="w-4 h-4" />
            </button>
            <button className={cell} onClick={() => vertical("bottom")} aria-label="Align bottom" title="Align bottom">
              <AlignEndHorizontal className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </Row>
  );
}

// ── review comments ─────────────────────────────────────────────────────────

/** A comment a viewer left on the share link (server: review_comments). */
interface ReviewComment {
  id: string;
  export_id: number;
  /** Seconds into the export it was made on; null: about the whole video. */
  at: number | null;
  body: string;
  author: string;
  resolved_at: string | null;
  created_at: string;
  /** When that export read the cut (its request; the render came later). */
  cut_at: string | null;
}

interface CommentsList {
  comments: ReviewComment[];
  shared_export_id: number | null;
  project_updated_at: string;
}

type CommentsState = ReturnType<typeof useComments>;

/** "1:05" or "1:02:05": a comment's moment, as viewers saw it. */
function fmtClock(t: number): string {
  const s = Math.floor(t);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/**
 * The project's comments: read on open (for the ruler's marks), again each
 * time the panel is shown, and every minute while it stays shown, so a
 * reviewer's notes turn up without a reload.
 */
function useComments(projectId: string, showing: boolean) {
  const [data, setData] = useState<CommentsList | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api
      .get<CommentsList>(`/api/projects/${projectId}/comments`)
      .then((d) => {
        setData(d);
        setError("");
      })
      .catch((e) => setError((e as Error).message));
  }, [projectId]);
  useEffect(() => {
    setData(null);
    load();
  }, [load]);
  useEffect(() => {
    if (!showing) return;
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [showing, load]);

  const patch = (id: string, fn: (c: ReviewComment) => ReviewComment | null) =>
    setData((d) =>
      d && { ...d, comments: d.comments.flatMap((c) => (c.id === id ? (fn(c) ?? []) : [c])) },
    );
  const resolve = async (c: ReviewComment, resolved: boolean) => {
    const before = c.resolved_at;
    patch(c.id, (x) => ({ ...x, resolved_at: resolved ? new Date().toISOString() : null }));
    try {
      await api.send("PATCH", `/api/projects/${projectId}/comments/${c.id}`, { resolved });
    } catch (e) {
      patch(c.id, (x) => ({ ...x, resolved_at: before }));
      setError((e as Error).message);
    }
  };
  const remove = async (c: ReviewComment) => {
    try {
      await api.send("DELETE", `/api/projects/${projectId}/comments/${c.id}`);
      patch(c.id, () => null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const open = data?.comments.filter((c) => !c.resolved_at).length ?? 0;
  return { data, error, open, load, resolve, remove };
}

function CommentsPanel({ comments, onShow }: { comments: CommentsState; onShow: (c: ReviewComment) => void }) {
  const [view, setView] = useState<"open" | "resolved">("open");
  const [deleting, setDeleting] = useState<ReviewComment | null>(null);
  const { data } = comments;
  if (!data) {
    return comments.error ? (
      <div className="text-fine text-danger">{comments.error}</div>
    ) : (
      <Loader2 className="w-4 h-4 animate-spin text-muted" />
    );
  }
  const all = data.comments;
  const resolved = all.filter((c) => c.resolved_at);
  const shown = (view === "open" ? all.filter((c) => !c.resolved_at) : resolved)
    .slice()
    // By moment in the video, the whole-video ones last; newest export first.
    .sort((a, b) => b.export_id - a.export_id || (a.at ?? Infinity) - (b.at ?? Infinity) || a.created_at.localeCompare(b.created_at));
  // A comment's time is in the export it was made on. Once the cut has
  // changed since, the same moment may sit elsewhere on the timeline.
  const shared = all.find((c) => c.export_id === data.shared_export_id);
  const editedSince = !!shared?.cut_at && data.project_updated_at > shared.cut_at;

  if (all.length === 0) {
    return (
      <div className="space-y-2">
        <p className="text-body-sm">No comments yet.</p>
        <p className="text-fine text-faint">
          Share the video and turn on “Viewers can comment”. People you send the link to can then leave notes at a
          moment in the video, and they show up here and on the timeline.
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-0.5 p-0.5 rounded-sm bg-surface shadow-edge">
          {(
            [
              ["open", `Open ${all.length - resolved.length}`],
              ["resolved", `Resolved ${resolved.length}`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setView(key)}
              aria-pressed={view === key}
              className={`h-7 rounded-xs text-fine ${view === key ? "bg-surface-sunken text-foreground" : "text-muted hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
      </div>
      {editedSince && (
        <p className="text-fine text-faint">
          You have changed the cut since the shared export, so a comment's moment may have moved on the timeline.
        </p>
      )}
      {comments.error && <div className="text-fine text-danger">{comments.error}</div>}
      {shown.length === 0 && <p className="text-fine text-muted">{view === "open" ? "All resolved." : "None resolved yet."}</p>}
      <ul className="space-y-2">
        {shown.map((c) => (
          <li key={c.id} className={`${card} p-2 space-y-1`}>
            <div className="flex items-center gap-1">
              <span className="text-fine font-medium truncate flex-1" title={c.author}>
                {c.author}
              </span>
              <button
                onClick={() => comments.resolve(c, !c.resolved_at)}
                className={btnIcon}
                title={c.resolved_at ? "Reopen" : "Resolve"}
                aria-label={c.resolved_at ? `Reopen comment from ${c.author}` : `Resolve comment from ${c.author}`}
              >
                {c.resolved_at ? <Undo2 className="w-4 h-4" /> : <Check className="w-4 h-4" />}
              </button>
              <button
                onClick={() => setDeleting(c)}
                className={btnIcon}
                title="Delete"
                aria-label={`Delete comment from ${c.author}`}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
            <p className="text-body-sm whitespace-pre-wrap break-words">{c.body}</p>
            <div className="flex items-center gap-1.5 text-fine text-faint">
              {c.at !== null ? (
                <button
                  onClick={() => onShow(c)}
                  className="h-5 px-1.5 rounded-xs bg-surface-sunken text-foreground tabular-nums hover:bg-border"
                  title="Go to this moment"
                  aria-label={`Go to ${fmtClock(c.at)}`}
                >
                  {fmtClock(c.at)}
                </button>
              ) : (
                <span>General ·</span>
              )}
              <span className="truncate">
                {fmtWhen(c.created_at)}
                {c.export_id !== data.shared_export_id ? " · earlier export" : ""}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {deleting && (
        <ConfirmDialog
          title={`Delete the comment from ${deleting.author}?`}
          body="It is removed for everyone, viewers of the link included. To mark it as dealt with, resolve it instead."
          onConfirm={() => {
            const c = deleting;
            setDeleting(null);
            void comments.remove(c);
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

// ── share by link ───────────────────────────────────────────────────────────

interface ShareState {
  url: string | null;
  /** Off only: whether there is a finished export to share. */
  can_share?: boolean;
  /** On only: when the export viewers see finished, and a newer one if any. */
  exported_at?: string;
  newer_export?: number | null;
  /** On only: whether viewers can comment. */
  comments?: boolean;
}

/** "Oct 1, 14:02" from SQLite's space-separated UTC datetime. */
function fmtWhen(s: string): string {
  const d = new Date(s.replace(" ", "T") + "Z");
  return isNaN(d.getTime())
    ? ""
    : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * One public link per project, pinned to one finished export so a later
 * draft never reaches viewers by accident. The state is read when the popover
 * opens, so it reflects an export made since.
 */
function ShareControl({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  // null while loading, so no action shows before the real state is known.
  const [share, setShare] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setShare(null);
    setError("");
    setCopied(false);
    setConfirmOff(false);
    api.get<ShareState>(`/api/projects/${projectId}/share`).then(setShare).catch(() => {});
  }, [open, projectId]);

  const change = async (method: "PUT" | "DELETE" | "PATCH", body?: { comments: boolean }) => {
    setBusy(true);
    setError("");
    try {
      setShare(await api.send<ShareState>(method, `/api/projects/${projectId}/share`, body));
      setCopied(false);
      setConfirmOff(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const url = share?.url ?? null;
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError("Couldn't copy. Select the link and copy it yourself.");
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className={btnSecondary} title="Share a link to this video">
          <Share className="w-4 h-4" /> <span className="hidden sm:inline">Share</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" width="w-80">
        <div className="p-3 flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-body-sm font-medium">Share by link</span>
            <span className="text-fine text-muted">
              Anyone with the link can watch and download this video, without signing in.
            </span>
          </div>
          {!share ? null : url ? (
            <>
              <div className="flex gap-2">
                <input
                  readOnly
                  value={url}
                  aria-label="Share link"
                  onFocus={(e) => e.currentTarget.select()}
                  className="field flex-1 min-w-0"
                />
                {/* Fixed width, so "Copied" does not shift the field. */}
                <button onClick={copy} className={`${btnPrimary} w-24 justify-center`}>
                  {copied ? <Check className="w-4 h-4" /> : <Link2 className="w-4 h-4" />} {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <span className="text-fine text-muted">
                Plays the export from {fmtWhen(share.exported_at ?? "")}.
                {share.newer_export ? " You have exported since; viewers still see this one." : ""}
              </span>
              {share.newer_export ? (
                <button onClick={() => change("PUT")} disabled={busy} className={`${btnSecondary} self-start`}>
                  {busy && <Loader2 className="w-4 h-4 animate-spin" />} Show the newest export
                </button>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="text-body-sm">Viewers can comment</span>
                  <span className="text-fine text-muted">With their name, at a moment in the video. You see them under Review.</span>
                </div>
                <button
                  role="switch"
                  aria-checked={!!share.comments}
                  aria-label="Viewers can comment"
                  disabled={busy}
                  onClick={() => change("PATCH", { comments: !share.comments })}
                  className={`relative shrink-0 w-9 h-5 rounded-full transition-colors ${share.comments ? "bg-primary" : "bg-border"}`}
                >
                  <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-surface shadow-raised transition-all ${share.comments ? "left-4.5" : "left-0.5"}`} />
                </button>
              </div>
              {/* Turning off is final for everyone holding the link (a new one
                  gets a new address), so it asks once, in place. */}
              {confirmOff ? (
                <div className="flex flex-col gap-2">
                  <span className="text-fine text-muted">
                    People who have this link will no longer be able to watch. A new link gets a new address.
                  </span>
                  <div className="flex gap-2">
                    <button onClick={() => change("DELETE")} disabled={busy} className={btnDanger}>
                      {busy && <Loader2 className="w-4 h-4 animate-spin" />} Turn off
                    </button>
                    <button onClick={() => setConfirmOff(false)} className={btnGhost}>
                      Keep link
                    </button>
                  </div>
                </div>
              ) : (
                <button onClick={() => setConfirmOff(true)} className={`${btnGhost} self-start -ml-2`}>
                  Turn off link
                </button>
              )}
            </>
          ) : share.can_share === false ? (
            <span className="text-fine text-muted">Export the video first. A link plays a finished export.</span>
          ) : (
            <button onClick={() => change("PUT")} disabled={busy} className={`${btnPrimary} self-start`}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />} Create link
            </button>
          )}
          {error && <span className="text-fine text-danger">{error}</span>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ── export controls ─────────────────────────────────────────────────────────

/** The export presets, as the edit service encodes them (crf 30 / 23 / 18). */
const QUALITIES = [
  { value: "draft", name: "Draft", hint: "Fastest, to check the cut" },
  { value: "standard", name: "Standard", hint: "For sharing" },
  { value: "high", name: "High", hint: "Best quality, slowest" },
] as const;

function QualityPicker({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const [open, setOpen] = useState(false);
  const current = QUALITIES.find((q) => q.value === value) ?? QUALITIES[1];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <SelectTrigger kind="view" className="max-sm:hidden" aria-label="Export quality">
          {current.name}
        </SelectTrigger>
      </PopoverTrigger>
      <PopoverContent>
        <Command label="Export quality" chosen={current.value}>
          {QUALITIES.map((q) => (
            <CommandItem
              key={q.value}
              value={q.value}
              chosen={q.value === value}
              onSelect={() => {
                onChange(q.value);
                setOpen(false);
              }}
            >
              <span className="flex-1 min-w-0">
                <span className="block">{q.name}</span>
                <span className="block text-fine text-faint">{q.hint}</span>
              </span>
            </CommandItem>
          ))}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function ExportControls({ projectId, format, disabled }: { projectId: string; format: string | null; disabled: boolean }) {
  const [quality, setQuality] = useState("standard");
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<ExportJob | null>(null);
  // The newest finished export. Its file stays one tap away while a newer
  // export runs, and after one fails: showing only the newest export hid every
  // finished file behind a single failed attempt.
  const [done, setDone] = useState<ExportJob | null>(null);
  const settle = useCallback((job: ExportJob) => {
    setLast(job);
    if (job.status === "completed" && job.output_url) setDone(job);
  }, []);

  // Each format has its own exports: the one on screen is the one shown and exported.
  useEffect(() => {
    let stale = false;
    api
      .get<ExportJob[]>(`/api/exports?project_id=${projectId}`)
      .then((all) => {
        if (stale) return;
        const j = all.filter((x) => (x.format ?? null) === format);
        setLast(j[0] ?? null);
        setDone(j.find((x) => x.status === "completed" && x.output_url) ?? null);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [projectId, format]);

  // The render runs in the background on the edit service, and each read of
  // the job is what moves it on, so keep reading until it settles. This also
  // picks a running export back up after a reload. One read at a time: the
  // next is scheduled only once the last has answered.
  const exporting = last?.status === "exporting" ? last.id : null;
  useEffect(() => {
    if (!exporting) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      timer = setTimeout(async () => {
        const job = await api.get<ExportJob>(`/api/exports/${exporting}`).catch(() => null);
        if (stop) return;
        if (job && job.status !== "exporting") settle(job);
        else tick();
      }, 3000);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [exporting, settle]);

  const run = async () => {
    setBusy(true);
    try {
      const job = await api.send<ExportJob & { failure?: { detail?: string; path?: string } }>(
        "POST",
        `/api/projects/${projectId}/export`,
        { quality, format },
      );
      settle(job);
    } catch (e) {
      setLast({ id: 0, project_id: projectId, status: "failed", output_url: null, error: String((e as Error).message), duration: null, created_at: "" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      {done?.output_url && (
        <>
          <a
            href={done.output_url}
            target="_blank"
            className="hidden sm:inline text-body-sm text-link underline decoration-border underline-offset-2"
          >
            Last export ↗
          </a>
          {/* Phones too: the toolbar has room for an icon, not the words. */}
          <a href={done.output_url} target="_blank" className={`${btnIcon} sm:hidden`} aria-label="Download the last export" title="Last export">
            <Download className="w-4 h-4" />
          </a>
        </>
      )}
      {/* A failure is data that happens to be alarming: danger TEXT, not a pill. */}
      {last?.status === "failed" && (
        <span className="text-fine text-danger max-w-64 truncate" title={last.error ?? ""}>
          {last.error}
        </span>
      )}
      <QualityPicker value={quality} onChange={setQuality} />
      <button onClick={run} disabled={busy || !!exporting || disabled} className={btnPrimary}>
        {busy || exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Film className="w-4 h-4" />}
        {exporting ? "Exporting" : "Export"}
        {/* Narrower screens see the format in the bar above the preview; the toolbar has no room for it. */}
        {format && <span className="tabular-nums max-lg:hidden">{format}</span>}
      </button>
    </div>
  );
}

// ── timeline ────────────────────────────────────────────────────────────────

const RULER_H = 22;
/** The video track's height, set with the slider beside zoom and kept; the other tracks follow it. */
const TRACK_H = { min: 32, max: 128, initial: 56, key: "openvideo.trackHeight" };
/** An overlay or audio track's height for a video track `main` pixels high. */
const rowHeight = (main: number) => Math.round(main * 0.75);
/** Space between neighbouring clips on the main track, in pixels. */
const CLIP_GAP = 4;
/** The least reach of a highlight edge's snap, and how far past it a trim edge is carried before it lets go, in pixels. */
const SNAP_PX = 8;
/** The track names' column: names from 640 px up, an icon and a number on a phone. */
const HEAD_W = { wide: 96, narrow: 36 };
/** After a trim, the playhead waits this many seconds before the cut, so play runs straight into it. */
const LISTEN_BEFORE_CUT = 5;

function TimelinePanel({
  pane,
  edl,
  played,
  clip360,
  aim360,
  segments,
  total,
  playhead,
  playing,
  setPlaying,
  seek,
  sel,
  setSel,
  update,
  srcDur,
  resolveAsset,
  guides, beats, beatControls,
  splitAtPlayhead,
  splitAt,
  deleteSelected,
  commentMarks,
  onShowComment,
}: {
  pane: Pane;
  edl: Edl;
  /** The cut as it plays: a rendered 360 clip from its render, whose frames its strip shows. */
  played: Edl;
  /** What each 360 clip is playing or waiting for, by its place on the main track. */
  clip360: Map<number, string>;
  /** How a 360 clip not playing from a render is aimed: its strip shows it flat that way. */
  aim360: (el: { type: string; src: string; view360?: View; render360?: { id: string }; path360?: PathPoint[] }) => Aim | null;
  segments: ReturnType<typeof mainSegments>;
  total: number;
  playhead: number;
  playing: boolean;
  setPlaying: (b: boolean) => void;
  seek: (t: number) => void;
  sel: Sel;
  setSel: (s: Sel) => void;
  /** `coalesce` folds this edit into the previous undo step (one drag, one step). */
  update: (fn: (d: Edl) => void, coalesce?: boolean) => void;
  srcDur: (src: string) => number | undefined;
  resolveAsset: (src: string) => Asset | undefined;
  guides: MusicGuide[];
  beats: number[];
  beatControls: React.ReactNode;
  splitAtPlayhead: () => void;
  /** Split the main-track clip under a timeline time (right-click "Split here"). */
  splitAt: (t: number) => void;
  deleteSelected: () => void;
  /** Open comments with a time, marked on the ruler. */
  commentMarks: ReviewComment[];
  onShowComment: (c: ReviewComment) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(40); // px per second
  const guideLines = useMemo(() => visibleGuides(guides, zoom), [guides, zoom]);
  const [mainH, setMainH] = useStoredSize(TRACK_H);
  const wideHead = useMinWidth(640);
  const headW = wideHead ? HEAD_W.wide : HEAD_W.narrow;
  const rowH = rowHeight(mainH);
  // The visible width of the track area. The ruler and every row reach at
  // least this far, so a short or empty project does not stop mid-screen.
  const [viewW, setViewW] = useState(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = Math.max(300, (total || 10) * zoom + 60, viewW - headW);
  const [moving, setMoving] = useState<{ i: number; start: number } | null>(null);
  // Timeline seconds under the last right-click, for "Split here".
  const menuAt = useRef(0);


  const timeAt = (clientX: number) => {
    const el = scrollRef.current!;
    const rect = el.getBoundingClientRect();
    return nearBeat(Math.max(0, (clientX - rect.left - headW + el.scrollLeft) / zoom), beats, Math.min(0.075, SNAP_PX / zoom));
  };

  const scrub = (e: React.PointerEvent) => {
    setPlaying(false);
    seek(timeAt(e.clientX));
    const auto = edgeScroll(scrollRef.current!, headW, (x) => seek(timeAt(x)));
    const move = (ev: PointerEvent) => {
      seek(timeAt(ev.clientX));
      auto.move(ev.clientX);
    };
    const up = () => {
      auto.stop();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const moveClip = (i: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSel({ area: "main", i });
    const target = e.currentTarget as HTMLElement;
    const scroller = scrollRef.current!;
    const startX = e.clientX, scroll0 = scroller.scrollLeft;
    const start = segments[i].start;
    let desired = start, dragged = false;
    const apply = (x: number) => {
      const px = x - startX + scroller.scrollLeft - scroll0;
      if (!dragged && Math.abs(px) < 4) return;
      dragged = true;
      desired = nearBeat(Math.max(0, start + px / zoom), beats, Math.min(0.075, SNAP_PX / zoom));
      const placement = moveMain(edl.main.elements, segments, i, desired, edl.output.fps, SNAP_PX / zoom);
      const preview = mainSegments({ ...edl, main: { elements: placement.clips } }, srcDur);
      setMoving({ i, start: preview[placement.index].start });
    };
    const auto = edgeScroll(scroller, headW, apply);
    const move = (ev: PointerEvent) => { apply(ev.clientX); if (dragged) auto.move(ev.clientX); };
    const end = (ev: PointerEvent) => {
      auto.stop();
      if (dragged && ev.type === "pointerup") {
        update(d => {
          const index = d.main.elements.findIndex(el => el.id === segments[i].el.id);
          if (index < 0) return;
          const placement = moveMain(d.main.elements, mainSegments(d, srcDur), index, desired, d.output.fps, SNAP_PX / zoom);
          d.main.elements = placement.clips;
          setSel({ area: "main", i: placement.index });
        });
      }
      setMoving(null);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      target.removeEventListener("lostpointercapture", end);
    };
    target.setPointerCapture(e.pointerId);
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
    target.addEventListener("lostpointercapture", end);
  };

  // Trim handles (main clips): pointer drag on the left/right 8px.
  const trimDrag = (i: number, side: "l" | "r") => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setSel({ area: "main", i });
    const startX = e.clientX;
    const scroller = scrollRef.current!;
    const scroll0 = scroller.scrollLeft;
    const el = edl.main.elements[i];
    const orig = structuredClone(el);
    const src = el.type === "video" ? srcDur(el.src) : undefined;
    // The dragged edge, in seconds of the video, snaps to its highlights' ins
    // and outs and lets go when carried on (shared/highlight-marks.ts).
    const ranges = el.type === "video" ? (resolveAsset(el.src)?.highlights ?? []) : [];
    const ov = orig as MainVideo;
    const edge0 =
      side === "l"
        ? (ov.trimStart ?? 0)
        : ov.duration !== undefined
          ? (ov.trimStart ?? 0) + ov.duration
          : (src ?? 0) - (ov.trimEnd ?? 0);
    const snap = trimSnapper(ranges, edge0, { minZone: SNAP_PX / zoom, maxZone: 2, detent: SNAP_PX / zoom });
    // Where the trimmed edge now sits on the timeline: the clip's end for the
    // right handle, its start for the left (where the new in-point now plays).
    let cut: number | null = null;
    let changed = false;
    // Seconds dragged: the pointer's travel plus however far the timeline scrolled under it.
    const apply = (clientX: number) => {
      let ds = (clientX - startX + scroller.scrollLeft - scroll0) / zoom;
      const { start, dur } = segments[i];
      const edge = side === "l" ? start : start + dur;
      const beat = nearBeat(edge + ds, beats, Math.min(0.075, SNAP_PX / zoom));
      if (beats.includes(beat)) ds = beat - edge;
      else if (ranges.length) ds = snap(edge0 + ds) - edge0;
      if (side === "l" && orig.duration === undefined && src === undefined) return;
      update((d) => {
        const t = d.main.elements[i];
        if (!t || t.id !== orig.id) return;
        if (side === "l") {
          const fps = edl.output.fps;
          const gap = Math.round((orig.gapBefore ?? 0) * fps);
          const sourceRoom = orig.type === "video" ? Math.floor((orig.trimStart ?? 0) * fps + 1e-8) : gap;
          const canShorten = Math.max(0, Math.round(dur * fps) - Math.ceil(0.2 * fps));
          const frames = Math.min(canShorten,
            Math.max(-Math.min(gap, sourceRoom), Math.round(ds * fps)));
          const shift = frames / fps;
          if (gap + frames) t.gapBefore = (gap + frames) / fps;
          else delete t.gapBefore;
          if (t.type === "video" && orig.type === "video") t.trimStart = Math.max(0, (orig.trimStart ?? 0) + shift);
          if (orig.duration !== undefined) t.duration = orig.duration - shift;
        } else if (orig.duration !== undefined) {
          t.duration = Math.max(0.2, Math.round((orig.duration + ds) * 100) / 100);
        } else if (src !== undefined && orig.type === "video" && t.type === "video") {
          const end = Math.max(0, Math.min((orig.trimEnd ?? 0) - ds, src - (orig.trimStart ?? 0) - 0.2));
          t.trimEnd = Math.round(end * 100) / 100;
        }
        const seg = mainSegments(d, srcDur)[i];
        if (seg) cut = side === "r" ? seg.start + seg.dur : seg.start;
      }, changed);
      changed = true;
    };
    const auto = edgeScroll(scroller, headW, apply);
    const move = (ev: PointerEvent) => {
      apply(ev.clientX);
      auto.move(ev.clientX);
    };
    const up = () => {
      auto.stop();
      // Ready to hear the new cut: play starts a few seconds before it.
      if (cut !== null) {
        setPlaying(false);
        seek(Math.max(0, cut - LISTEN_BEFORE_CUT));
      }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // Move/resize for floating elements (overlays + audio).
  const floatDrag = (area: "ovl" | "aud", ti: number, i: number, mode: "move" | "resize") => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setSel({ area, ti, i } as Sel);
    const startX = e.clientX;
    const scroller = scrollRef.current!;
    const scroll0 = scroller.scrollLeft;
    const get = (d: Edl) => (area === "ovl" ? d.overlays![ti].elements[i] : d.audio![ti].elements[i]);
    const orig = structuredClone(area === "ovl" ? edl.overlays![ti].elements[i] : edl.audio![ti].elements[i]) as {
      startTime: number;
      duration?: number;
    };
    const apply = (clientX: number) => {
      const ds = (clientX - startX + scroller.scrollLeft - scroll0) / zoom;
      update((d) => {
        const t = get(d) as { startTime: number; duration?: number };
        if (mode === "move") t.startTime = Math.max(0, Math.round((orig.startTime + ds) * 100) / 100);
        else t.duration = Math.max(0.2, Math.round(((orig.duration ?? 1) + ds) * 100) / 100);
      }, true);
    };
    const auto = edgeScroll(scroller, headW, apply);
    const move = (ev: PointerEvent) => {
      apply(ev.clientX);
      auto.move(ev.clientX);
    };
    const up = () => {
      auto.stop();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const ticks = useMemo(() => {
    const stepOptions = [0.5, 1, 2, 5, 10, 30, 60];
    const step = stepOptions.find((s) => s * zoom >= 42) ?? 60;
    const out: number[] = [];
    for (let t = 0; t <= width / zoom; t += step) out.push(Math.round(t * 100) / 100);
    return out;
  }, [zoom, width]);

  return (
    <div className={`${pane === "canvas" ? "flex" : "hidden"} lg:flex h-64 shrink-0 border-t border-border bg-surface flex-col`}>
      {/* toolbar */}
      <div className="flex items-center gap-2 px-3 h-10 border-b border-border shrink-0">
        <button
          onClick={() => setPlaying(!playing)}
          className={btnIcon}
          aria-label={playing ? "Pause" : "Play"}
          title="Play / pause (space)"
        >
          {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
        </button>
        <span className="text-data tabular-nums whitespace-nowrap">
          <span className="text-foreground">{fmtTime(playhead)}</span>
          <span className="text-faint"> / {fmtTime(total)}</span>
        </span>
        <div className="w-px h-5 bg-border mx-1" />
        <button onClick={splitAtPlayhead} className={btnIcon} aria-label="Split at playhead" title="Split at playhead (Cmd+B)">
          <Scissors className="w-4 h-4" />
        </button>
        {beatControls}
        <button onClick={deleteSelected} disabled={!sel} className={btnIcon} aria-label="Delete selected" title="Delete selected">
          <Trash2 className="w-4 h-4" />
        </button>
        <div className="flex-1" />
        {/* A phone keeps the default height: the bar has room for one slider. */}
        <MoveVertical className="hidden sm:block w-3.5 h-3.5 text-muted shrink-0" aria-hidden />
        <input
          type="range"
          min={TRACK_H.min}
          max={TRACK_H.max}
          value={mainH}
          onChange={(e) => setMainH(Number(e.target.value))}
          onDoubleClick={() => setMainH(TRACK_H.initial)}
          className="hidden sm:block w-20 accent-foreground"
          aria-label="Track height"
          title="Track height"
        />
        <MoveHorizontal className="hidden sm:block w-3.5 h-3.5 text-muted shrink-0 ml-2" aria-hidden />
        <input
          type="range"
          min={10}
          max={160}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="w-32 accent-foreground"
          aria-label="Timeline zoom"
          title="Zoom"
        />
      </div>

      {/* tracks */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-auto relative"
        // A click on the empty timeline (a lane with nothing under the
        // pointer, or the space below the tracks) lets go of the selection.
        // Clips and the ruler handle their own presses.
        onPointerDown={(e) => {
          const t = e.target as HTMLElement;
          if (t === e.currentTarget || t.dataset.empty !== undefined) setSel(null);
        }}
      >
        <div style={{ width: width + headW }} className="relative bg-surface-sunken/50" data-empty>
          {/* ruler */}
          <div className="sticky top-0 z-20 flex bg-surface" style={{ height: RULER_H }}>
            <div style={{ width: headW }} className="shrink-0 border-r border-b border-border bg-surface" />
            <div className="relative flex-1 border-b border-border cursor-ew-resize select-none" onPointerDown={scrub}>
              {ticks.map((t) => (
                <div key={t} className="absolute top-0 h-full border-l border-border text-fine text-faint pl-1 pt-0.5 tabular-nums" style={{ left: t * zoom }}>
                  {t % 1 === 0 ? fmtTime(t) : ""}
                </div>
              ))}
              {commentMarks.map((c) => (
                <button
                  key={c.id}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onShowComment(c)}
                  title={`${c.author}: ${c.body}`}
                  aria-label={`Comment from ${c.author} at ${fmtClock(c.at ?? 0)}`}
                  className="group absolute top-0 bottom-0 -ml-2 w-4 flex items-end justify-center pb-px"
                  style={{ left: (c.at ?? 0) * zoom }}
                >
                  <span className="w-2 h-2 rounded-full bg-ring ring-2 ring-surface group-hover:scale-125 transition-transform" />
                </button>
              ))}
            </div>
          </div>

          {/* Guides sit on the lane background. Clip faces and controls paint above them. */}
          <div aria-hidden="true" data-music-grid className="absolute bottom-0 right-0 pointer-events-none overflow-hidden" style={{ top: RULER_H, left: headW }}>
            {guideLines.map(g => <span key={g.time} data-music-guide={g.kind} className="absolute inset-y-0 border-track-audio" style={{
              left: g.time * zoom, borderLeftWidth: g.kind === "section" ? 3 : 1,
              borderLeftStyle: g.kind === "beat" ? "dashed" : "solid",
              opacity: g.kind === "beat" ? 0.55 : g.kind === "downbeat" ? 0.8 : 1,
            }} />)}
          </div>
          {/* main track */}
          <TrackRow label="Video" icon={<Film className="w-3.5 h-3.5" />} wide={wideHead} height={mainH} group>
            {segments.map((seg) => {
              const a = resolveAsset(seg.el.src);
              const selected = sel?.area === "main" && sel.i === seg.i;
              // A gap between clips, taken from the right edge so the ruler
              // stays exact. Without it the two halves of a split fused into
              // one strip; each piece should read as its own video.
              const w = Math.max(8, seg.dur * zoom - CLIP_GAP);
              // The part of its video the clip plays, and whether that is
              // exactly one of the video's highlights (to a frame).
              const from = seg.el.type === "video" ? ((seg.el as MainVideo).trimStart ?? 0) : 0;
              // The frames shown: a rendered 360 clip's come from its render.
              const shown = played.main.elements[seg.i] ?? seg.el;
              const stripAsset = shown === seg.el ? a : resolveAsset(shown.src);
              const stripFrom = shown.type === "video" ? ((shown as MainVideo).trimStart ?? 0) : 0;
              const marks = seg.el.type === "video" ? (a?.highlights ?? []) : [];
              const onHighlight = isHighlight(marks, from, from + seg.dur, 1 / edl.output.fps);
              return (
                <ContextMenu key={seg.el.id}>
                <ContextMenuTrigger asChild>
                <div
                  data-main-clip={seg.el.id}
                  onDragStart={e => e.preventDefault()}
                  onContextMenu={(e) => {
                    // Where the right-click landed, in timeline seconds.
                    const box = e.currentTarget.getBoundingClientRect();
                    menuAt.current = seg.start + (e.clientX - box.left) / zoom;
                    setSel({ area: "main", i: seg.i });
                  }}
                  onPointerDown={moveClip(seg.i)}
                  className={`absolute top-1 bottom-1 rounded-xs overflow-hidden bg-black cursor-grab touch-none select-none ${
                    selected && !onHighlight ? "ring-2 ring-foreground" : "shadow-edge"
                  }`}
                  style={{ left: (moving?.i === seg.i ? moving.start : seg.start) * zoom, width: w, zIndex: moving?.i === seg.i ? 11 : undefined }}
                  title={onHighlight ? `${a?.name}, cut to a highlight` : a?.name}
                >
                  {seg.el.type === "video" && stripAsset && seg.dur > 0 ? (
                    stripAsset.media_uid ? (
                      <FrameStrip
                        asset={stripAsset}
                        from={stripFrom}
                        to={stripFrom + seg.dur}
                        zoom={zoom}
                        height={mainH - 8}
                        end={srcDur(shown.src)}
                        aim={aim360(shown)}
                        portrait={edl.output.height > edl.output.width}
                      />
                    ) : (
                      <FilmStrip
                        url={assetUrl(stripAsset)}
                        from={stripFrom}
                        to={stripFrom + seg.dur}
                        zoom={zoom}
                        end={srcDur(shown.src)}
                        width={Math.round(w)}
                        height={mainH - 8}
                      />
                    )
                  ) : a ? (
                    <img src={assetUrl(a)} className="w-full h-full object-cover" />
                  ) : null}
                  <FadeRamps fadeIn={seg.el.fadeIn} fadeOut={seg.el.fadeOut} heard={seg.dur} zoom={zoom} height={mainH - 8} />
                  {/* Cut to a highlight, its mark gives way to a spark at its foot,
                      and selected, its border is the highlight's blues. */}
                  {onHighlight ? (
                    <>
                      {selected && <span aria-hidden className="highlight-frame pointer-events-none absolute inset-0 z-10 rounded-xs" />}
                      <span aria-hidden className="highlight-fill pointer-events-none absolute right-1 bottom-1 grid place-items-center w-4 h-4 rounded-full">
                        <Sparkles className="w-2.5 h-2.5 text-white" />
                      </span>
                    </>
                  ) : (
                    <HighlightMarks ranges={marks} from={from} to={from + seg.dur} />
                  )}
                  {/* Clear of the cut's mark, which sits half over a clip's start. */}
                  <div className={`absolute ${seg.i > 0 ? "left-3" : "left-1"} bottom-0.5 text-fine text-on-accent/90 drop-shadow truncate max-w-[90%] tabular-nums`}>
                    {a?.name} · {seg.dur.toFixed(1)}s
                  </div>
                  {clip360.has(seg.i) && (
                    <div
                      role="status"
                      className={`absolute ${seg.i > 0 ? "left-3" : "left-1"} top-0.5 max-w-[90%] truncate rounded-xs bg-black/60 px-1 text-fine text-on-accent tabular-nums`}
                    >
                      {clip360.get(seg.i)}
                    </div>
                  )}
                  <div data-trim="left" onPointerDown={trimDrag(seg.i, "l")} className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/30" />
                  <div onPointerDown={trimDrag(seg.i, "r")} className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/30" />
                </div>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem onSelect={() => splitAt(menuAt.current)}>
                    <Scissors className="w-4 h-4" /> Split here
                  </ContextMenuItem>
                  <ContextMenuItem
                    danger
                    onSelect={() => {
                      update((d) => {
                        d.main.elements.splice(seg.i, 1);
                      });
                      setSel(null);
                    }}
                  >
                    <Trash2 className="w-4 h-4" /> Delete clip
                  </ContextMenuItem>
                </ContextMenuContent>
                </ContextMenu>
              );
            })}
            {/* The transition button sits inside the incoming clip, clear of the trim handle. A transition
                also tints the stretch it plays, half each side of the cut, without
                taking the pointer from the clips' trim handles under it. */}
            {segments.slice(1).filter(seg => !Math.round((seg.el.gapBefore ?? 0) * edl.output.fps)).map((seg) => {
              const t = seg.el.transition;
              const span = seg.before + seg.after;
              const chosen = sel?.area === "cut" && sel.i === seg.i;
              const at = seg.start * zoom + 8;
              return (
                <div key={`cut-${seg.el.id}`}>
                  {t && span > 0 && (
                    <div
                      className="absolute z-[4] top-1 bottom-1 rounded-xs bg-white/15 ring-1 ring-inset ring-white/60 pointer-events-none"
                      style={{ left: (seg.start - seg.before) * zoom, width: span * zoom }}
                    />
                  )}
                  <button
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      if (!t) update((d) => void (d.main.elements[seg.i].transition = { type: "dissolve", duration: DEFAULT_TRANSITION_SECONDS }));
                      setSel({ area: "cut", i: seg.i });
                    }}
                    className={`absolute z-[6] top-1/2 grid place-items-center w-5 h-5 rounded-xs bg-surface shadow-raised ${
                      t ? "text-foreground" : "text-muted opacity-0 group-hover/track:opacity-100 focus-visible:opacity-100"
                    } ${chosen ? "ring-2 ring-foreground opacity-100" : ""}`}
                    style={{ left: at, transform: "translateY(-50%)" }}
                    title={t ? `${transitionName(t.type)}, ${span.toFixed(1)}s` : "Add transition"}
                    aria-label={t ? `${transitionName(t.type)} between clips ${seg.i} and ${seg.i + 1}` : `Add a transition between clips ${seg.i} and ${seg.i + 1}`}
                  >
                    <TransitionIcon type={t?.type} className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </TrackRow>

          {/* overlay tracks */}
          {(edl.overlays ?? []).map((track, ti) => (
            <TrackRow
              key={track.id}
              label={`Overlay ${ti + 1}`}
              icon={<Layers className="w-3 h-3" />}
              number={ti + 1}
              wide={wideHead}
              height={rowH}
              action={
                <button
                  onClick={() => update((d) => (d.overlays![ti].hidden = !d.overlays![ti].hidden))}
                  className="text-muted hover:text-foreground"
                  title={track.hidden ? "Show" : "Hide"}
                >
                  {track.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              }
            >
              {track.elements.map((el, i) => {
                const selected = sel?.area === "ovl" && sel.ti === ti && sel.i === i;
                return (
                  <div
                    key={el.id}
                    onPointerDown={floatDrag("ovl", ti, i, "move")}
                    className={`absolute top-1 bottom-1 rounded-xs px-1.5 text-fine flex items-center gap-1 truncate cursor-grab ${
                      selected ? "ring-2 ring-foreground" : ""
                    } ${el.type === "text" ? "bg-track-text-tint text-track-text" : "bg-track-image-tint text-track-image"} ${track.hidden ? "after:absolute after:inset-0 after:bg-surface/60 after:pointer-events-none" : ""}`}
                    style={{ left: el.startTime * zoom, width: Math.max(14, el.duration * zoom) }}
                  >
                    <FadeRamps fadeIn={el.fadeIn} fadeOut={el.fadeOut} heard={heardFor(el.startTime, el.duration, total)} zoom={zoom} height={rowH - 8} />
                    {/* relative: above the ramps, which are positioned */}
                    {el.type === "text" ? <TypeIcon className="relative w-3 h-3 shrink-0" /> : <ImageIcon className="relative w-3 h-3 shrink-0" />}
                    <span className="relative truncate">{el.type === "text" ? (el as OverlayText).text : resolveAsset((el as OverlayMedia).src)?.name}</span>
                    <div onPointerDown={floatDrag("ovl", ti, i, "resize")} className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize" />
                  </div>
                );
              })}
            </TrackRow>
          ))}

          {/* audio tracks */}
          {(edl.audio ?? []).map((track, ti) => (
            <TrackRow
              key={track.id}
              label={`Audio ${ti + 1}`}
              icon={<Music className="w-3 h-3" />}
              number={ti + 1}
              wide={wideHead}
              height={rowH}
              action={
                <button
                  onClick={() => update((d) => (d.audio![ti].muted = !d.audio![ti].muted))}
                  className="text-muted hover:text-foreground"
                  title={track.muted ? "Unmute" : "Mute"}
                >
                  {track.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
              }
            >
              {track.elements.map((el, i) => {
                const selected = sel?.area === "aud" && sel.ti === ti && sel.i === i;
                const a = resolveAsset(el.src);
                const dur = el.duration ?? Math.max(0.5, (durCache.get(el.src) ?? 3) - (el.trimStart ?? 0) - (el.trimEnd ?? 0));
                const w = Math.max(14, dur * zoom);
                return (
                  <div
                    key={el.id}
                    onPointerDown={floatDrag("aud", ti, i, "move")}
                    className={`absolute top-1 bottom-1 rounded-xs overflow-hidden bg-track-audio cursor-grab ${
                      selected ? "ring-2 ring-foreground" : ""
                    } ${track.muted ? "after:absolute after:inset-0 after:bg-surface/60 after:pointer-events-none" : ""}`}
                    style={{ left: el.startTime * zoom, width: w }}
                    title={a?.name}
                  >
                    {/* Not for footage on the media service: the waveform reads its whole file, which runs to gigabytes. */}
                    {a && !a.media_uid && <Waveform url={assetUrl(a)} width={Math.round(w)} height={rowH - 8} />}
                    <FadeRamps fadeIn={el.fadeIn} fadeOut={el.fadeOut} heard={heardFor(el.startTime, dur, total)} zoom={zoom} height={rowH - 8} />
                    <div onPointerDown={floatDrag("aud", ti, i, "resize")} className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize" />
                  </div>
                );
              })}
            </TrackRow>
          ))}

          {/* playhead */}
          <div className="absolute top-0 bottom-0 z-30 pointer-events-none" style={{ left: headW + playhead * zoom }}>
            <div className="w-px h-full bg-foreground" />
            <div className="absolute -top-0 -left-[5px] w-[11px] h-3 bg-foreground rounded-b-xs" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The fade ramps on a clip: the part a fade takes away is dimmed under a sloped edge. */
function FadeRamps({ fadeIn, fadeOut, heard, zoom, height }: { fadeIn?: number; fadeOut?: number; heard: number; zoom: number; height: number }) {
  const fin = Math.min(fadeIn ?? 0, heard) * zoom;
  const fout = Math.min(fadeOut ?? 0, heard) * zoom;
  if (fin <= 0 && fout <= 0) return null;
  const end = heard * zoom;
  return (
    <svg className="absolute inset-0 pointer-events-none" width={end} height={height} aria-hidden>
      {fin > 0 && <polygon points={`0,0 ${fin},0 0,${height}`} className="fill-surface/60" />}
      {fin > 0 && <line x1={0} y1={height} x2={fin} y2={0} className="stroke-surface" strokeWidth={1} />}
      {fout > 0 && <polygon points={`${end - fout},0 ${end},0 ${end},${height}`} className="fill-surface/60" />}
      {fout > 0 && <line x1={end - fout} y1={0} x2={end} y2={height} className="stroke-surface" strokeWidth={1} />}
    </svg>
  );
}

function TrackRow({
  label,
  icon,
  number,
  wide,
  height,
  action,
  group = false,
  children,
}: {
  label: string;
  /** On a phone the name gives way to this icon, and the track's number if it has one. */
  icon: React.ReactNode;
  number?: number;
  wide: boolean;
  height: number;
  action?: React.ReactNode;
  /** Lets marks inside show on hover of the whole track (`group-hover/track:`). */
  group?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex" style={{ height }}>
      {wide ? (
        <div style={{ width: HEAD_W.wide }} className="shrink-0 border-r border-b border-border px-2 flex items-center justify-between bg-surface sticky left-0 z-[15]">
          <span className="text-fine text-muted truncate">{label}</span>
          {action}
        </div>
      ) : (
        <div
          style={{ width: HEAD_W.narrow }}
          title={label}
          className="shrink-0 border-r border-b border-border flex flex-col items-center justify-center gap-0.5 bg-surface sticky left-0 z-[15] text-muted"
        >
          <span className="sr-only">{label}</span>
          <span aria-hidden className="flex items-center gap-px text-fine tabular-nums">
            {icon}
            {number}
          </span>
          {action}
        </div>
      )}
      <div className={`relative flex-1 border-b border-border ${group ? "group/track" : ""}`} data-empty>
        {children}
      </div>
    </div>
  );
}
