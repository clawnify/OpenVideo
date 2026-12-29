// Project captions: one setting for the whole video, with the words coming
// from each clip's transcript.
//
// Text overlays are placed one by one. Captions are not: they are switched on
// for the project, styled once (from a curated preset or customized), and
// worked out from the transcripts every time they are shown or exported.
// Nothing is stored per caption, so trimming, splitting or reordering a clip
// moves its captions with the speech. The preview and the export both build
// captions here (including balanced line breaks and active-word timings), so
// the two agree.

import { captionChunks, timedWordsForChunk, type Cue, type TimedWord } from "./transcript";
import { blockHeight, fitTop } from "./textLayout";
import {
  CAPTION_FONT_META,
  findCaptionPreset,
  shadowMetrics,
  type CaptionFont,
  type CaptionHighlight,
  type CaptionPresetId,
  type CaptionShadowPreset,
  type CaptionWeight,
} from "./caption-presets";

export * from "./caption-presets";

export interface CaptionStyle {
  /** Selected preset id (absent on legacy projects, treated as "classic"). */
  preset?: CaptionPresetId;
  /** Font family (bundled web font in preview, baked static TTF in export). */
  fontFamily?: CaptionFont;
  fontWeight?: CaptionWeight;
  italic?: boolean;
  uppercase?: boolean;
  /**
   * Font size as a share of the frame's shorter side. A share of the height
   * made the same setting nearly twice as large on a vertical video as on a
   * wide one, where each line then held half the words and captions wrapped
   * to three lines.
   */
  size: number;
  position: "bottom" | "top";
  /** Distance from that edge, as a share of the frame's height (legacy; `y` takes precedence). */
  margin: number;
  /** Vertical anchor as a share of frame height (0.05 top .. 0.95 bottom). */
  y?: number;
  /** A box behind the whole line, for legibility on busy footage. */
  background: boolean;
  /** Custom box colour when `background` is true (default "#000000a6"). */
  backgroundColor?: string;
  /** An outline around the letters, the other way to keep them legible. */
  outline?: boolean;
  /** Custom outline colour (default "#000000"). */
  outlineColor?: string;
  /** Shadow or outer glow treatment. */
  shadow?: CaptionShadowPreset;
  /** Custom shadow or glow colour. */
  shadowColor?: string;
  color: string;
  /** Active-word highlight mode ("none" | "color" | "pill" | "pop"). */
  highlight?: CaptionHighlight;
  /** Up to 3 emphasis colours (Main, Second, Third) for active words. */
  highlightColors?: string[];
  /** Text colour for the active word when `highlight === "pill"`. */
  activeTextColor?: string;
  /** Longest caption, in characters, before it moves to the next one. */
  maxChars: number;
}

export interface ProjectCaptions {
  enabled: boolean;
  /** Language the transcripts are requested in. */
  lang: string;
  style: CaptionStyle;
}

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  size: 0.055,
  position: "bottom",
  margin: 0.08,
  background: true,
  color: "#ffffff",
  maxChars: 32,
};

export const DEFAULT_CAPTIONS: ProjectCaptions = { enabled: false, lang: "en", style: DEFAULT_CAPTION_STYLE };

type Frame = { width: number; height: number };

/** Apply a named preset onto an existing style while keeping the user's vertical placement. */
export function applyCaptionPreset(current: CaptionStyle, presetId: CaptionPresetId): CaptionStyle {
  const preset = findCaptionPreset(presetId);
  if (!preset) return current;
  return {
    position: current.position,
    margin: current.margin,
    ...(current.y !== undefined ? { y: current.y } : {}),
    ...preset.style,
    ...(preset.style.highlightColors ? { highlightColors: [...preset.style.highlightColors] } : {}),
  };
}

/** Resolved vertical anchor (0.05 top .. 0.95 bottom) for both legacy and new styles. */
export function resolvedCaptionY(style: Pick<CaptionStyle, "position" | "margin" | "y">): number {
  if (typeof style.y === "number" && Number.isFinite(style.y)) {
    return Math.max(0.05, Math.min(0.95, style.y));
  }
  const raw = style.position === "top" ? Math.max(0.05, style.margin) : 1 - style.margin;
  return Math.max(0.05, Math.min(0.95, raw));
}

/** A caption's font size in pixels at the video's resolution. */
export function captionFontSize(style: CaptionStyle, frame: Frame): number {
  return Math.max(12, Math.round(style.size * Math.min(frame.width, frame.height)));
}

/** Average glyph width for a caption style (uppercase glyphs are ~14% wider). */
export function captionGlyphWidth(style: Pick<CaptionStyle, "fontFamily" | "uppercase">): number {
  const base = CAPTION_FONT_META[style.fontFamily ?? "inter"].glyphWidth;
  return style.uppercase ? base * 1.14 : base;
}

/** Characters that fit on one line at this caption style and frame width. */
export function captionCharsPerLine(style: CaptionStyle, frame: Frame): number {
  const fontSize = captionFontSize(style, frame);
  return Math.max(8, Math.floor((frame.width * 0.88) / (fontSize * captionGlyphWidth(style))));
}

/**
 * The longest caption this style gives on this frame: the chosen line length,
 * or less where that would not fit on two lines. The margin under two full
 * lines is for words that do not break evenly.
 */
export function captionChars(style: CaptionStyle, frame: Frame): number {
  const twoLines = Math.floor(2 * captionCharsPerLine(style, frame) * 0.8);
  return Math.max(8, Math.min(style.maxChars, twoLines));
}

/** Balanced line breaking for a caption word list using the style's own glyph width. */
export function wrapCaptionWords<W extends { text: string }>(
  words: W[],
  style: CaptionStyle,
  frame: Frame,
): W[][] {
  if (words.length === 0) return [];
  const perLine = captionCharsPerLine(style, frame);
  const fullLen = words.reduce((n, w, i) => n + (i ? 1 : 0) + w.text.length, 0);
  const count = Math.max(1, Math.ceil(fullLen / perLine));
  const target = Math.min(perLine, Math.ceil(fullLen / count));

  const pack = (reach: number): W[][] => {
    const lines: W[][] = [];
    let cur: W[] = [];
    let len = 0;
    for (const w of words) {
      if (cur.length === 0) {
        cur.push(w);
        len = w.text.length;
      } else if (len + 1 + w.text.length <= reach || (len < reach * 0.6 && len + 1 + w.text.length <= perLine)) {
        cur.push(w);
        len += 1 + w.text.length;
      } else {
        lines.push(cur);
        cur = [w];
        len = w.text.length;
      }
    }
    if (cur.length) lines.push(cur);
    return lines;
  };

  let broken: W[][] = [];
  for (let reach = target; reach <= perLine; reach++) {
    broken = pack(reach);
    if (broken.length <= count) break;
  }
  return broken;
}

/** A main-track clip as it plays: where it starts on the video, and which part of its source. */
export interface PlacedClip {
  src: string;
  /** Seconds on the finished video. */
  start: number;
  /** Seconds it plays. */
  dur: number;
  /** Seconds into the source where it starts. */
  trimStart: number;
}

export interface CaptionWord extends TimedWord {
  /** Deterministic accent slot (0, 1, 2) for multi-color highlight styles. */
  colorIndex: 0 | 1 | 2;
}

export interface CaptionLine {
  /** Seconds on the finished video. */
  from: number;
  to: number;
  text: string;
  /** Timed words on the finished video's clock. */
  words: CaptionWord[];
}

/** Assign deterministic 0/1/2 colour slots to words in a caption line so
 *  multi-color presets cycle smoothly across emphasised words without flickering
 *  when scrubbing. */
function assignColorIndices(words: TimedWord[], offset: number): CaptionWord[] {
  let slot = offset;
  return words.map((w, i) => {
    const clean = w.text.replace(/[^\p{L}\p{N}]/gu, "");
    // Prefer advancing the accent colour on content words (> 3 chars) or the first word.
    const idx = ((clean.length > 3 || i === 0 ? slot++ : Math.max(0, slot - 1)) % 3) as 0 | 1 | 2;
    return { ...w, colorIndex: idx };
  });
}

/** Every caption on the finished video: each clip's cues, cut to its window, moved to its place. */
export function captionTimeline(clips: PlacedClip[], cuesBySrc: Map<string, Cue[]>, maxChars: number): CaptionLine[] {
  const out: CaptionLine[] = [];
  let lineNum = 0;
  for (const clip of clips) {
    const cues = cuesBySrc.get(clip.src);
    if (!cues || cues.length === 0 || clip.dur <= 0) continue;
    const window = { start: clip.trimStart, end: clip.trimStart + clip.dur };
    for (const chunk of captionChunks(cues, window, maxChars)) {
      const from = round3(clip.start + chunk.from);
      const to = round3(clip.start + chunk.to);
      const shifted: TimedWord[] = (chunk.words.length ? chunk.words : timedWordsForChunk(chunk.text, chunk.from, chunk.to)).map((w) => ({
        text: w.text,
        start: round3(clip.start + w.start),
        end: round3(clip.start + w.end),
      }));
      out.push({ from, to, text: chunk.text, words: assignColorIndices(shifted, lineNum++) });
    }
  }
  return out;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The on-screen text a caption line becomes, in the same shape as a text overlay
 *  (kept for backwards-compatible callers and tests). */
export interface CaptionText {
  id: string;
  type: "text";
  text: string;
  startTime: number;
  duration: number;
  x: number;
  y: number;
  fontSize: number;
  color: string;
  background?: string;
  stroke?: TextStroke;
  align: "center";
}

export interface TextStroke {
  color: string;
  /** Pixels at the video's resolution, outside the letters. */
  width: number;
}

/** A caption's outline: dark, and heavy enough to read at any size. */
export function captionStroke(fontSize: number, color = "#000000"): TextStroke {
  return { color, width: Math.max(1, Math.round(fontSize * 0.08)) };
}

/** The box behind a caption, when the style asks for one. */
export const CAPTION_BOX = "#000000a6";

export function captionText(line: CaptionLine | { from: number; to: number; text: string }, style: CaptionStyle, frame: Frame, id: string): CaptionText {
  const fontSize = captionFontSize(style, frame);
  const height = blockHeight(line.text, fontSize, frame.width, "sans", style.background);
  // Bottom captions keep their bottom edge put and grow upwards as they wrap.
  const wanted = style.position === "top" ? style.margin : 1 - style.margin - height / frame.height;
  return {
    id,
    type: "text",
    text: line.text,
    startTime: round3(line.from),
    duration: Math.max(0.05, round3(line.to - line.from)),
    x: 0.5,
    y: fitTop(Math.max(0, wanted), height, frame.height),
    fontSize,
    color: style.color,
    ...(style.background ? { background: style.backgroundColor ?? CAPTION_BOX } : {}),
    ...(style.outline ? { stroke: captionStroke(fontSize, style.outlineColor) } : {}),
    align: "center",
  };
}

/** Export payload shape matching `apps/services/src/edl/schema.ts` `captions`. */
export interface ServiceCaptionsTrack {
  style: {
    fontFamily: CaptionFont;
    fontWeight: CaptionWeight;
    italic: boolean;
    uppercase: boolean;
    fontSize: number;
    y: number;
    color: string;
    highlight: CaptionHighlight;
    highlightColors?: string[];
    activeTextColor?: string;
    background?: string;
    stroke?: { color: string; width: number };
    shadow?: { color: string; blur: number; x: number; y: number };
    align: "center";
  };
  cues: {
    start: number;
    end: number;
    text: string;
    words: { text: string; start: number; end: number; breakBefore?: boolean; colorIndex?: 0 | 1 | 2 }[];
  }[];
}

/** Convert OpenVideo's caption timeline + style into the first-class `captions`
 *  block accepted by `services.clawnify.com/video/edit` (rendered via libass). */
export function buildServiceCaptions(
  lines: CaptionLine[],
  style: CaptionStyle,
  frame: Frame,
): ServiceCaptionsTrack | null {
  if (lines.length === 0) return null;
  const fontSize = Math.min(300, captionFontSize(style, frame));
  const y = resolvedCaptionY(style);
  const highlight = style.highlight ?? "none";
  const stroke = style.outline ? captionStroke(fontSize, style.outlineColor ?? "#000000") : undefined;
  const shadow = shadowMetrics(style.shadow, style.shadowColor, fontSize);
  const highlightColors = style.highlightColors?.length ? style.highlightColors.slice(0, 3) : undefined;

  const cues = lines
    .map((line) => {
      const start = round3(line.from);
      const end = Math.max(round3(start + 0.05), round3(line.to));
      const baseWords: CaptionWord[] = line.words.length
        ? line.words
        : assignColorIndices(timedWordsForChunk(line.text, start, end), 0);
      const wrapped = wrapCaptionWords(baseWords, style, frame);
      const flatWords: ServiceCaptionsTrack["cues"][number]["words"] = [];
      wrapped.forEach((row, ri) => {
        row.forEach((w, wi) => {
          const wStart = Math.max(start, Math.min(end - 0.01, round3(w.start)));
          const wEnd = Math.max(round3(wStart + 0.01), Math.min(end, round3(w.end)));
          flatWords.push({
            text: w.text,
            start: wStart,
            end: wEnd,
            ...(ri > 0 && wi === 0 ? { breakBefore: true } : {}),
            ...(highlight !== "none" ? { colorIndex: w.colorIndex } : {}),
          });
        });
      });
      const text = wrapped.map((row) => row.map((w) => w.text).join(" ")).join("\n");
      return { start, end, text, words: flatWords };
    })
    .filter((c) => c.text.trim().length > 0 && c.words.length > 0);

  if (cues.length === 0) return null;

  return {
    style: {
      fontFamily: style.fontFamily ?? "inter",
      fontWeight: style.fontWeight ?? "bold",
      italic: !!style.italic,
      uppercase: !!style.uppercase,
      fontSize,
      y,
      color: style.color,
      highlight,
      ...(highlight !== "none" && highlightColors ? { highlightColors } : {}),
      ...(highlight === "pill" && style.activeTextColor ? { activeTextColor: style.activeTextColor } : {}),
      ...(style.background ? { background: style.backgroundColor ?? CAPTION_BOX } : {}),
      ...(stroke ? { stroke } : {}),
      ...(shadow ? { shadow } : {}),
      align: "center",
    },
    cues,
  };
}
