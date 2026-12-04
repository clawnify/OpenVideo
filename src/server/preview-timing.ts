/**
 * An Insta360 preview whose picture runs behind its own sound, put right.
 *
 * The camera writes its preview file (.lrv) at 25 frames a second and its
 * index says so: one duration, 40 ms, for every frame. But the camera takes
 * some frames 20 ms apart (on one 30-minute take, 192 frames in its first
 * half minute), so a player that goes by the index shows the picture up to
 * 3.8 s after the sound it was recorded with. The camera also stamps every
 * preview frame with its own clock, in record 52 of the Insta360 trailer at
 * the end of the file. Where the stamps and the index disagree, the index is
 * written again from the stamps: only the picture's frame durations change,
 * with the lengths that follow from them. The footage before the index goes as
 * it is; the trailer after it, which no player reads, is left off.
 *
 * Reading a file takes three reads from its end, never the footage.
 */

import { pieceVerdict, type PieceReader } from "./relay";

const MAGIC = new TextEncoder().encode("8db42d694ccc418790edff439fe026bf");
/** The trailer's footer: its size, a version and the magic, in the file's last bytes. */
const FOOTER = 72;
/** The end of a file read at once: the footer and the trailer's record table. */
const TAIL = 64 * 1024;
/** The trailer's record of the preview's frames: a 16-byte entry each, its stamp (µs) first. */
const PREVIEW_FRAMES = 52;
const ENTRY = 16;
/** How far before the trailer the file's index is looked for: a 30-minute preview's is 0.65 MB. */
const INDEX_WINDOWS = [1 << 20, 16 << 20];
const CONTAINERS = new Set(["moov", "trak", "edts", "mdia", "minf", "stbl"]);

/** Bytes `start` to `end` of a file, both included; null when they can't be read. */
export type ReadBytes = (start: number, end: number) => Promise<Uint8Array | null>;
export type FileSource = { size: number; read: ReadBytes };

/** A file to send as its first `keep` bytes, then `tail`: `size` bytes in all. */
export type PreviewFix = { keep: number; tail: Uint8Array; size: number; lag: number };

/** Bytes of the file couldn't be read: whether it needs the fix is unknown. */
export const UNREADABLE = "unreadable";

/**
 * The fix for a preview whose picture runs behind its sound; null for any
 * other file, or one already in step; UNREADABLE when its bytes couldn't be read.
 */
export async function previewFix({ size, read }: FileSource): Promise<PreviewFix | null | typeof UNREADABLE> {
  if (!(size > FOOTER + 6)) return null;
  const tailStart = Math.max(0, size - TAIL);
  const tail = await read(tailStart, size - 1);
  if (!tail || tail.length !== size - tailStart) return UNREADABLE;
  const foot = tail.subarray(tail.length - FOOTER);
  const at = lastIndexOf(foot, MAGIC);
  if (at < 8) return null;
  const trailerSize = u32le(foot, at - 8);
  if (trailerSize < FOOTER + 6 || trailerSize > size) return null;
  const trailerStart = size - trailerSize;
  const bytes = async (a: number, b: number) => {
    if (a >= tailStart) return tail.subarray(a - tailStart, b - tailStart);
    const got = await read(a, b - 1);
    return got && got.length === b - a ? got : null;
  };
  // Before the footer: the record table's descriptor (format, id 0, size), then the table.
  const descriptor = tail.subarray(tail.length - FOOTER - 6, tail.length - FOOTER);
  const tableSize = u32le(descriptor, 2);
  const tableEnd = size - FOOTER - 6;
  if (descriptor[1] !== 0 || tableSize === 0 || tableEnd - tableSize < trailerStart) return null;
  const table = await bytes(tableEnd - tableSize, tableEnd);
  if (!table) return UNREADABLE;
  let record: [number, number] | null = null;
  for (let off = 0; off + 10 <= table.length; off += 10) {
    if (table[off] === PREVIEW_FRAMES) record = [trailerStart + u32le(table, off + 6), u32le(table, off + 2)];
  }
  if (!record || record[1] < ENTRY * 2 || record[0] + record[1] > size) return null;
  const raw = await bytes(record[0], record[0] + record[1]);
  if (!raw) return UNREADABLE;
  const stamps: number[] = [];
  for (let i = 0; i + ENTRY <= raw.length; i += ENTRY) stamps.push(u32le(raw, i) + u32le(raw, i + 4) * 2 ** 32);

  // The index is the box just before the trailer, or before the box the camera wraps it in.
  for (const window of INDEX_WINDOWS) {
    const from = Math.max(0, trailerStart - window);
    const before = await bytes(from, trailerStart);
    if (!before) return UNREADABLE;
    const wrap = wrapperStart(before, size - from);
    const p = boxEndingAt(before.subarray(0, wrap), "moov");
    if (p < 0) {
      if (from === 0) return null;
      continue;
    }
    const keep = from + p;
    const fixed = fixIndex(before.subarray(p, wrap), stamps, keep);
    return fixed && { keep, tail: fixed.moov, size: keep + fixed.moov.length, lag: fixed.lag };
  }
  return null;
}

/**
 * Bytes of a Drive file through the readers that bring its pieces in: each
 * range from the first that serves exactly it, as the relay takes them.
 */
export function readThrough(readers: PieceReader[], size: number): ReadBytes {
  return async (start, end) => {
    for (const reader of readers) {
      const res = await reader(start, end, AbortSignal.timeout(60_000)).catch(() => null);
      if (res && pieceVerdict(res.status, res.headers.get("content-type"), res.headers.get("content-range"), { start, end }, size) === "ok") {
        return new Uint8Array(await res.arrayBuffer());
      }
      await res?.body?.cancel().catch(() => {});
    }
    return null;
  };
}

/**
 * A reader of the corrected file, `fix.size` bytes long, from a reader of the
 * file in Drive (`size` bytes): its first `fix.keep` bytes from Drive, then
 * the corrected index. An answer from Drive that isn't the piece asked for
 * goes back as it came, so the relay judges it as it would any other.
 */
export function fixedReader(read: PieceReader, fix: PreviewFix, size: number): PieceReader {
  return async (start, end, signal) => {
    const tail = fix.tail.subarray(Math.max(0, start - fix.keep), Math.max(0, end - fix.keep + 1));
    let head: ReadableStream<Uint8Array> | null = null;
    let type = "video/mp4";
    if (start < fix.keep) {
      const to = Math.min(end, fix.keep - 1);
      const res = await read(start, to, signal);
      if (!res) return null;
      if (pieceVerdict(res.status, res.headers.get("content-type"), res.headers.get("content-range"), { start, end: to }, size) !== "ok" || !res.body) {
        return res;
      }
      head = res.body;
      type = res.headers.get("content-type") ?? type;
    }
    let body: ReadableStream<Uint8Array>;
    if (!head) {
      body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(tail);
          c.close();
        },
      });
    }
    else if (!tail.length) body = head;
    else {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      body = readable;
      void head
        .pipeTo(writable, { preventClose: true })
        .then(async () => {
          const w = writable.getWriter();
          await w.write(tail);
          await w.close();
        })
        .catch((e) => writable.abort(e).catch(() => {}));
    }
    return new Response(body, { status: 206, headers: { "content-type": type, "content-range": `bytes ${start}-${end}/${fix.size}` } });
  };
}

type Box = { type: string; large: boolean; body: Uint8Array; kids?: Box[] };

/**
 * The file's index (a `moov` box) with the picture's frame durations taken
 * from the camera's stamps; null when they already agree, the stamps aren't
 * this picture's frames, or the index is laid out in a way this doesn't write.
 * `moovAt` is where the index starts in the file: every frame must come before.
 */
export function fixIndex(moov: Uint8Array, stampsUs: number[], moovAt: number): { moov: Uint8Array; lag: number } | null {
  const [root] = parseBoxes(moov);
  if (!root || root.type !== "moov" || !root.kids) return null;
  const mvhd = child(root, "mvhd");
  const traks = root.kids.filter((b) => b.type === "trak");
  const handler = (t: Box) => {
    const hdlr = child(child(t, "mdia"), "hdlr");
    return hdlr && hdlr.body.length >= 12 ? text(hdlr.body.subarray(8, 12)) : "";
  };
  const video = traks.filter((t) => handler(t) === "vide");
  if (!mvhd || video.length !== 1) return null;
  const trak = video[0];
  const mdia = child(trak, "mdia"), tkhd = child(trak, "tkhd");
  const mdhd = child(mdia, "mdhd"), stbl = child(child(mdia, "minf"), "stbl");
  const stts = child(stbl, "stts");
  if (!tkhd || !mdhd || !stts || !stbl) return null;
  // Every frame of every track must lie before the index: what comes after it is left off.
  for (const t of traks) {
    const s = child(child(child(t, "mdia"), "minf"), "stbl");
    const last = s && lastChunkOffset(s);
    if (last === null || last === undefined || last >= moovAt) return null;
  }

  const scale = header(mdhd).timescale;
  const old = sttsTimes(stts.body);
  if (!scale || !old) return null;
  const n = old.length - 1; // frames; old[n] is where the last one ends
  if (stampsUs.length < n || n < 2) return null;
  const step = median(old.slice(1).map((t, i) => t - old[i]));
  const stampStep = median(stampsUs.slice(1, n).map((s, i) => s - stampsUs[i]));
  // The stamps must be this picture's frames: one each, as far apart as the index says.
  if (!(Math.abs((stampStep * scale) / 1e6 - step) <= step * 0.1)) return null;
  const times = stampsUs.slice(0, n).map((s) => Math.round(((s - stampsUs[0]) * scale) / 1e6));
  const lastDur = stampsUs.length > n ? Math.round(((stampsUs[n] - stampsUs[n - 1]) * scale) / 1e6) : step;
  times.push(times[n - 1] + lastDur);
  for (let k = 1; k <= n; k++) if (!(times[k] > times[k - 1])) return null;
  let worst = 0;
  for (let k = 0; k <= n; k++) worst = Math.max(worst, Math.abs(old[k] - times[k]));
  if (worst <= step / 2) return null; // in step already

  // The picture must come out closer to its sound's length than it was.
  const sound = traks.find((t) => handler(t) === "soun");
  const soundMdhd = sound && child(child(sound, "mdia"), "mdhd");
  if (soundMdhd) {
    const h = header(soundMdhd);
    const seconds = h.timescale ? h.duration / h.timescale : NaN;
    if (!(Math.abs(times[n] / scale - seconds) < Math.abs(old[n] / scale - seconds))) return null;
  }

  // The new durations, as runs of equal ones.
  const runs: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const d = times[k + 1] - times[k];
    if (runs.length && runs[runs.length - 1][1] === d) runs[runs.length - 1][0]++;
    else runs.push([1, d]);
  }
  const sttsBody = new Uint8Array(8 + runs.length * 8);
  const v = new DataView(sttsBody.buffer);
  v.setUint32(4, runs.length);
  runs.forEach(([count, d], i) => (v.setUint32(8 + i * 8, count), v.setUint32(12 + i * 8, d)));
  stts.body = sttsBody;

  const movieScale = header(mvhd).timescale;
  if (!movieScale) return null;
  const length = Math.round((times[n] * movieScale) / scale);
  if (!setDuration(mdhd, times[n]) || !setDuration(tkhd, length)) return null;
  const edts = child(trak, "edts");
  if (edts) {
    const elst = child(edts, "elst");
    if (!elst || !setSingleEdit(elst, length)) return null;
  }
  const longest = Math.max(...traks.map((t) => header(child(t, "tkhd")!).duration));
  if (!setDuration(mvhd, longest)) return null;
  return { moov: writeBox(root), lag: Math.max(0, ...old.map((t, k) => (t - times[k]) / scale)) };
}

function parseBoxes(b: Uint8Array): Box[] {
  const out: Box[] = [];
  let i = 0;
  while (i + 8 <= b.length) {
    let size = u32be(b, i), head = 8;
    const type = text(b.subarray(i + 4, i + 8));
    if (size === 1) {
      if (i + 16 > b.length) return [];
      size = u32be(b, i + 8) * 2 ** 32 + u32be(b, i + 12);
      head = 16;
    } else if (size === 0) size = b.length - i;
    if (size < head || i + size > b.length) return [];
    const body = b.subarray(i + head, i + size);
    const box: Box = { type, large: head === 16, body };
    if (CONTAINERS.has(type)) box.kids = parseBoxes(body);
    out.push(box);
    i += size;
  }
  return out;
}

function writeBox(box: Box): Uint8Array {
  const body = box.kids ? concat(box.kids.map(writeBox)) : box.body;
  const large = box.large || body.length + 8 > 0xffffffff;
  const head = new Uint8Array(large ? 16 : 8);
  const v = new DataView(head.buffer);
  const size = body.length + head.length;
  if (large) {
    v.setUint32(0, 1);
    v.setUint32(8, Math.floor(size / 2 ** 32));
    v.setUint32(12, size >>> 0);
  } else v.setUint32(0, size);
  head.set(new TextEncoder().encode(box.type), 4);
  return concat([head, body]);
}

const child = (b: Box | undefined, type: string) => b?.kids?.find((k) => k.type === type);

/** A movie, track or media header's timescale (none for a track header) and duration. */
function header(b: Box): { timescale: number; duration: number } {
  const v = new DataView(b.body.buffer, b.body.byteOffset, b.body.byteLength);
  const long = b.body[0] === 1;
  if (b.type === "tkhd") return { timescale: 0, duration: long ? u64(v, 28) : v.getUint32(20) };
  return long ? { timescale: v.getUint32(20), duration: u64(v, 24) } : { timescale: v.getUint32(12), duration: v.getUint32(16) };
}

function setDuration(b: Box, duration: number): boolean {
  const v = new DataView(b.body.buffer, b.body.byteOffset, b.body.byteLength);
  const long = b.body[0] === 1;
  const at = b.type === "tkhd" ? (long ? 28 : 20) : long ? 24 : 16;
  if (long) {
    v.setUint32(at, Math.floor(duration / 2 ** 32));
    v.setUint32(at + 4, duration >>> 0);
  } else {
    if (duration > 0xffffffff) return false;
    v.setUint32(at, duration);
  }
  return true;
}

/** An edit list of one edit from the start of the media: its length set; any other shape is refused. */
function setSingleEdit(elst: Box, duration: number): boolean {
  const v = new DataView(elst.body.buffer, elst.body.byteOffset, elst.body.byteLength);
  const long = elst.body[0] === 1;
  if (elst.body.length < 8 || v.getUint32(4) !== 1) return false;
  const mediaTime = long ? u64(v, 16) : v.getInt32(12);
  if (mediaTime !== 0) return false;
  if (long) {
    v.setUint32(8, Math.floor(duration / 2 ** 32));
    v.setUint32(12, duration >>> 0);
  } else {
    if (duration > 0xffffffff) return false;
    v.setUint32(8, duration);
  }
  return true;
}

/** Where each frame starts by the index, and where the last one ends; null when unreadable. */
function sttsTimes(body: Uint8Array): number[] | null {
  if (body.length < 8) return null;
  const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const entries = v.getUint32(4);
  if (body.length < 8 + entries * 8) return null;
  const times = [0];
  for (let e = 0; e < entries; e++) {
    const count = v.getUint32(8 + e * 8), d = v.getUint32(12 + e * 8);
    for (let k = 0; k < count; k++) times.push(times[times.length - 1] + d);
  }
  return times;
}

/** The furthest chunk a track's frames start in, from its chunk offsets. */
function lastChunkOffset(stbl: Box): number | null {
  const co = child(stbl, "stco") ?? child(stbl, "co64");
  if (!co || co.body.length < 8) return null;
  const v = new DataView(co.body.buffer, co.body.byteOffset, co.body.byteLength);
  const n = v.getUint32(4), wide = co.type === "co64";
  if (co.body.length < 8 + n * (wide ? 8 : 4)) return null;
  let last = 0;
  for (let i = 0; i < n; i++) last = Math.max(last, wide ? u64(v, 8 + i * 8) : v.getUint32(8 + i * 4));
  return last;
}

/**
 * Where the camera's `inst` box starts, when one in the last bytes of `b` runs
 * `toEnd` bytes from `b`'s start to the file's end (the trailer sits inside it);
 * else `b`'s length, where the trailer itself starts.
 */
function wrapperStart(b: Uint8Array, toEnd: number): number {
  for (let q = b.length - 8; q >= Math.max(0, b.length - 64); q--) {
    if (text(b.subarray(q + 4, q + 8)) !== "inst") continue;
    const size = u32be(b, q);
    if (size === toEnd - q || (size === 1 && q + 16 <= b.length && u32be(b, q + 8) * 2 ** 32 + u32be(b, q + 12) === toEnd - q)) return q;
  }
  return b.length;
}

/** The start of the one box of `type` that ends exactly where `b` does; -1 if none. */
function boxEndingAt(b: Uint8Array, type: string): number {
  const want = new TextEncoder().encode(type);
  for (let p = 0; p + 8 <= b.length; p++) {
    if (b[p + 4] !== want[0] || b[p + 5] !== want[1] || b[p + 6] !== want[2] || b[p + 7] !== want[3]) continue;
    const size = u32be(b, p);
    if (size === b.length - p) return p;
    if (size === 1 && p + 16 <= b.length && u32be(b, p + 8) * 2 ** 32 + u32be(b, p + 12) === b.length - p) return p;
  }
  return -1;
}

function lastIndexOf(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = hay.length - needle.length; i >= 0; i--) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u64 = (v: DataView, i: number) => v.getUint32(i) * 2 ** 32 + v.getUint32(i + 4);
const text = (b: Uint8Array) => String.fromCharCode(...b);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) (out.set(p, i), (i += p.length));
  return out;
}
