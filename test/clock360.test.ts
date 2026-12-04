import { describe, expect, it } from "vitest";
import { clockOffset, firstFrameStamp, type StampSource } from "../src/server/clock360";

const MAGIC = new TextEncoder().encode("8db42d694ccc418790edff439fe026bf");

function varint(n: number): number[] {
  const out: number[] = [];
  do {
    const low = n % 128;
    n = Math.floor(n / 128);
    out.push(n > 0 ? low | 0x80 : low);
  } while (n > 0);
  return out;
}
const text = (field: number, s: string) => {
  const b = [...new TextEncoder().encode(s)];
  return [...varint(field * 8 + 2), ...varint(b.length), ...b];
};
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

/** A file laid out as an Insta360 camera writes one: footage, then records, their table and the footer. */
function cameraFile(o: { stamp?: number; footage?: number; after?: number }): Uint8Array {
  const meta = [
    ...text(2, "Insta360 X6"),
    ...(o.stamp === undefined ? [] : [...varint(24 * 8), ...varint(o.stamp)]),
    ...varint(25 * 8 + 1), 0, 0, 0, 0, 0, 0, 0x2e, 0x40, // a double, skipped
    ...text(5, "2_1.0_0.0_0.0"),
  ];
  const other = new Array(o.after ?? 100).fill(7); // a record after the metadata, like the motion data
  const table = [1, 0, ...u32(meta.length), ...u32(0), 3, 0, ...u32(other.length), ...u32(meta.length)];
  const head = [...meta, ...other, ...table, 0, 0, ...u32(table.length)];
  const size = head.length + 72;
  const footer = [...new Array(32).fill(0), ...u32(size), ...u32(3), ...MAGIC];
  return new Uint8Array([...new Array(o.footage ?? 1000).fill(0), ...head, ...footer]);
}

function source(file: Uint8Array, reads: [number, number][] = []): StampSource {
  return {
    size: file.length,
    read: async (a, b) => {
      reads.push([a, b]);
      return file.slice(a, b + 1);
    },
  };
}

describe("first-frame stamp", () => {
  it("reads it from the file's end, past a sub-message", async () => {
    const reads: [number, number][] = [];
    expect(await firstFrameStamp(source(cameraFile({ stamp: 1_733_222_444_555_666 }), reads))).toBe(1_733_222_444_555_666);
    expect(reads).toHaveLength(1); // all of a small trailer is in the first read
  });

  it("reads a metadata record far from the end with one more small read, never the footage", async () => {
    const file = cameraFile({ stamp: 42_000_000, footage: 5_000_000, after: 200_000 });
    const reads: [number, number][] = [];
    expect(await firstFrameStamp(source(file, reads))).toBe(42_000_000);
    expect(reads).toHaveLength(2);
    expect(reads.every(([a, b]) => a >= 5_000_000 && b - a < 70_000)).toBe(true);
  });

  it("has none in a file without the trailer, or a metadata record without the field", async () => {
    expect(await firstFrameStamp(source(new Uint8Array(5000)))).toBeNull();
    expect(await firstFrameStamp(source(cameraFile({})))).toBeNull();
  });

  it("has none when the bytes can't be read whole", async () => {
    const file = cameraFile({ stamp: 5 });
    expect(await firstFrameStamp({ size: file.length, read: async () => null })).toBeNull();
    expect(await firstFrameStamp({ size: file.length, read: async (a, b) => file.slice(a, b) })).toBeNull();
  });
});

describe("clock offset", () => {
  it("moves a preview time to the original's: an original that started 3.4 s later is 3.4 s behind", async () => {
    const preview = source(cameraFile({ stamp: 1_000_000_000 }));
    const original = source(cameraFile({ stamp: 1_003_400_000 }));
    expect(await clockOffset(preview, original)).toBe(-3.4);
  });

  it("is unknown when either file has no stamp, or they are further apart than one take", async () => {
    const stamped = source(cameraFile({ stamp: 1_000_000_000 }));
    expect(await clockOffset(source(cameraFile({})), stamped)).toBeNull();
    expect(await clockOffset(stamped, source(cameraFile({ stamp: 1_000_000_000 + 60_000_000 })))).toBeNull();
  });
});
