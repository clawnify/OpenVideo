import { describe, expect, it } from "vitest";
import { momentFor, notRenderedLine, renderIds, withRenders, type RenderedMoment } from "../src/shared/render360";

const cut = (elements: object[]) => ({ output: { width: 1080, height: 1920, fps: 30 }, main: { elements } }) as never as {
  main: { elements: { type: string; src: string; trimStart?: number; trimEnd?: number; duration?: number; render360?: { id: string } }[] };
};
const done = (id: string, start: number, end: number, asset = `a-${id}`): RenderedMoment => ({ id, status: "done", start, end, asset_id: asset });
const renders = (...rs: RenderedMoment[]) => new Map(rs.map((r) => [r.id, r]));

describe("360 clips rendered from the editor", () => {
  it("renders the clip with a second either side, within the preview", () => {
    expect(momentFor(12, 6)).toEqual({ start: 11, end: 19 });
    expect(momentFor(0.4, 6, 6.8)).toEqual({ start: 0, end: 6.8 });
    expect(momentFor(10, 118)).toEqual({ start: 9, end: 129 });
    expect(momentFor(10, 118.5), "longer than the service renders").toBeNull();
  });

  it("plays a rendered clip from its render, at the same moment", () => {
    const edl = cut([
      { id: "a", type: "video", src: "asset:mp4", trimStart: 3, duration: 2 },
      { id: "b", type: "video", src: "asset:lrv", trimStart: 12, duration: 6, render360: { id: "r1" }, crop: { x: 0.1, y: 0, w: 0.8, h: 1 } },
    ]);
    const { edl: out, notRendered } = withRenders(edl, renders(done("r1", 11, 19)));
    expect(notRendered).toEqual([]);
    expect(out.main.elements[0]).toBe(edl.main.elements[0]);
    expect(out.main.elements[1]).toEqual({ id: "b", type: "video", src: "asset:a-r1", trimStart: 1, duration: 6, crop: { x: 0.1, y: 0, w: 0.8, h: 1 } });
    expect(edl.main.elements[1].src, "the cut itself is left as it was").toBe("asset:lrv");
  });

  it("follows a trim within the handles without rendering again", () => {
    const edl = cut([{ type: "video", src: "asset:lrv", trimStart: 11.5, duration: 7, render360: { id: "r1" } }]);
    expect(withRenders(edl, renders(done("r1", 11, 19))).edl.main.elements[0]).toMatchObject({ trimStart: 0.5, duration: 7 });
  });

  it("names the clips that can't play from their render yet, and why", () => {
    const edl = cut([
      { type: "video", src: "asset:lrv", trimStart: 12, duration: 6, render360: { id: "busy" } },
      { type: "video", src: "asset:lrv", trimStart: 12, duration: 6, render360: { id: "bad" } },
      { type: "video", src: "asset:lrv", trimStart: 9, duration: 6, render360: { id: "r1" } },
      { type: "video", src: "asset:lrv", trimStart: 12, trimEnd: 3, render360: { id: "r1" } },
      { type: "video", src: "asset:lrv", trimStart: 12, duration: 6, render360: { id: "gone" } },
    ]);
    const { edl: out, notRendered } = withRenders(
      edl,
      renders({ ...done("busy", 11, 19), status: "running", asset_id: null }, { ...done("bad", 11, 19), status: "failed" }, done("r1", 11, 19)),
    );
    expect(notRendered).toEqual([
      { i: 0, why: "rendering" },
      { i: 1, why: "failed" },
      { i: 2, why: "outside" },
      { i: 3, why: "outside" },
      { i: 4, why: "missing" },
    ]);
    expect(out, "nothing to swap").toBe(edl);
    expect(notRenderedLine(2, "outside")).toBe("Clip 3 was trimmed past its 360 render. Render it again, then export.");
  });

  it("lists each render a cut names once", () => {
    const edl = cut([
      { type: "video", src: "asset:lrv", render360: { id: "r1" } },
      { type: "video", src: "asset:lrv", render360: { id: "r1" } },
      { type: "image", src: "asset:png", duration: 2 },
      { type: "video", src: "asset:lrv", render360: { id: "r2" } },
    ]);
    expect(renderIds(edl)).toEqual(["r1", "r2"]);
  });
});
