// A synthetic Insta360 preview file, laid out as the camera writes one: footage,
// its index (moov) after it, then the camera's own `inst` box holding the
// trailer, whose record 52 stamps every preview frame. The index says `frames`
// frames 40 ms apart; the stamps say when each was taken. No real footage.

const MAGIC = new TextEncoder().encode("8db42d694ccc418790edff439fe026bf");
const be = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const ascii = (s) => [...new TextEncoder().encode(s)];
const full = () => [0, 0, 0, 0];
const box = (type, ...body) => {
  const b = body.flat();
  return [...be(b.length + 8), ...ascii(type), ...b];
};

function trak({ handler, scale, frames, delta, movieScale, offset }) {
  const duration = frames * delta;
  const length = Math.round((duration * movieScale) / scale);
  return box(
    "trak",
    box("tkhd", full(), be(0), be(0), be(1), be(0), be(length), new Array(60).fill(0)),
    box("edts", box("elst", full(), be(1), be(length), be(0), be(0x00010000))),
    box(
      "mdia",
      box("mdhd", full(), be(0), be(0), be(scale), be(duration), be(0)),
      box("hdlr", full(), be(0), ascii(handler), new Array(12).fill(0), [0]),
      box("minf", box("stbl", box("stts", full(), be(1), be(frames), be(delta)), box("stco", full(), be(1), be(offset)))),
    ),
  );
}

/** Stamps (ms) 40 apart, except `short` frames from frame 5 on, taken 20 ms apart. */
export const stamps = (n, short) => {
  const out = [0];
  for (let k = 1; k < n; k++) out.push(out[k - 1] + (k >= 5 && k < 5 + short ? 20 : 40));
  return out;
};

/**
 * `{ bytes, keep }`: the file, and where its index starts. `footage` bytes of
 * footage (each byte its offset mod 251, so a misplaced piece shows), sound
 * `soundS` long. `chunkAfterIndex` puts a frame after the index; `noTrailer`
 * leaves the camera's trailer off.
 */
export function cameraFile({ frames, stampsMs, soundS, footage = 4000, chunkAfterIndex = false, noTrailer = false }) {
  const mdat = new Uint8Array(footage + 8);
  mdat.set([...be(footage + 8), ...ascii("mdat")]);
  for (let i = 0; i < footage; i++) mdat[8 + i] = i % 251;
  const ftyp = box("ftyp", ascii("isom"), be(0));
  const keep = ftyp.length + mdat.length;
  const movieScale = 1000;
  const moov = box(
    "moov",
    box("mvhd", full(), be(0), be(0), be(movieScale), be(frames * 40), new Array(80).fill(0)),
    trak({ handler: "vide", scale: 2500, frames, delta: 100, movieScale, offset: chunkAfterIndex ? keep + 10 : 40 }),
    trak({ handler: "soun", scale: 48000, frames: Math.round((soundS * 48000) / 1024), delta: 1024, movieScale, offset: 60 }),
  );
  let inst = [];
  if (!noTrailer) {
    const t0 = 1_364_404_637;
    const record = stampsMs.flatMap((ms) => {
      const us = t0 + Math.round(ms * 1000);
      return [...le(us % 2 ** 32), ...le(Math.floor(us / 2 ** 32)), ...new Array(8).fill(0)];
    });
    const table = [52, 0, ...le(record.length), ...le(0)];
    const body = [...record, ...table, 0, 0, ...le(table.length)];
    const trailer = [...body, ...new Array(32).fill(0), ...le(body.length + 72), ...le(3), ...MAGIC];
    inst = [...be(8 + 10 + trailer.length), ...ascii("inst"), ...new Array(10).fill(0), ...trailer];
  }
  const bytes = new Uint8Array(keep + moov.length + inst.length);
  bytes.set(ftyp, 0);
  bytes.set(mdat, ftyp.length);
  bytes.set(moov, keep);
  bytes.set(inst, keep + moov.length);
  return { bytes, keep };
}

/** The picture's frame durations (runs of [count, duration]) in an index. */
export function pictureRuns(moov) {
  for (let i = 0; i + 8 <= moov.length; i++) {
    if (String.fromCharCode(...moov.subarray(i + 4, i + 8)) !== "stts") continue;
    const v = new DataView(moov.buffer, moov.byteOffset);
    const runs = [];
    for (let e = 0; e < v.getUint32(i + 12); e++) runs.push([v.getUint32(i + 16 + e * 8), v.getUint32(i + 20 + e * 8)]);
    return runs;
  }
  return null;
}
