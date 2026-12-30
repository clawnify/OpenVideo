// Styled caption preview (stage overlay) and visual preset picker + customizer
// for the Captions rail panel. Uses the same font catalogue, balanced word
// wrapping, active-word timing and shadow/outline metrics as the ASS export so
// preview and exported MP4 agree.

import { useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight, Plus, SlidersHorizontal, X } from "lucide-react";
import {
  CAPTION_BOX,
  CAPTION_FONTS,
  CAPTION_FONT_META,
  CAPTION_PRESETS,
  applyCaptionPreset,
  captionFontSize,
  captionStroke,
  resolvedCaptionY,
  shadowCss,
  wrapCaptionWords,
  type CaptionFont,
  type CaptionHighlight,
  type CaptionLine,
  type CaptionPreset,
  type CaptionShadowPreset,
  type CaptionStyle,
  type CaptionWeight,
} from "../shared/captions";
import { drawnStroke, outlineShadow } from "../shared/outline";
import { Command, CommandItem, Popover, PopoverContent, PopoverTrigger, SelectTrigger } from "./ui";

const DEFAULT_HIGHLIGHTS = ["#22c55e", "#facc15", "#ef4444"];

/** Active word index in `line.words` at `playhead`. Matches `captions-ass.ts`
 *  so the highlight never flickers off during tiny inter-word gaps. */
function activeWordAt(line: CaptionLine, playhead: number): number {
  const words = line.words;
  if (!words.length) return -1;
  let last = -1;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (playhead >= w.start && playhead < w.end) return i;
    if (playhead >= w.start) last = i;
  }
  // Brief lead-in before the first word starts immediately on word 0 if <= 0.15 s.
  if (last === -1 && words[0].start - playhead <= 0.15) return 0;
  return last;
}

/** Combine round-joined glyph stroke + optional soft/hard/glow drop shadow into one CSS `text-shadow`. */
function combinedTextShadow(strokeCss: string | undefined, dropCss: string | undefined): string | undefined {
  if (strokeCss && dropCss) return `${strokeCss}, ${dropCss}`;
  return strokeCss ?? dropCss;
}

/** Live caption rendered over the preview stage, matching the libass export. */
export function CaptionOnStage({
  line,
  playhead,
  style,
  frame,
  scale,
}: {
  line: CaptionLine;
  playhead: number;
  style: CaptionStyle;
  frame: { width: number; height: number };
  scale: number;
}) {
  const fontId: CaptionFont = style.fontFamily ?? "inter";
  const fontMeta = CAPTION_FONT_META[fontId];
  const weight: CaptionWeight = style.fontWeight ?? "bold";
  const outFontSize = captionFontSize(style, frame);
  const pxSize = Math.max(8, outFontSize * scale);
  const y = resolvedCaptionY(style);
  const highlight: CaptionHighlight = style.highlight ?? "none";
  const palette = style.highlightColors?.length ? style.highlightColors : [DEFAULT_HIGHLIGHTS[0]];
  const activeIdx = highlight === "none" ? -1 : activeWordAt(line, playhead);

  const stroke = style.outline ? drawnStroke(captionStroke(outFontSize, style.outlineColor ?? "#000000"), outFontSize) : undefined;
  const strokeCss = stroke ? outlineShadow(stroke.width * scale, stroke.color) : undefined;
  const dropCss = shadowCss(style.shadow, style.shadowColor, pxSize);
  const baseShadow = combinedTextShadow(strokeCss, dropCss);

  const rows = wrapCaptionWords(line.words, style, frame);
  if (rows.length === 0) return null;

  // Vertical anchor matches ASS \an2 / \an5 / \an8 so wrapping lines grow inward.
  const translateY = y > 0.72 ? "-100%" : y < 0.28 ? "0%" : "-50%";
  const wholeLineBg = style.background && highlight !== "pill" ? (style.backgroundColor ?? CAPTION_BOX) : undefined;
  const inactiveWordBg = style.background && highlight === "pill" ? (style.backgroundColor ?? CAPTION_BOX) : undefined;

  let flatIndex = 0;
  return (
    <div
      className="absolute pointer-events-none select-none flex flex-col items-center"
      style={{
        left: "4%",
        right: "4%",
        top: `${y * 100}%`,
        transform: `translateY(${translateY})`,
        gap: `${Math.max(2, pxSize * 0.14)}px`,
        fontFamily: fontMeta.css,
        fontWeight: fontMeta.weights[weight],
        fontStyle: style.italic ? "italic" : "normal",
        fontSize: `${pxSize}px`,
        lineHeight: 1.18,
        textAlign: "center",
      }}
    >
      {rows.map((row, ri) => (
        <div
          key={ri}
          className="inline-flex flex-wrap justify-center items-baseline max-w-full"
          style={{
            gap: `0 ${Math.max(3, pxSize * 0.28)}px`,
            ...(wholeLineBg
              ? {
                  background: wholeLineBg,
                  borderRadius: `${Math.max(3, pxSize * 0.16)}px`,
                  padding: `${Math.max(2, pxSize * 0.14)}px ${Math.max(5, pxSize * 0.28)}px`,
                }
              : {}),
          }}
        >
          {row.map((w, wi) => {
            const idx = flatIndex++;
            const isActive = idx === activeIdx;
            const accent = palette[w.colorIndex % palette.length];
            const text = style.uppercase ? w.text.toUpperCase() : w.text;

            const wordStyle: CSSProperties = {
              color: style.color,
              textShadow: baseShadow,
              display: "inline-block",
              transition: highlight === "pop" ? "font-size 70ms ease-out, color 60ms ease" : undefined,
            };

            if (isActive && highlight === "color") {
              wordStyle.color = accent;
            } else if (isActive && highlight === "pop") {
              // Scale layout font-size rather than CSS transform so adjacent words
              // push apart instead of colliding, matching libass \fscx114\fscy114.
              wordStyle.color = accent;
              wordStyle.fontSize = `${pxSize * 1.14}px`;
              wordStyle.lineHeight = 1;
            } else if (isActive && highlight === "pill") {
              wordStyle.background = accent;
              wordStyle.color = style.activeTextColor ?? style.color;
              wordStyle.borderRadius = `${Math.max(3, pxSize * 0.18)}px`;
              if (inactiveWordBg) {
                wordStyle.padding = `${Math.max(1, pxSize * 0.06)}px ${Math.max(3, pxSize * 0.18)}px`;
              } else {
                wordStyle.padding = `${Math.max(1, pxSize * 0.06)}px ${Math.max(4, pxSize * 0.22)}px`;
                wordStyle.margin = `${-Math.max(1, pxSize * 0.06)}px ${-Math.max(2, pxSize * 0.1)}px`;
              }
              // Inside a solid pill, omit glyph stroke so dark text stays crisp (matches ASS export).
              wordStyle.textShadow = undefined;
            } else if (inactiveWordBg) {
              wordStyle.background = inactiveWordBg;
              wordStyle.borderRadius = `${Math.max(3, pxSize * 0.16)}px`;
              wordStyle.padding = `${Math.max(1, pxSize * 0.06)}px ${Math.max(3, pxSize * 0.18)}px`;
            }

            return (
              <span key={`${ri}-${wi}`} style={wordStyle}>
                {text}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** One visual preset tile rendered in its actual typography, outline, shadow and highlight. */
function PresetTile({
  preset,
  selected,
  onSelect,
}: {
  preset: CaptionPreset;
  selected: boolean;
  onSelect: () => void;
}) {
  const s = preset.style;
  const meta = CAPTION_FONT_META[s.fontFamily];
  const sampleLen = preset.sample.join(" ").length;
  const tileFontSize =
    s.fontFamily === "barlow" || s.fontFamily === "bangers"
      ? 12
      : s.fontFamily === "anton"
        ? 11
        : sampleLen >= 11
          ? 9
          : 10;
  const strokeCss = s.outline ? outlineShadow(1.3, s.outlineColor ?? "#000000") : undefined;
  const dropCss = shadowCss(s.shadow, s.shadowColor, tileFontSize);
  const textShadow = combinedTextShadow(strokeCss, dropCss);
  const accent = s.highlightColors?.[0] ?? DEFAULT_HIGHLIGHTS[0];
  const [first, second] = preset.sample;
  const showWholeBox = s.background && s.highlight !== "pill";

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`group flex flex-col items-stretch rounded-sm overflow-hidden text-left cursor-pointer focus-visible:outline-none border ${
        selected ? "border-ring ring-1 ring-ring" : "border-border hover:border-foreground/40"
      }`}
    >
      {/* High-contrast dark video-backdrop swatch so tiles separate clearly in both light and dark themes. */}
      <div
        className="h-10 px-1.5 flex items-center justify-center overflow-hidden"
        style={{ background: "#161615" }}
      >
        <span
          className="inline-flex items-baseline justify-center gap-0.5 whitespace-nowrap leading-none"
          style={{
            fontFamily: meta.css,
            fontWeight: meta.weights[s.fontWeight],
            fontStyle: s.italic ? "italic" : "normal",
            fontSize: `${tileFontSize}px`,
            ...(showWholeBox
              ? {
                  background: s.backgroundColor ?? CAPTION_BOX,
                  borderRadius: "3px",
                  padding: "2px 4px",
                }
              : {}),
          }}
        >
          <span style={{ color: s.color, textShadow }}>{first}</span>
          {second && (
            <span
              style={
                s.highlight === "pill"
                  ? {
                      background: accent,
                      color: s.activeTextColor ?? s.color,
                      borderRadius: "3px",
                      padding: "1px 3px",
                    }
                  : s.highlight === "color" || s.highlight === "pop"
                    ? { color: accent, textShadow }
                    : { color: s.color, textShadow }
              }
            >
              {second}
            </span>
          )}
        </span>
      </div>
      <div className={`px-1.5 py-1 text-[10.5px] leading-none truncate border-t border-border/60 ${selected ? "bg-surface text-foreground font-medium" : "bg-surface text-muted group-hover:text-foreground"}`}>
        {preset.name}
      </div>
    </button>
  );
}

function SegmentedChoice<T extends string | number | boolean>({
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
          type="button"
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          className={`flex-1 h-6 rounded-xs text-[11px] px-0.5 whitespace-nowrap ${value === v ? "bg-surface-sunken text-foreground font-medium" : "text-muted hover:text-foreground"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function CaptionFontPicker({ value, onChange }: { value: CaptionFont; onChange: (f: CaptionFont) => void }) {
  const [open, setOpen] = useState(false);
  const current = CAPTION_FONT_META[value];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <SelectTrigger kind="field">
          <span className="flex-1 truncate" style={{ fontFamily: current.css }}>
            {current.label}
          </span>
        </SelectTrigger>
      </PopoverTrigger>
      <PopoverContent width="w-(--radix-popover-trigger-width)">
        <Command label="Caption font" chosen={value}>
          {CAPTION_FONTS.map((id) => {
            const meta = CAPTION_FONT_META[id];
            return (
              <CommandItem
                key={id}
                value={id}
                chosen={id === value}
                onSelect={() => {
                  onChange(id);
                  setOpen(false);
                }}
              >
                <span className="flex-1" style={{ fontFamily: meta.css }}>
                  {meta.label}
                </span>
              </CommandItem>
            );
          })}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function LanguagePicker({
  value,
  languages,
  onChange,
}: {
  value: string;
  languages: [string, string][];
  onChange: (lang: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = languages.find(([code]) => code === value) ?? languages[0];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <SelectTrigger kind="field">
          <span className="flex-1 truncate">{current[1]}</span>
        </SelectTrigger>
      </PopoverTrigger>
      <PopoverContent width="w-(--radix-popover-trigger-width)">
        <Command label="Caption language" chosen={value}>
          {languages.map(([code, name]) => (
            <CommandItem
              key={code}
              value={code}
              chosen={code === value}
              onSelect={() => {
                onChange(code);
                setOpen(false);
              }}
            >
              <span className="flex-1">{name}</span>
            </CommandItem>
          ))}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function ColorSwatch({
  label,
  value,
  onChange,
  onRemove,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  onRemove?: () => void;
}) {
  const safeHex = /^#[0-9a-fA-F]{6}/.test(value) ? value.slice(0, 7) : "#ffffff";
  return (
    <div className="flex flex-col items-center gap-1 w-10 shrink-0">
      <div className="relative">
        <label
          className="relative block w-8 h-7 rounded-xs border border-border overflow-hidden cursor-pointer"
          style={{ backgroundColor: safeHex }}
          title={label}
        >
          <input
            type="color"
            aria-label={label}
            value={safeHex}
            onChange={(e) => onChange(e.target.value)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </label>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${label}`}
            className="absolute -top-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-surface border border-border flex items-center justify-center text-muted hover:text-foreground"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        )}
      </div>
      <span className="text-[10px] text-faint leading-none text-center truncate w-full">{label}</span>
    </div>
  );
}

function InlineColorChip({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  const safeHex = /^#[0-9a-fA-F]{6}/.test(value) ? value.slice(0, 7) : "#000000";
  return (
    <label
      className="relative block w-6 h-4 rounded-xs border border-border overflow-hidden cursor-pointer"
      style={{ backgroundColor: safeHex }}
      title={label}
    >
      <input
        type="color"
        aria-label={label}
        value={safeHex}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
      />
    </label>
  );
}

/** Visual preset gallery, quick controls (position %, size, 4-color swatches),
 *  language dropdown, and expandable Customize section. */
export function CaptionStyleControls({
  lang,
  languages,
  style,
  onLangChange,
  onStyleChange,
}: {
  lang: string;
  languages: [string, string][];
  style: CaptionStyle;
  onLangChange: (lang: string) => void;
  onStyleChange: (next: CaptionStyle, coalesce?: boolean) => void;
}) {
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const patch = (p: Partial<CaptionStyle>, coalesce?: boolean) => onStyleChange({ ...style, ...p }, coalesce);
  const activePresetId = style.preset ?? "classic";
  const yPct = Math.round(resolvedCaptionY(style) * 100);
  const sizePct = Math.round(style.size * 1000) / 10;
  const highlight: CaptionHighlight = style.highlight ?? "none";
  const highlightColors = style.highlightColors?.length ? style.highlightColors : [DEFAULT_HIGHLIGHTS[0]];

  const setY = (pct: number, coalesce?: boolean) => {
    const y = Math.round(Math.max(8, Math.min(94, pct))) / 100;
    const position = y < 0.5 ? "top" : "bottom";
    const margin = Math.round(Math.min(0.5, y < 0.5 ? y : 1 - y) * 100) / 100;
    patch({ y, position, margin }, coalesce);
  };

  const setHighlightColor = (idx: number, hex: string, coalesce?: boolean) => {
    const next = [...highlightColors];
    next[idx] = hex;
    patch({ highlightColors: next }, coalesce);
  };

  const addHighlightColor = () => {
    if (highlightColors.length >= 3) return;
    const next = [...highlightColors, DEFAULT_HIGHLIGHTS[highlightColors.length] ?? "#facc15"];
    patch({ highlightColors: next });
  };

  const removeHighlightColor = (idx: number) => {
    if (highlightColors.length <= 1) return;
    patch({ highlightColors: highlightColors.filter((_, i) => i !== idx) });
  };

  return (
    <div className="space-y-4">
      {/* Language (compact dropdown so presets sit near the top) */}
      <div>
        <div className="text-micro uppercase text-faint mb-1.5">Language</div>
        <LanguagePicker value={lang} languages={languages} onChange={onLangChange} />
      </div>

      {/* Visual style preset grid (container-aware divisor-of-12 columns so no row has a lone orphan) */}
      <div className="@container">
        <div className="text-micro uppercase text-faint mb-1.5">Style</div>
        <div className="grid grid-cols-2 @[280px]:grid-cols-3 @[440px]:grid-cols-4 @[680px]:grid-cols-6 gap-1.5">
          {CAPTION_PRESETS.map((preset) => (
            <PresetTile
              key={preset.id}
              preset={preset}
              selected={activePresetId === preset.id}
              onSelect={() => onStyleChange(applyCaptionPreset(style, preset.id))}
            />
          ))}
        </div>
      </div>

      {/* Quick controls: Position %, Size, Colors (Font / Main / Second / Third) */}
      <div className="space-y-2.5 pt-1 border-t border-border">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-fine text-muted">
            <span>Position</span>
            <span className="tabular-nums text-foreground">{yPct}%</span>
          </div>
          <input
            type="range"
            aria-label="Caption vertical position"
            min={8}
            max={94}
            step={1}
            value={yPct}
            onChange={(e) => setY(Number(e.target.value), true)}
            className="w-full accent-primary cursor-pointer"
          />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-fine text-muted">
            <span>Size</span>
            <span className="tabular-nums text-foreground">{sizePct.toFixed(1)}%</span>
          </div>
          <input
            type="range"
            aria-label="Caption size"
            min={0.03}
            max={0.1}
            step={0.002}
            value={style.size}
            onChange={(e) => patch({ size: Number(e.target.value) }, true)}
            className="w-full accent-primary cursor-pointer"
          />
        </div>

        <div>
          <div className="text-fine text-muted mb-1.5">Colors</div>
          <div className="flex items-start gap-2 flex-wrap">
            <ColorSwatch label="Text" value={style.color} onChange={(color) => patch({ color }, true)} />
            {highlight !== "none" &&
              highlightColors.map((hex, i) => (
                <ColorSwatch
                  key={i}
                  label={i === 0 ? "Main" : i === 1 ? "Second" : "Third"}
                  value={hex}
                  onChange={(c) => setHighlightColor(i, c, true)}
                  onRemove={i > 0 ? () => removeHighlightColor(i) : undefined}
                />
              ))}
            {highlight !== "none" && highlightColors.length < 3 && (
              <div className="flex flex-col items-center gap-1 w-10 shrink-0">
                <button
                  type="button"
                  onClick={addHighlightColor}
                  aria-label="Add highlight color"
                  className="w-8 h-7 rounded-xs border border-border bg-surface-sunken text-muted hover:text-foreground flex items-center justify-center"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] text-faint leading-none text-center w-full">Add</span>
              </div>
            )}
            {highlight === "pill" && (
              <ColorSwatch
                label="Pill text"
                value={style.activeTextColor ?? style.color}
                onChange={(activeTextColor) => patch({ activeTextColor }, true)}
              />
            )}
          </div>
        </div>
      </div>

      {/* Expandable Customize panel */}
      <div className="border-t border-border pt-2">
        <button
          type="button"
          onClick={() => setCustomizeOpen((v) => !v)}
          aria-expanded={customizeOpen}
          className="w-full flex items-center justify-between gap-2 h-8 px-2 rounded-sm bg-surface-sunken text-fine font-medium text-foreground shadow-edge hover:bg-surface"
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <SlidersHorizontal className="w-3.5 h-3.5 text-muted shrink-0" />
            Customize style
          </span>
          {customizeOpen ? <ChevronDown className="w-3.5 h-3.5 text-muted" /> : <ChevronRight className="w-3.5 h-3.5 text-muted" />}
        </button>

        {customizeOpen && (
          <div className="mt-3 space-y-3">
            <div className="space-y-1">
              <div className="text-fine text-muted">Font</div>
              <CaptionFontPicker value={style.fontFamily ?? "inter"} onChange={(fontFamily) => patch({ fontFamily })} />
            </div>

            <div className="space-y-1">
              <div className="text-fine text-muted">Weight</div>
              <SegmentedChoice<CaptionWeight>
                label="Weight"
                value={style.fontWeight ?? "bold"}
                options={[
                  ["regular", "Reg"],
                  ["semibold", "Semi"],
                  ["bold", "Bold"],
                  ["black", "Black"],
                ]}
                onChange={(fontWeight) => patch({ fontWeight })}
              />
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                aria-pressed={!!style.uppercase}
                onClick={() => patch({ uppercase: !style.uppercase })}
                className={`h-7 rounded-sm text-fine shadow-edge ${style.uppercase ? "bg-primary text-on-primary font-medium" : "bg-surface text-muted hover:text-foreground"}`}
              >
                ALL CAPS
              </button>
              <button
                type="button"
                aria-pressed={!!style.italic}
                onClick={() => patch({ italic: !style.italic })}
                className={`h-7 rounded-sm text-fine italic shadow-edge ${style.italic ? "bg-primary text-on-primary font-medium" : "bg-surface text-muted hover:text-foreground"}`}
              >
                Italic
              </button>
            </div>

            <div className="space-y-1">
              <div className="text-fine text-muted">Active word</div>
              <SegmentedChoice<CaptionHighlight>
                label="Active word highlight"
                value={highlight}
                options={[
                  ["none", "Off"],
                  ["color", "Color"],
                  ["pill", "Pill"],
                  ["pop", "Pop"],
                ]}
                onChange={(next) =>
                  patch({
                    highlight: next,
                    ...(next !== "none" && !style.highlightColors?.length ? { highlightColors: [DEFAULT_HIGHLIGHTS[0]] } : {}),
                    ...(next === "pill" && !style.activeTextColor ? { activeTextColor: "#000000" } : {}),
                  })
                }
              />
            </div>

            <div className="space-y-1">
              <div className="text-fine text-muted">Words per caption</div>
              <SegmentedChoice<number>
                label="Words per caption"
                value={style.maxChars <= 20 ? 18 : style.maxChars <= 30 ? 28 : 40}
                options={[
                  [18, "Short"],
                  [28, "Med"],
                  [40, "Long"],
                ]}
                onChange={(maxChars) => patch({ maxChars })}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-fine text-muted">
                <span>Background box</span>
                {style.background && (
                  <InlineColorChip
                    label="Background box color"
                    value={style.backgroundColor ?? CAPTION_BOX}
                    onChange={(hex) => patch({ backgroundColor: `${hex}d9` }, true)}
                  />
                )}
              </div>
              <SegmentedChoice<boolean>
                label="Background box"
                value={style.background}
                options={[
                  [false, "Off"],
                  [true, "Box"],
                ]}
                onChange={(background) => patch({ background, ...(background && !style.backgroundColor ? { backgroundColor: CAPTION_BOX } : {}) })}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-fine text-muted">
                <span>Outline</span>
                {style.outline && (
                  <InlineColorChip
                    label="Outline color"
                    value={style.outlineColor ?? "#000000"}
                    onChange={(outlineColor) => patch({ outlineColor }, true)}
                  />
                )}
              </div>
              <SegmentedChoice<boolean>
                label="Outline"
                value={!!style.outline}
                options={[
                  [false, "Off"],
                  [true, "Outline"],
                ]}
                onChange={(outline) => patch({ outline })}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-fine text-muted">
                <span>Shadow</span>
                {(style.shadow ?? "none") !== "none" && (
                  <InlineColorChip
                    label="Shadow color"
                    value={style.shadowColor ?? (style.shadow === "glow" ? "#ffffff" : "#000000")}
                    onChange={(hex) => patch({ shadowColor: `${hex}${style.shadow === "glow" ? "a6" : "cc"}` }, true)}
                  />
                )}
              </div>
              <SegmentedChoice<CaptionShadowPreset>
                label="Shadow"
                value={style.shadow ?? "none"}
                options={[
                  ["none", "Off"],
                  ["soft", "Soft"],
                  ["hard", "Hard"],
                  ["glow", "Glow"],
                ]}
                onChange={(shadow) =>
                  patch({
                    shadow,
                    ...(shadow === "glow" ? { shadowColor: "#ffffffa6" } : shadow === "none" ? {} : { shadowColor: "#000000cc" }),
                  })
                }
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
