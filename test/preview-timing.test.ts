import { describe, expect, it } from "vitest";
import { fixedReader, previewFix, readThrough, UNREADABLE, type FileSource, type PreviewFix } from "../src/server/preview-timing";

// @ts-expect-error a plain-JS helper shared with the end-to-end run
import { cameraFile, stamps } from "./camera-file.mjs";

function source(bytes: Uint8Array, reads: [number, number][] = []): FileSource {
  return {
    size: bytes.length,
    read: async (a, b) => {
      reads.push([a, b]);
      return bytes.slice(a, b + 1);
    },
  };
}

/** The picture's frame durations (in its own timescale) and lengths in the index `moov`. */
function indexOf(moov: Uint8Array) {
  const find = (type: string, from = 0) => {
    for (let i = from; i + 8 <= moov.length; i++) if (String.fromCharCode(...moov.subarray(i + 4, i + 8)) === type) return i;
    return -1;
  };
  const v = new DataView(moov.buffer, moov.byteOffset);
  const stts = find("stts");
  const runs: [number, number][] = [];
  for (let e = 0; e < v.getUint32(stts + 12); e++) runs.push([v.getUint32(stts + 16 + e * 8), v.getUint32(stts + 20 + e * 8)]);
  return {
    runs,
    mdhd: v.getUint32(find("mdhd") + 8 + 16),
    tkhd: v.getUint32(find("tkhd") + 8 + 20),
    elst: v.getUint32(find("elst") + 8 + 8),
    mvhd: v.getUint32(find("mvhd") + 8 + 16),
  };
}

describe("preview fix", () => {
  it("puts the picture's frame times right from the camera's stamps, reading only the file's end", async () => {
    // 200 frames: 10 taken 20 ms apart, so the index puts the picture 0.2 s late; the sound is 7.8 s.
    const file = cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8, footage: 3_000_000 });
    const reads: [number, number][] = [];
    const fix = (await previewFix(source(file.bytes, reads))) as PreviewFix;
    expect(fix.keep).toBe(file.keep);
    expect(fix.size).toBe(fix.keep + fix.tail.length);
    expect(fix.lag).toBeCloseTo(0.2, 3);
    const index = indexOf(fix.tail);
    expect(index.runs).toEqual([[4, 100], [10, 50], [186, 100]]);
    expect(index.mdhd).toBe(4 * 100 + 10 * 50 + 186 * 100); // 7.8 s at 2500
    expect(index.tkhd).toBe(7800);
    expect(index.elst).toBe(7800);
    expect(index.mvhd).toBe(7808); // the sound's 7.808 s, the longer track now
    // Only the file's last megabyte or so: the index, the trailer and the footer.
    expect(reads.every(([a]) => a >= file.bytes.length - 1_100_000)).toBe(true);
    expect(reads.length).toBeLessThanOrEqual(3);
  });

  it("leaves a preview already in step, and stamps that aren't this picture's frames", async () => {
    expect(await previewFix(source(cameraFile({ frames: 200, stampsMs: stamps(200, 0), soundS: 8 }).bytes))).toBeNull();
    // An original's exposures, 20 ms apart throughout: not one stamp a preview frame.
    const original = Array.from({ length: 400 }, (_, k) => k * 20);
    expect(await previewFix(source(cameraFile({ frames: 200, stampsMs: original, soundS: 8 }).bytes))).toBeNull();
    expect(await previewFix(source(cameraFile({ frames: 200, stampsMs: stamps(150, 10), soundS: 7.8 }).bytes))).toBeNull();
  });

  it("leaves a file without the camera's trailer, or with a frame after its index", async () => {
    const reads: [number, number][] = [];
    expect(await previewFix(source(cameraFile({ frames: 200, stampsMs: [], soundS: 8, noTrailer: true }).bytes, reads))).toBeNull();
    expect(reads).toHaveLength(1);
    expect(await previewFix(source(cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8, chunkAfterIndex: true }).bytes))).toBeNull();
  });

  it("doesn't put the picture further from its sound", async () => {
    // Sound as long as the index says the picture is: the stamps would pull them apart.
    expect(await previewFix(source(cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 8 }).bytes))).toBeNull();
  });

  it("says when the bytes it needs couldn't be read", async () => {
    const { bytes } = cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8, footage: 300_000 });
    expect(await previewFix({ size: bytes.length, read: async () => null })).toBe(UNREADABLE);
    let n = 0;
    expect(await previewFix({ size: bytes.length, read: async (a, b) => (n++ === 0 ? bytes.slice(a, b + 1) : null) })).toBe(UNREADABLE);
  });
});

/** A Drive reader of `bytes`: exactly the range asked for, as Drive answers one. */
const drive =
  (bytes: Uint8Array, answer?: (start: number, end: number) => Response | null) =>
  async (start: number, end: number) =>
    answer?.(start, end) ??
    new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: { "content-type": "video/mp4", "content-range": `bytes ${start}-${end}/${bytes.length}` },
    });

describe("the corrected file, piece by piece", () => {
  it("is the file up to its index, then the new index, in any pieces", async () => {
    const { bytes } = cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8, footage: 300_000 });
    const fix = (await previewFix({ size: bytes.length, read: readThrough([drive(bytes)], bytes.length) })) as PreviewFix;
    const want = Buffer.concat([bytes.subarray(0, fix.keep), fix.tail]);
    const read = fixedReader(drive(bytes), fix, bytes.length);
    const signal = new AbortController().signal;
    for (const cut of [1000, fix.keep - 5, fix.keep, fix.keep + 7]) {
      const got: Uint8Array[] = [];
      for (const [a, b] of [[0, cut - 1], [cut, fix.size - 1]] as const) {
        const res = (await read(a, b, signal))!;
        expect(res.status).toBe(206);
        expect(res.headers.get("content-range")).toBe(`bytes ${a}-${b}/${fix.size}`);
        got.push(new Uint8Array(await res.arrayBuffer()));
      }
      expect(Buffer.concat(got).equals(Buffer.from(want))).toBe(true);
    }
  });

  it("hands Drive's refusals and hiccups back as they came", async () => {
    const { bytes } = cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8 });
    const fix = (await previewFix(source(bytes))) as PreviewFix;
    const page = new Response("<title>Quota exceeded</title>", { status: 200, headers: { "content-type": "text/html" } });
    expect(await fixedReader(drive(bytes, () => page), fix, bytes.length)(0, 99, new AbortController().signal)).toBe(page);
    expect(await fixedReader(async () => null, fix, bytes.length)(0, 99, new AbortController().signal)).toBeNull();
    // The new index alone needs no read of Drive.
    const tailOnly = await fixedReader(async () => null, fix, bytes.length)(fix.keep, fix.size - 1, new AbortController().signal);
    expect(new Uint8Array(await tailOnly!.arrayBuffer())).toEqual(fix.tail);
  });
});
