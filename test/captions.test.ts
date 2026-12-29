import { describe, expect, it } from "vitest";
import { parseVtt, timedWordsForChunk, toVtt, transcriptText } from "../src/shared/transcript";
import { wrapLines } from "../src/shared/textLayout";
import {
  CAPTION_PRESETS,
  DEFAULT_CAPTION_STYLE,
  applyCaptionPreset,
  buildServiceCaptions,
  captionChars,
  captionFontSize,
  captionText,
  captionTimeline,
  resolvedCaptionY,
  wrapCaptionWords,
} from "../src/shared/captions";

const VTT = `WEBVTT

00:00:01.000 --> 00:00:04.000
we try to support an environment

00:00:05.000 --> 00:00:08.000
where people feel comfortable and safe

00:00:20.000 --> 00:00:23.000
and that is the whole idea`;

describe("captionTimeline", () => {
  const cues = new Map([["asset:a", parseVtt(VTT)]]);

  it("places a clip's captions at the clip's position on the finished video", () => {
    // The clip plays the source from 4s to 10s, starting 30s into the video.
    const lines = captionTimeline([{ src: "asset:a", start: 30, dur: 6, trimStart: 4 }], cues, 40);
    expect(lines[0].from).toBeGreaterThanOrEqual(30);
    expect(lines.every((l) => l.to <= 36)).toBe(true);
    expect(lines.map((l) => l.text).join(" ")).toContain("where people feel comfortable");
  });

  it("drops captions for speech the clip has trimmed away", () => {
    const lines = captionTimeline([{ src: "asset:a", start: 0, dur: 10, trimStart: 0 }], cues, 40);
    expect(lines.map((l) => l.text).join(" ")).not.toContain("whole idea");
  });

  it("follows a reorder: the same speech moves with its clip", () => {
    const first = captionTimeline([{ src: "asset:a", start: 0, dur: 5, trimStart: 0 }], cues, 40)[0];
    const moved = captionTimeline([{ src: "asset:a", start: 12, dur: 5, trimStart: 0 }], cues, 40)[0];
    expect(moved.from - first.from).toBeCloseTo(12, 3);
    expect(moved.text).toBe(first.text);
  });

  it("gives clips without a transcript no captions", () => {
    expect(captionTimeline([{ src: "asset:b", start: 0, dur: 5, trimStart: 0 }], cues, 40)).toEqual([]);
  });
});

describe("captionText", () => {
  const frame = { width: 1280, height: 720 };
  const line = { from: 1, to: 3, text: "we try to support an environment where people feel comfortable" };

  it("keeps a bottom caption inside the frame however it wraps", () => {
    const el = captionText(line, DEFAULT_CAPTION_STYLE, frame, "c1");
    expect(el.y).toBeGreaterThan(0.5);
    expect(el.y).toBeLessThan(1);
    expect(el.fontSize).toBe(Math.round(0.055 * 720));
  });

  it("puts a top caption at the top", () => {
    expect(captionText(line, { ...DEFAULT_CAPTION_STYLE, position: "top" }, frame, "c1").y).toBeCloseTo(0.08, 3);
  });

  it("sits lower with a smaller distance from the edge", () => {
    const at = (margin: number) => captionText({ ...line, text: "we try" }, { ...DEFAULT_CAPTION_STYLE, margin }, { width: 1080, height: 1920 }, "c1").y;
    expect(at(0.03)).toBeGreaterThan(at(0.08));
    expect(at(0.08)).toBeGreaterThan(at(0.2));
  });

  it("sizes by the frame's shorter side, so a vertical video's captions are no larger than a wide one's", () => {
    const vertical = captionText(line, DEFAULT_CAPTION_STYLE, { width: 720, height: 1280 }, "c1");
    expect(vertical.fontSize).toBe(Math.round(0.055 * 720));
  });

  it("outlines a caption only when the style asks, in proportion to its size", () => {
    expect(captionText(line, DEFAULT_CAPTION_STYLE, frame, "c1").stroke).toBeUndefined();
    const outlined = { ...DEFAULT_CAPTION_STYLE, outline: true };
    // 0.055 of 720 is a 40px font: a 3px outline, on a vertical video too.
    expect(captionText(line, outlined, frame, "c1").stroke).toEqual({ color: "#000000", width: 3 });
    expect(captionText(line, outlined, { width: 720, height: 1280 }, "c1").stroke).toEqual({ color: "#000000", width: 3 });
  });
});

describe("captionChars", () => {
  const TALK = parseVtt(`WEBVTT

00:00:00.000 --> 00:00:09.000
as a DJ when you start out and when you are progressing you inevitably collaborate with extraordinarily talented people everywhere

00:00:09.000 --> 00:00:15.000
and internationalisation of the infrastructure is where the opportunity fundamentally is`);

  it("never gives a caption more than two lines, at any size, line length or shape", () => {
    const frames = [{ width: 1080, height: 1920 }, { width: 1920, height: 1080 }, { width: 1080, height: 1080 }, { width: 720, height: 1280 }];
    for (const frame of frames) {
      for (const size of [0.035, 0.045, 0.055, 0.07]) {
        for (const maxChars of [22, 32, 44]) {
          const style = { ...DEFAULT_CAPTION_STYLE, size, maxChars };
          const lines = captionTimeline([{ src: "asset:a", start: 0, dur: 15, trimStart: 0 }], new Map([["asset:a", TALK]]), captionChars(style, frame));
          expect(lines.length).toBeGreaterThan(0);
          for (const l of lines) {
            expect(wrapLines(l.text, captionFontSize(style, frame), frame.width).length, `${JSON.stringify({ frame, size, maxChars })} "${l.text}"`).toBeLessThanOrEqual(2);
          }
        }
      }
    }
  });

  it("keeps the chosen line length where it fits", () => {
    expect(captionChars({ ...DEFAULT_CAPTION_STYLE, maxChars: 32 }, { width: 1920, height: 1080 })).toBe(32);
  });
});

describe("transcript text", () => {
  const cues = parseVtt(VTT);

  it("writes WebVTT that reads back the same", () => {
    expect(parseVtt(toVtt(cues))).toEqual(cues);
  });

  it("gives one line per cue with the time it is said", () => {
    expect(transcriptText(cues).split("\n")[1]).toBe("[0:05] where people feel comfortable and safe");
    expect(transcriptText([{ start: 3725, end: 3730, text: "late" }])).toBe("[1:02:05] late");
  });
});

describe("caption presets, word timing, and service export payload", () => {
  it("distributes chunk spans across words proportionally and stays within chunk bounds", () => {
    const words = timedWordsForChunk("Build fast, ship daily!", 1.0, 3.0);
    expect(words.map((w) => w.text)).toEqual(["Build", "fast,", "ship", "daily!"]);
    expect(words[0].start).toBe(1.0);
    expect(words.at(-1)!.end).toBe(3.0);
    for (let i = 0; i < words.length; i++) {
      expect(words[i].end).toBeGreaterThan(words[i].start);
      if (i > 0) expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].end);
    }
    // Punctuated word ("daily!") carries a slightly longer beat than equal-length unpunctuated word.
    expect(words[3].end - words[3].start).toBeGreaterThan(words[0].end - words[0].start);
  });

  it("applies a preset while preserving vertical placement", () => {
    const base = { ...DEFAULT_CAPTION_STYLE, y: 0.65, position: "bottom" as const, margin: 0.35 };
    const styled = applyCaptionPreset(base, "bold-pop");
    expect(styled.preset).toBe("bold-pop");
    expect(styled.fontFamily).toBe("montserrat");
    expect(styled.highlight).toBe("pop");
    expect(styled.highlightColors).toEqual(["#22c55e", "#facc15", "#ef4444"]);
    expect(styled.y).toBe(0.65);
    expect(resolvedCaptionY(styled)).toBe(0.65);
  });

  it("resolves legacy position and margin cleanly when y is absent", () => {
    expect(resolvedCaptionY({ position: "bottom", margin: 0.08 })).toBeCloseTo(0.92, 3);
    expect(resolvedCaptionY({ position: "top", margin: 0.1 })).toBeCloseTo(0.1, 3);
  });

  it("keeps every preset to at most two lines across portrait, square and landscape frames", () => {
    const sample = parseVtt(`WEBVTT

00:00:00.000 --> 00:00:08.000
building fast software around your own operations means shipping what the business actually needs every single week`);
    const frames = [
      { width: 1080, height: 1920 },
      { width: 1920, height: 1080 },
      { width: 1080, height: 1080 },
    ];
    for (const preset of CAPTION_PRESETS) {
      const style = applyCaptionPreset(DEFAULT_CAPTION_STYLE, preset.id);
      for (const frame of frames) {
        const lines = captionTimeline([{ src: "asset:a", start: 0, dur: 8, trimStart: 0 }], new Map([["asset:a", sample]]), captionChars(style, frame));
        expect(lines.length).toBeGreaterThan(0);
        for (const l of lines) {
          expect(wrapCaptionWords(l.words, style, frame).length, `${preset.id} ${frame.width}x${frame.height}`).toBeLessThanOrEqual(2);
        }
      }
    }
  });

  it("compiles styled captions into the render service payload with word timings and line breaks", () => {
    const style = applyCaptionPreset({ ...DEFAULT_CAPTION_STYLE, y: 0.78 }, "yellow-box");
    const lines = captionTimeline(
      [{ src: "asset:a", start: 0, dur: 5, trimStart: 0 }],
      new Map([["asset:a", parseVtt(VTT)]]),
      captionChars(style, { width: 1080, height: 1920 }),
    );
    const track = buildServiceCaptions(lines, style, { width: 1080, height: 1920 });
    expect(track).not.toBeNull();
    expect(track!.style.fontFamily).toBe("anton");
    expect(track!.style.highlight).toBe("pill");
    expect(track!.style.highlightColors).toEqual(["#facc15"]);
    expect(track!.style.activeTextColor).toBe("#000000");
    expect(track!.style.y).toBe(0.78);
    expect(track!.cues.length).toBeGreaterThan(0);
    expect(track!.cues[0].words.length).toBeGreaterThan(0);
  });
});
