/**
 * Where a moment of an Insta360 preview is in its camera original.
 *
 * The camera writes the two files of a take (the .lrv preview and the .insv
 * original) side by side, but they don't start on the same frame: on one X6
 * take the original began 3.4 s after its preview, so a moment picked on the
 * preview and rendered at the same time from the original came out 3.4 s late
 * (found by matching a render's frames to the preview's). Each file's Insta360
 * trailer stamps its first frame with the camera's clock (field 24 of the
 * metadata record, in microseconds, as the renderer reads it), so a moment's
 * time in the original is its time in the preview plus the preview's stamp
 * minus the original's.
 *
 * Reading a stamp takes the file's last bytes and its metadata record: two or
 * three small reads, never the footage. A file without the trailer has no
 * stamp; a preview may not carry one, since the camera writes it as a proxy.
 */

const MAGIC = new TextEncoder().encode("8db42d694ccc418790edff439fe026bf");
/** The trailer's footer: its size, a version and the magic, in the file's last bytes. */
const FOOTER = 72;
/** The end of a file read at once: the footer, the record table and often the metadata record. */
const TAIL = 64 * 1024;
const METADATA_RECORD = 1;
const FIRST_FRAME_FIELD = 24;
/** Two files of one take that seem further apart than this were read wrong. */
const MAX_OFFSET_S = 30;

/** Bytes `start` to `end` of a file, both included; null when they can't be read. */
export type ReadBytes = (start: number, end: number) => Promise<Uint8Array | null>;

/** A file to read a stamp from: its size and a way to read its bytes. */
export type StampSource = { size: number; read: ReadBytes };

function lastIndexOf(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = hay.length - needle.length; i >= 0; i--) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** The first scalar of one top-level field of a protobuf message, if it is a varint. */
function varintField(data: Uint8Array, want: number): number | null {
  let i = 0;
  const varint = (): number | null => {
    let v = 0, m = 1;
    while (i < data.length) {
      const b = data[i++];
      v += (b & 0x7f) * m;
      if (!(b & 0x80)) return v;
      m *= 128;
    }
    return null;
  };
  while (i < data.length) {
    const key = varint();
    if (key === null) return null;
    const field = Math.floor(key / 8), wire = key % 8;
    if (wire === 0) {
      const v = varint();
      if (v === null) return null;
      if (field === want) return v;
    } else if (wire === 1) i += 8;
    else if (wire === 2) {
      const n = varint();
      if (n === null) return null;
      i += n;
    } else if (wire === 5) i += 4;
    else return null;
  }
  return null;
}

/** The camera-clock time of a file's first frame, in microseconds; null when the file carries none. */
export async function firstFrameStamp({ size, read }: StampSource): Promise<number | null> {
  if (!(size > FOOTER + 6)) return null;
  const tailStart = Math.max(0, size - TAIL);
  const tail = await read(tailStart, size - 1);
  if (!tail || tail.length !== size - tailStart) return null;
  // Bytes [a, b) of the file, from the tail when it holds them.
  const bytes = async (a: number, b: number) => {
    if (a >= tailStart) return tail.subarray(a - tailStart, b - tailStart);
    const got = await read(a, b - 1);
    return got && got.length === b - a ? got : null;
  };
  const foot = tail.subarray(tail.length - FOOTER);
  const at = lastIndexOf(foot, MAGIC);
  if (at < 8) return null;
  const trailerSize = new DataView(foot.buffer, foot.byteOffset + at - 8, 4).getUint32(0, true);
  if (trailerSize < FOOTER + 6 || trailerSize > size) return null;
  const trailerStart = size - trailerSize;
  // Before the footer: the record table's descriptor (format, id 0, size), then the table itself.
  const descriptor = new DataView(tail.buffer, tail.byteOffset + tail.length - FOOTER - 6, 6);
  const tableSize = descriptor.getUint32(2, true);
  const tableEnd = size - FOOTER - 6;
  if (descriptor.getUint8(1) !== 0 || tableSize === 0 || tableEnd - tableSize < trailerStart) return null;
  const table = await bytes(tableEnd - tableSize, tableEnd);
  if (!table) return null;
  const entries = new DataView(table.buffer, table.byteOffset, table.byteLength);
  for (let off = 0; off + 10 <= table.length; off += 10) {
    if (entries.getUint8(off) !== METADATA_RECORD) continue;
    const length = entries.getUint32(off + 2, true), start = trailerStart + entries.getUint32(off + 6, true);
    if (length === 0 || start + length > size) return null;
    const record = await bytes(start, start + length);
    const stamp = record && varintField(record, FIRST_FRAME_FIELD);
    return stamp ? stamp : null;
  }
  return null;
}

/**
 * Seconds to add to a time in the preview to get the same moment in the
 * original; null when either file has no stamp or they disagree past belief.
 */
export async function clockOffset(preview: StampSource, original: StampSource): Promise<number | null> {
  const [p, o] = await Promise.all([firstFrameStamp(preview), firstFrameStamp(original)]);
  if (p === null || o === null) return null;
  const seconds = (p - o) / 1e6;
  return Math.abs(seconds) <= MAX_OFFSET_S ? Math.round(seconds * 1000) / 1000 : null;
}
