// Caption font catalogue and curated style presets, shared by the editor
// preview, preset gallery, Ask assistant and export payload builder.
//
// Every font family here maps 1:1 to:
//   - a bundled @fontsource web font in src/client/main.tsx (zero CDN fetches),
//   - matching static SIL OFL TTFs in apps/services/Dockerfile (rendered by libass).

export const CAPTION_FONTS = ["inter", "montserrat", "anton", "barlow", "bangers", "serif", "mono"] as const;
export type CaptionFont = (typeof CAPTION_FONTS)[number];

export const CAPTION_WEIGHTS = ["regular", "semibold", "bold", "black"] as const;
export type CaptionWeight = (typeof CAPTION_WEIGHTS)[number];

export const CAPTION_HIGHLIGHTS = ["none", "color", "pill", "pop"] as const;
export type CaptionHighlight = (typeof CAPTION_HIGHLIGHTS)[number];

export const CAPTION_SHADOWS = ["none", "soft", "hard", "glow"] as const;
export type CaptionShadowPreset = (typeof CAPTION_SHADOWS)[number];

export interface CaptionFontMeta {
  id: CaptionFont;
  label: string;
  css: string;
  /** Default CSS numeric font-weight when `fontWeight` is set. */
  weights: Record<CaptionWeight, number>;
  /** Average glyph width as a share of fontSize (for balanced line wrapping). */
  glyphWidth: number;
}

export const CAPTION_FONT_META: Record<CaptionFont, CaptionFontMeta> = {
  inter: {
    id: "inter",
    label: "Inter",
    css: '"Inter Variable", "Inter", sans-serif',
    weights: { regular: 400, semibold: 600, bold: 700, black: 800 },
    glyphWidth: 0.52,
  },
  montserrat: {
    id: "montserrat",
    label: "Montserrat",
    css: '"Montserrat Variable", "Montserrat", sans-serif',
    weights: { regular: 600, semibold: 600, bold: 700, black: 900 },
    glyphWidth: 0.58,
  },
  anton: {
    id: "anton",
    label: "Anton",
    css: '"Anton", Impact, sans-serif',
    weights: { regular: 400, semibold: 400, bold: 400, black: 400 },
    glyphWidth: 0.44,
  },
  barlow: {
    id: "barlow",
    label: "Barlow",
    css: '"Barlow Condensed", sans-serif',
    weights: { regular: 700, semibold: 700, bold: 700, black: 900 },
    glyphWidth: 0.43,
  },
  bangers: {
    id: "bangers",
    label: "Bangers",
    css: '"Bangers", cursive',
    weights: { regular: 400, semibold: 400, bold: 400, black: 400 },
    glyphWidth: 0.46,
  },
  serif: {
    id: "serif",
    label: "Serif",
    css: '"DM Serif Display", Georgia, serif',
    weights: { regular: 400, semibold: 400, bold: 400, black: 400 },
    glyphWidth: 0.5,
  },
  mono: {
    id: "mono",
    label: "Mono",
    css: '"JetBrains Mono Variable", "JetBrains Mono", monospace',
    weights: { regular: 400, semibold: 600, bold: 700, black: 700 },
    glyphWidth: 0.6,
  },
};

export const CAPTION_PRESET_IDS = [
  "bold-pop",
  "punch",
  "glow",
  "yellow-box",
  "coral-pill",
  "clean-pill",
  "kinetic",
  "comic",
  "editorial",
  "minimal",
  "mono-focus",
  "classic",
] as const;
export type CaptionPresetId = (typeof CAPTION_PRESET_IDS)[number];

export interface CaptionPresetStyle {
  preset: CaptionPresetId;
  fontFamily: CaptionFont;
  fontWeight: CaptionWeight;
  italic: boolean;
  uppercase: boolean;
  size: number;
  background: boolean;
  backgroundColor?: string;
  outline: boolean;
  outlineColor?: string;
  shadow: CaptionShadowPreset;
  shadowColor?: string;
  color: string;
  highlight: CaptionHighlight;
  highlightColors?: string[];
  activeTextColor?: string;
  maxChars: number;
}

export interface CaptionPreset {
  id: CaptionPresetId;
  name: string;
  /** Short sample shown inside the visual preset tile (1–2 words). */
  sample: [string, string?];
  style: CaptionPresetStyle;
}

export const CAPTION_PRESETS: readonly CaptionPreset[] = [
  {
    id: "bold-pop",
    name: "Bold Pop",
    sample: ["BOLD", "POP"],
    style: {
      preset: "bold-pop",
      fontFamily: "montserrat",
      fontWeight: "black",
      italic: false,
      uppercase: true,
      size: 0.064,
      background: false,
      outline: true,
      outlineColor: "#000000",
      shadow: "soft",
      shadowColor: "#000000cc",
      color: "#ffffff",
      highlight: "pop",
      highlightColors: ["#22c55e", "#facc15", "#ef4444"],
      maxChars: 20,
    },
  },
  {
    id: "punch",
    name: "Punch",
    sample: ["HIGH", "IMPACT"],
    style: {
      preset: "punch",
      fontFamily: "montserrat",
      fontWeight: "black",
      italic: false,
      uppercase: true,
      size: 0.062,
      background: false,
      outline: true,
      outlineColor: "#000000",
      shadow: "hard",
      shadowColor: "#000000e6",
      color: "#ffffff",
      highlight: "color",
      highlightColors: ["#facc15"],
      maxChars: 22,
    },
  },
  {
    id: "glow",
    name: "Neon Glow",
    sample: ["NEON", "GLOW"],
    style: {
      preset: "glow",
      fontFamily: "montserrat",
      fontWeight: "black",
      italic: false,
      uppercase: true,
      size: 0.06,
      background: false,
      outline: true,
      outlineColor: "#000000",
      shadow: "glow",
      shadowColor: "#ffffffa6",
      color: "#ffffff",
      highlight: "pop",
      highlightColors: ["#38bdf8", "#facc15"],
      maxChars: 22,
    },
  },
  {
    id: "yellow-box",
    name: "Yellow Box",
    sample: ["YELLOW", "BOX"],
    style: {
      preset: "yellow-box",
      fontFamily: "anton",
      fontWeight: "black",
      italic: false,
      uppercase: true,
      size: 0.068,
      background: false,
      outline: true,
      outlineColor: "#000000",
      shadow: "soft",
      shadowColor: "#000000b3",
      color: "#ffffff",
      highlight: "pill",
      highlightColors: ["#facc15"],
      activeTextColor: "#000000",
      maxChars: 18,
    },
  },
  {
    id: "coral-pill",
    name: "Coral Pill",
    sample: ["CORAL", "PILL"],
    style: {
      preset: "coral-pill",
      fontFamily: "montserrat",
      fontWeight: "black",
      italic: false,
      uppercase: true,
      size: 0.06,
      background: false,
      outline: true,
      outlineColor: "#000000",
      shadow: "soft",
      shadowColor: "#000000b3",
      color: "#ffffff",
      highlight: "pill",
      highlightColors: ["#f97316"],
      activeTextColor: "#ffffff",
      maxChars: 18,
    },
  },
  {
    id: "clean-pill",
    name: "Clean Pill",
    sample: ["Clean", "Pill"],
    style: {
      preset: "clean-pill",
      fontFamily: "inter",
      fontWeight: "bold",
      italic: false,
      uppercase: false,
      size: 0.052,
      background: true,
      backgroundColor: "#ffffffeb",
      outline: false,
      shadow: "soft",
      shadowColor: "#00000055",
      color: "#111111",
      highlight: "color",
      highlightColors: ["#2563eb"],
      maxChars: 26,
    },
  },
  {
    id: "kinetic",
    name: "Kinetic",
    sample: ["FAST", "PACE"],
    style: {
      preset: "kinetic",
      fontFamily: "barlow",
      fontWeight: "black",
      italic: true,
      uppercase: true,
      size: 0.072,
      background: false,
      outline: true,
      outlineColor: "#000000",
      shadow: "hard",
      shadowColor: "#000000d9",
      color: "#ffffff",
      highlight: "pop",
      highlightColors: ["#facc15", "#22c55e"],
      maxChars: 22,
    },
  },
  {
    id: "comic",
    name: "Comic Pop",
    sample: ["BOOM", "POP"],
    style: {
      preset: "comic",
      fontFamily: "bangers",
      fontWeight: "black",
      italic: false,
      uppercase: true,
      size: 0.074,
      background: false,
      outline: true,
      outlineColor: "#000000",
      shadow: "hard",
      shadowColor: "#000000e6",
      color: "#ffffff",
      highlight: "pop",
      highlightColors: ["#facc15", "#fb7185", "#38bdf8"],
      maxChars: 18,
    },
  },
  {
    id: "editorial",
    name: "Editorial",
    sample: ["Editorial", "serif"],
    style: {
      preset: "editorial",
      fontFamily: "serif",
      fontWeight: "regular",
      italic: true,
      uppercase: false,
      size: 0.056,
      background: false,
      outline: false,
      shadow: "soft",
      shadowColor: "#000000cc",
      color: "#faf8f5",
      highlight: "none",
      maxChars: 30,
    },
  },
  {
    id: "minimal",
    name: "Minimal",
    sample: ["Clean", "story"],
    style: {
      preset: "minimal",
      fontFamily: "inter",
      fontWeight: "semibold",
      italic: false,
      uppercase: false,
      size: 0.048,
      background: false,
      outline: false,
      shadow: "soft",
      shadowColor: "#000000d9",
      color: "#ffffff",
      highlight: "none",
      maxChars: 34,
    },
  },
  {
    id: "mono-focus",
    name: "Mono",
    sample: ["code", "focus"],
    style: {
      preset: "mono-focus",
      fontFamily: "mono",
      fontWeight: "bold",
      italic: false,
      uppercase: false,
      size: 0.046,
      background: true,
      backgroundColor: "#0f172ad9",
      outline: false,
      shadow: "none",
      color: "#e2e8f0",
      highlight: "color",
      highlightColors: ["#38bdf8"],
      maxChars: 26,
    },
  },
  {
    id: "classic",
    name: "Classic",
    sample: ["Classic", "box"],
    style: {
      preset: "classic",
      fontFamily: "inter",
      fontWeight: "bold",
      italic: false,
      uppercase: false,
      size: 0.055,
      background: true,
      backgroundColor: "#000000a6",
      outline: false,
      shadow: "none",
      color: "#ffffff",
      highlight: "none",
      maxChars: 32,
    },
  },
];

export function findCaptionPreset(id: string | undefined): CaptionPreset | undefined {
  return CAPTION_PRESETS.find((p) => p.id === id);
}

/** Resolve a shadow preset into concrete pixel offsets + Gaussian blur at output resolution. */
export function shadowMetrics(
  preset: CaptionShadowPreset | undefined,
  color: string | undefined,
  fontSize: number,
): { color: string; blur: number; x: number; y: number } | undefined {
  if (!preset || preset === "none") return undefined;
  switch (preset) {
    case "soft":
      return {
        color: color ?? "#000000cc",
        blur: Math.max(2, Math.round(fontSize * 0.14)),
        x: 0,
        y: Math.max(2, Math.round(fontSize * 0.06)),
      };
    case "hard":
      return {
        color: color ?? "#000000e6",
        blur: 0,
        x: Math.max(2, Math.round(fontSize * 0.05)),
        y: Math.max(2, Math.round(fontSize * 0.07)),
      };
    case "glow":
      return {
        color: color ?? "#ffffffa6",
        blur: Math.max(4, Math.round(fontSize * 0.24)),
        x: 0,
        y: 0,
      };
  }
}

/** CSS `text-shadow` fragment for a shadow preset at scaled preview pixels. */
export function shadowCss(
  preset: CaptionShadowPreset | undefined,
  color: string | undefined,
  scaledFontSize: number,
): string | undefined {
  const m = shadowMetrics(preset, color, scaledFontSize);
  if (!m) return undefined;
  if (preset === "glow") {
    return `0 0 ${m.blur}px ${m.color}, 0 0 ${Math.round(m.blur * 1.8)}px ${m.color}`;
  }
  return `${m.x}px ${m.y}px ${m.blur}px ${m.color}`;
}
