// EDL (edit decision list) — the document behind footage edit projects.
//
// Shape: one main track (clips laid end-to-end in array order — the sequence
// IS the order; a clip's transition sits on the cut into it), overlay tracks that composite on top (startTime-positioned),
// and audio tracks that mix under the cut. Times are plain seconds; positions
// and sizes are fractions of the canvas.
//
// This mirrors the managed edit service's contract, with one addition: media
// from this app's library is referenced as "asset:<asset-id>" and resolved to
// a staged source at export time. Drafts are allowed (an empty main track is
// valid here) — the full rules apply when exporting.
//
// Validation errors carry a JSON-pointer `path` into the document, so an
// editing loop can locate exactly what to fix.

import { z } from "zod";
import { MAX_FADE_SECONDS } from "../shared/fade";
import { MAX_TRANSITION_SECONDS, TRANSITION_TYPES } from "../shared/transition";
import { parseRatio, sameShape } from "../shared/format";
import { MAX_FORMATS } from "../shared/formats";
import { pathProblem } from "../shared/path360";
import { CAPTION_FONTS, CAPTION_HIGHLIGHTS, CAPTION_PRESET_IDS, CAPTION_SHADOWS, CAPTION_WEIGHTS } from "../shared/caption-presets";

export const MAX_ELEMENTS = 100;
export const MAX_SOURCES = 20;
/** An hour: what the render service accepts for a background export. */
export const MAX_OUTPUT_SECONDS = 3600;
export const MAX_TEXT_CHARS = 500;
export const MAX_TRACKS = 10;
export const MAX_STROKE_PX = 80; // a fifth of the largest fontSize; drawn at most a fifth of its own (shared/outline.ts)

const hexColor = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "expected #RGB, #RRGGBB or #RRGGBBAA");

const opaqueColor = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "expected #RGB or #RRGGBB");

// "asset:<id>" (this app's media library), staged "file:…", https URL, or an
// inline data: URI. Library assets are the normal case.
const src = z
  .string()
  .min(1)
  .refine(
    (s) =>
      s.startsWith("asset:") ||
      s.startsWith("file:stage/") ||
      s.startsWith("https://") ||
      s.startsWith("data:"),
    "src must be asset:<id>, file:stage/…, https://… or data:…;base64,…",
  );

const id = z.string().min(1).max(120);
const seconds = z.number().finite().min(0);

const clipBase = {
  id,
  src,
  /** Seconds trimmed off the source's head / tail. */
  trimStart: seconds.optional(),
  trimEnd: seconds.optional(),
};

const fit = z.enum(["contain", "cover"]);

/** Which part of a filled (cover) frame is kept, as CSS object-position: 0
 *  keeps the left/top edge, 1 the right/bottom. Ignored on contain. */
const anchor = z
  .object({ x: z.number().finite().min(0).max(1), y: z.number().finite().min(0).max(1) })
  .strict();

/** A region of the SOURCE frame, in shares of its width and height, cut out
 *  before the clip is fitted or filled (shared/crop.ts). */
const crop = z
  .object({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
    width: z.number().finite().min(0.01).max(1),
    height: z.number().finite().min(0.01).max(1),
  })
  .strict()
  .refine((c) => c.x + c.width <= 1.0001 && c.y + c.height <= 1.0001, "crop must stay inside the frame");

/** How a main-track clip comes in from the one before it: centred on the cut
 *  for `duration`, shortened to fit when the clips are too short, moving no
 *  clip (shared/transition.ts). The first clip has nothing to come in from;
 *  the export leaves it off. */
const transition = z
  .object({
    type: z.enum(TRANSITION_TYPES),
    duration: seconds.min(0.05).max(MAX_TRANSITION_SECONDS),
  })
  .strict();

/** A colour adjustment, each field -1..1 (0 leaves the picture alone). The
 *  maths is in shared/adjust.ts, the same as the edit service renders. */
const adjust = z
  .object({
    brightness: z.number().finite().min(-1).max(1).optional(),
    contrast: z.number().finite().min(-1).max(1).optional(),
    saturation: z.number().finite().min(-1).max(1).optional(),
    temperature: z.number().finite().min(-1).max(1).optional(),
  })
  .strict();

/** Another format's shape, named by its ratio: "9:16" (shared/formats.ts). */
const formatId = z.string().regex(/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/, "a format is named by its ratio, such as 9:16");

const split = z.object({ top: crop, bottom: crop }).strict();

/** How a main clip sits in another format's frame. Absent: its whole shot. */
const framing = (withSplit: boolean) =>
  z
    .record(
      formatId,
      z
        .object({
          fit: fit.optional(),
          anchor: anchor.optional(),
          crop: crop.optional(),
          ...(withSplit ? { split: split.optional() } : {}),
        })
        .strict(),
    )
    .optional();

const share = z.number().finite().min(0).max(1);

const mainVideo = z
  .object({
    ...clipBase,
    type: z.literal("video"),
    gapBefore: seconds.max(MAX_OUTPUT_SECONDS).optional(),
    /** Play this many seconds from trimStart (instead of trimming the tail) —
     *  "10s starting at 0:32" without knowing the source's length. Wins over
     *  trimEnd when both are set. */
    duration: seconds.min(0.05).max(MAX_OUTPUT_SECONDS).optional(),
    /** Mix this clip's own audio into the output. Default true. */
    sourceAudio: z.boolean().optional(),
    volume: z.number().finite().min(0).max(2).optional(),
    fit: fit.optional(),
    anchor: anchor.optional(),
    crop: crop.optional(),
    adjust: adjust.optional(),
    /** Two views of the source stacked top and bottom, each filling its half. */
    split: split.optional(),
    framing: framing(true),
    /** Seconds to fade up from black, and down to black before the clip
     *  ends; a video clip's own sound fades with it. shared/fade.ts */
    fadeIn: seconds.max(MAX_FADE_SECONDS).optional(),
    fadeOut: seconds.max(MAX_FADE_SECONDS).optional(),
    transition: transition.optional(),
    /** A clip of a 360 preview names its render from the camera original,
     *  which plays and exports in its place once done (shared/render360.ts). */
    render360: z.object({ id: z.string().min(1).max(64) }).strict().optional(),
    /** Where the editor aims a clip of a 360 preview, in degrees: what it shows
     *  and what a render of it frames (src/shared/camera360.ts). */
    view360: z
      .object({
        yaw: z.number().finite().min(-180).max(180),
        pitch: z.number().finite().min(-90).max(90),
        roll: z.number().finite().min(-180).max(180),
        fov: z.number().finite().min(30).max(150),
      })
      .strict()
      .optional(),
    /** Where its view looks over time when the editor follows someone
     *  through it: yaw, pitch and roll at times of the preview
     *  (src/shared/path360.ts). The aim keeps its zoom. */
    path360: z
      .array(z.object({ t: z.number(), yaw: z.number(), pitch: z.number(), roll: z.number() }).strict())
      .superRefine((points, ctx) => {
        const problem = pathProblem(points);
        if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
      })
      .optional(),
  })
  .strict();

const mainImage = z
  .object({
    ...clipBase,
    type: z.literal("image"),
    gapBefore: seconds.max(MAX_OUTPUT_SECONDS).optional(),
    duration: seconds.min(0.05).max(MAX_OUTPUT_SECONDS),
    fit: fit.optional(),
    anchor: anchor.optional(),
    crop: crop.optional(),
    adjust: adjust.optional(),
    framing: framing(false),
    /** Seconds to fade up from black, and down to black before the clip
     *  ends; a video clip's own sound fades with it. shared/fade.ts */
    fadeIn: seconds.max(MAX_FADE_SECONDS).optional(),
    fadeOut: seconds.max(MAX_FADE_SECONDS).optional(),
    transition: transition.optional(),
  })
  .strict();

const overlayBase = {
  id,
  /** Seconds on the OUTPUT timeline. */
  startTime: seconds,
  duration: seconds.min(0.05).max(MAX_OUTPUT_SECONDS),
  /** Position in fractions of the canvas (0..1, top-left anchored). */
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  opacity: z.number().finite().min(0).max(1).optional(),
  /** Seconds to fade in from transparent, and out to transparent where the
   *  element is last seen (its end, or the cut's end if it runs past). */
  fadeIn: seconds.max(MAX_FADE_SECONDS).optional(),
  fadeOut: seconds.max(MAX_FADE_SECONDS).optional(),
};

const overlayMedia = z
  .object({
    ...overlayBase,
    ...clipBase,
    type: z.enum(["video", "image"]),
    /** Fraction of canvas width; height keeps the (cropped) source aspect. */
    width: z.number().finite().min(0.01).max(1),
    crop: crop.optional(),
    adjust: adjust.optional(),
    /** Where it sits in another format's frame. Absent: where the format change put it. */
    placement: z
      .record(formatId, z.object({ x: share, y: share, width: z.number().finite().min(0.01).max(1).optional() }).strict())
      .optional(),
    /** A graphic made in OpenMotion: the app (its id in the workspace) and the
     *  composition, so "Edit in OpenMotion" reopens it. Never exported. */
    motion: z
      .object({ app: z.string().min(1).max(64), composition: z.string().regex(/^[0-9a-f-]{36}$/i) })
      .strict()
      .optional(),
  })
  .strict();

const overlayText = z
  .object({
    ...overlayBase,
    type: z.literal("text"),
    text: z.string().min(1).max(MAX_TEXT_CHARS),
    fontFamily: z.enum(["sans", "serif", "mono"]).optional(),
    fontSize: z.number().int().min(8).max(400),
    color: hexColor.optional(),
    /** Optional boxed background behind the text, e.g. "#00000080". */
    background: hexColor.optional(),
    /** Optional outline around the letters, `width` px at output resolution.
     *  Drawn at most a fifth of `fontSize` wide (`drawnStroke`), so shrinking
     *  the text never makes the document invalid. Opaque only: the preview
     *  draws it from overlapping copies, which would darken a translucent
     *  colour where they meet. */
    stroke: z
      .object({ color: opaqueColor, width: z.number().int().min(1).max(MAX_STROKE_PX) })
      .strict()
      .optional(),
    align: z.enum(["left", "center", "right"]).optional(),
    /** Where it sits, and how big, in another format's frame. Absent: where the format change put it. */
    placement: z
      .record(formatId, z.object({ x: share, y: share, fontSize: z.number().int().min(8).max(400).optional() }).strict())
      .optional(),
  })
  .strict();

const overlayTrack = z
  .object({
    id,
    hidden: z.boolean().optional(),
    elements: z.array(z.discriminatedUnion("type", [overlayMedia, overlayText])),
  })
  .strict();

const audioElement = z
  .object({
    ...clipBase,
    type: z.literal("audio"),
    startTime: seconds,
    /** Default: source length minus trims. */
    duration: seconds.min(0.05).max(MAX_OUTPUT_SECONDS).optional(),
    volume: z.number().finite().min(0).max(2).optional(),
    /** Seconds to ramp up from silence, and down to silence where the clip is
     *  last heard (its end, or the cut's end if it runs past). shared/fade.ts */
    fadeIn: seconds.max(MAX_FADE_SECONDS).optional(),
    fadeOut: seconds.max(MAX_FADE_SECONDS).optional(),
  })
  .strict();

const audioTrack = z
  .object({
    id,
    muted: z.boolean().optional(),
    elements: z.array(audioElement),
  })
  .strict();

/**
 * Project captions: switched on once and styled once, with the words taken
 * from each clip's transcript. This app's own addition, like `asset:` sources:
 * the export expands it into ordinary text and removes it before the document
 * reaches the render service, whose contract stays as it is.
 */
const captionsSchema = z
  .object({
    enabled: z.boolean(),
    lang: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, "a language code such as en or it"),
    style: z
      .object({
        preset: z.enum(CAPTION_PRESET_IDS).optional(),
        fontFamily: z.enum(CAPTION_FONTS).optional(),
        fontWeight: z.enum(CAPTION_WEIGHTS).optional(),
        italic: z.boolean().optional(),
        uppercase: z.boolean().optional(),
        size: z.number().finite().min(0.02).max(0.2),
        position: z.enum(["bottom", "top"]),
        margin: z.number().finite().min(0).max(0.5),
        y: z.number().finite().min(0.05).max(0.95).optional(),
        background: z.boolean(),
        backgroundColor: hexColor.optional(),
        /** An outline around the letters. Absent on projects made before it existed. */
        outline: z.boolean().optional(),
        outlineColor: hexColor.optional(),
        shadow: z.enum(CAPTION_SHADOWS).optional(),
        shadowColor: hexColor.optional(),
        color: hexColor,
        highlight: z.enum(CAPTION_HIGHLIGHTS).optional(),
        highlightColors: z.array(hexColor).min(1).max(3).optional(),
        activeTextColor: hexColor.optional(),
        maxChars: z.number().int().min(8).max(80),
      })
      .strict(),
  })
  .strict();

export const edlSchema = z
  .object({
    version: z.literal(1),
    output: z
      .object({
        width: z.number().int().min(16).max(3840).refine((n) => n % 2 === 0, "must be even"),
        height: z.number().int().min(16).max(2160).refine((n) => n % 2 === 0, "must be even"),
        fps: z.union([z.literal(24), z.literal(30), z.literal(60)]),
        background: hexColor.optional(),
      })
      .strict(),
    /** More shapes of the same cut, besides `output` (shared/formats.ts). */
    formats: z
      .array(
        z
          .object({
            id: formatId,
            width: z.number().int().min(16).max(3840).refine((n) => n % 2 === 0, "must be even"),
            height: z.number().int().min(16).max(2160).refine((n) => n % 2 === 0, "must be even"),
          })
          .strict(),
      )
      .max(MAX_FORMATS)
      .optional(),
    // Drafts may be empty; export requires at least one main element.
    main: z.object({ elements: z.array(z.discriminatedUnion("type", [mainVideo, mainImage])) }).strict(),
    overlays: z.array(overlayTrack).max(MAX_TRACKS).optional(),
    audio: z.array(audioTrack).max(MAX_TRACKS).optional(),
    captions: captionsSchema.optional(),
  })
  .strict();

export type Edl = z.infer<typeof edlSchema>;

export interface EdlInvalid {
  error: "edl_invalid";
  detail: string;
  /** JSON pointer into the document, e.g. "/main/elements/3/trimStart". */
  path?: string;
}

export function validateEdl(input: unknown): { edl: Edl } | { invalid: EdlInvalid } {
  const parsed = edlSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      invalid: {
        error: "edl_invalid",
        detail: issue.message,
        path: "/" + issue.path.map(String).join("/"),
      },
    };
  }
  const edl = parsed.data;

  const all = allElements(edl);
  if (all.length > MAX_ELEMENTS) {
    return { invalid: { error: "edl_invalid", detail: `too many elements: ${all.length} (max ${MAX_ELEMENTS})` } };
  }
  const sources = new Set(all.map((e) => ("src" in e ? e.src : null)).filter(Boolean));
  if (sources.size > MAX_SOURCES) {
    return { invalid: { error: "edl_invalid", detail: `too many distinct sources: ${sources.size} (max ${MAX_SOURCES})` } };
  }
  const formatProblem = checkFormats(edl);
  if (formatProblem) return { invalid: { error: "edl_invalid", ...formatProblem } };
  const ids = new Set<string>();
  for (const el of all) {
    if (ids.has(el.id)) {
      return { invalid: { error: "edl_invalid", detail: `duplicate element id: ${el.id}` } };
    }
    ids.add(el.id);
  }
  return { edl };
}

/** Formats name their own shape, differ from each other and from the main one, and every framing names one. */
function checkFormats(edl: Edl): { detail: string; path: string } | null {
  const formats = edl.formats ?? [];
  for (const [i, f] of formats.entries()) {
    const r = parseRatio(f.id);
    if (!r || !sameShape(f, { width: r.w, height: r.h })) {
      return { detail: `format ${f.id} is ${f.width}x${f.height}, which is not that shape`, path: `/formats/${i}/id` };
    }
    if (sameShape(f, edl.output)) return { detail: `format ${f.id} is the main format's shape already`, path: `/formats/${i}` };
    if (formats.slice(0, i).some((g) => sameShape(f, g))) return { detail: `format ${f.id} is listed twice`, path: `/formats/${i}` };
  }
  const known = new Set(formats.map((f) => f.id));
  const unknown = (keys: string[] | undefined) => keys?.find((k) => !known.has(k));
  for (const [i, el] of edl.main.elements.entries()) {
    const k = unknown(el.framing && Object.keys(el.framing));
    if (k) return { detail: `framing for ${k}, which is not one of the project's formats`, path: `/main/elements/${i}/framing/${k}` };
  }
  for (const [t, track] of (edl.overlays ?? []).entries()) {
    for (const [i, el] of track.elements.entries()) {
      const k = unknown(el.placement && Object.keys(el.placement));
      if (k) return { detail: `placement for ${k}, which is not one of the project's formats`, path: `/overlays/${t}/elements/${i}/placement/${k}` };
    }
  }
  return null;
}

type AnyElement =
  | Edl["main"]["elements"][number]
  | NonNullable<Edl["overlays"]>[number]["elements"][number]
  | NonNullable<Edl["audio"]>[number]["elements"][number];

function allElements(edl: Edl): AnyElement[] {
  return [
    ...edl.main.elements,
    ...(edl.overlays ?? []).flatMap((t) => t.elements),
    ...(edl.audio ?? []).flatMap((t) => t.elements),
  ];
}

/** Distinct "asset:<id>" refs → the bare asset ids. */
export function collectAssetIds(edl: Edl): string[] {
  const ids = new Set<string>();
  for (const el of allElements(edl)) {
    if ("src" in el && el.src.startsWith("asset:")) ids.add(el.src.slice(6));
  }
  return [...ids];
}

/** Deep-copy the EDL with each "asset:<id>" src replaced via `resolve`. */
export function substituteAssetSrcs(edl: Edl, resolve: (assetId: string) => string): Edl {
  const out = structuredClone(edl);
  const swap = (el: { src?: string }) => {
    if (el.src?.startsWith("asset:")) el.src = resolve(el.src.slice(6));
  };
  out.main.elements.forEach(swap);
  (out.overlays ?? []).forEach((t) => t.elements.forEach((el) => swap(el as { src?: string })));
  (out.audio ?? []).forEach((t) => t.elements.forEach(swap));
  return out;
}

/** A fresh project's document: empty 1080p timeline, as the clips made from it are. */
export function starterEdl(): Edl {
  return {
    version: 1,
    output: { width: 1920, height: 1080, fps: 30, background: "#000000" },
    main: { elements: [] },
    overlays: [],
    audio: [],
  };
}
