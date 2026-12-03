import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEW,
  isInsta360Preview,
  momentFor,
  notRenderedLine,
  renderIds,
  renderShape,
  roundView,
  withRenders,
  withoutAims,
  type RenderedMoment,
} from "../src/shared/render360";
import { splitClip } from "../src/shared/split";

const cut = (elements: object[]) => ({ output: { width: 1080, height: 1920, fps: 30 }, main: { elements } }) as never as {
  main: {
    elements: {
      type: string;
      src: string;
      trimStart?: number;
      trimEnd?: number;
      duration?: number;
      render360?: { id: string };
      view360?: { yaw: number; pitch: number; roll: number; fov: number };
    }[];
  };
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

  it("keeps a clip's own aim: aimed again since its render, it asks for a new one", () => {
    const rider = { yaw: 92.4, pitch: -8, roll: 0, fov: 85 };
    const r1 = { ...done("r1", 11, 19), view: rider };
    const edl = cut([
      { id: "a", type: "video", src: "asset:lrv", trimStart: 12, duration: 6, render360: { id: "r1" }, view360: rider },
      { id: "b", type: "video", src: "asset:lrv", trimStart: 12, duration: 6, render360: { id: "r1" }, view360: { ...rider, yaw: -40 } },
      { id: "c", type: "video", src: "asset:lrv", trimStart: 12, duration: 6, render360: { id: "r1" } },
    ]);
    const { edl: out, notRendered } = withRenders(edl, renders(r1));
    expect(notRendered).toEqual([{ i: 1, why: "aimed" }]);
    expect(out.main.elements[0], "plays from its render, without the editor's aim").toEqual({ id: "a", type: "video", src: "asset:a-r1", trimStart: 1, duration: 6 });
    expect(out.main.elements[2].src, "rendered before clips kept an aim: the render's is its own").toBe("asset:a-r1");
    expect(notRenderedLine(1, "aimed")).toBe("Clip 2 was aimed again since its 360 render. Render it again, then export.");
  });

  it("names a 360 clip that was never rendered, at the export only", () => {
    const edl = cut([
      { type: "video", src: "asset:lrv", trimStart: 0, duration: 1800, view360: DEFAULT_VIEW },
      { type: "video", src: "asset:mp4", trimStart: 0, duration: 4 },
      { type: "video", src: "asset:lrv2" },
    ]);
    const is360 = (src: string) => src.startsWith("asset:lrv");
    expect(withRenders(edl, renders(), is360).notRendered).toEqual([
      { i: 0, why: "unrendered" },
      { i: 2, why: "unrendered" },
    ]);
    expect(withRenders(edl, renders()).notRendered, "the editor draws them flat instead").toEqual([]);
    expect(notRenderedLine(0, "unrendered")).toContain("isn't rendered yet");
  });

  it("drops every aim from what the export sends", () => {
    const edl = cut([
      { type: "video", src: "asset:mp4", duration: 4 },
      { type: "video", src: "asset:x", duration: 4, view360: DEFAULT_VIEW },
    ]);
    const out = withoutAims(edl);
    expect(out.main.elements[1]).toEqual({ type: "video", src: "asset:x", duration: 4 });
    expect(out.main.elements[0]).toBe(edl.main.elements[0]);
    expect(withoutAims(out), "nothing to drop").toBe(out);
  });

  it("gives each piece of a cut clip the aim", () => {
    const aimed = { id: "a", type: "video" as const, src: "asset:lrv", trimStart: 0, duration: 1800, view360: { yaw: 30, pitch: 0, roll: 0, fov: 100 } };
    const [first, second] = splitClip(aimed, 90, 1800, "b")!;
    expect(first.view360).toEqual(aimed.view360);
    expect(second.view360).toEqual(aimed.view360);
    expect(momentFor(first.trimStart ?? 0, first.duration!), "a 90 s piece can be rendered").not.toBeNull();
  });

  it("tells an Insta360 preview by its name, and frames a render in the nearer shape", () => {
    expect(isInsta360Preview("LRV_20261202_170726_01_009.lrv")).toBe(true);
    expect(isInsta360Preview("DJI_20261130173605_0118_D.LRV"), "a DJI proxy is a flat video").toBe(false);
    expect(isInsta360Preview("VID_20261202_170726_00_009.insv")).toBe(false);
    expect(renderShape({ width: 1080, height: 1920 })).toEqual({ width: 720, height: 1280 });
    expect(renderShape({ width: 1080, height: 1350 }), "4:5 takes the tall render").toEqual({ width: 720, height: 1280 });
    expect(renderShape({ width: 1920, height: 1080 })).toEqual({ width: 1280, height: 720 });
    expect(roundView({ yaw: 92.44, pitch: -8.06, roll: 0.01, fov: 84.6 })).toEqual({ yaw: 92.4, pitch: -8.1, roll: 0, fov: 85 });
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
