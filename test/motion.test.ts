import { describe, expect, it } from "vitest";
import { renderProblem, returnPage, type MotionRender } from "../src/server/motion";
import { dashboardOpenUrl, graphicLength, graphicReturn, withoutGraphicReturn } from "../src/client/motion";
import { starterEdl, validateEdl, type Edl } from "../src/server/edl";
import { renderDoc } from "../src/shared/formats";

const COMP = "851dc94a-8112-4fbb-83c1-36073442876f";

const render = (over: Partial<MotionRender> = {}): MotionRender => ({
  id: 7,
  composition_id: COMP,
  status: "completed",
  output_url: "/api/uploads/renders%2Fabc.webm",
  error: null,
  seconds: 2,
  format: "webm",
  ...over,
});

/** A cut with one graphic layer over it. */
function withGraphic(motion: unknown): unknown {
  const edl = starterEdl() as Edl;
  return {
    ...edl,
    overlays: [{ id: "t1", elements: [{ id: "g1", type: "video", src: "asset:a1", startTime: 1, duration: 2, x: 0, y: 0, width: 1, motion }] }],
  };
}

describe("motion graphics", () => {
  it("sends OpenMotion back to the layer it asked from, and reads its answer", () => {
    const page = returnPage("p 1", "g1", 3.14159, "app-1");
    expect(page).toBe("/edits/p%201?graphic=g1&at=3.142&motion_app=app-1");
    // OpenMotion adds its two params (its shared/graphic.ts returnPath).
    const back = `${page.slice(page.indexOf("?"))}&motion_composition=${COMP}&motion_render=7`;
    expect(graphicReturn(back)).toEqual({ element: "g1", at: 3.142, app: "app-1", composition: COMP, render: 7 });
    expect(withoutGraphicReturn(`${back}&keep=1`)).toBe("?keep=1");
    expect(withoutGraphicReturn(back)).toBe("");
  });

  it("ignores an address that is not a graphic coming back", () => {
    expect(graphicReturn("")).toBeNull();
    expect(graphicReturn(`?graphic=g1&motion_app=a&motion_composition=${COMP}`)).toBeNull(); // no render
    expect(graphicReturn(`?graphic=../x&motion_app=a&motion_composition=${COMP}&motion_render=7`)).toBeNull();
    expect(graphicReturn(`?graphic=g1&motion_app=a&motion_composition=nope&motion_render=7`)).toBeNull();
    expect(graphicReturn(`?graphic=g1&motion_app=a&motion_composition=${COMP}&motion_render=-1`)).toBeNull();
  });

  it("takes only a finished transparent WebM of the graphic asked for", () => {
    expect(renderProblem(render(), COMP)).toBeNull();
    expect(renderProblem(render({ composition_id: "other" }), COMP)).toMatch(/another graphic/);
    expect(renderProblem(render({ status: "rendering" }), COMP)).toMatch(/still rendering/);
    expect(renderProblem(render({ status: "failed", error: "boom" }), COMP)).toBe("boom");
    expect(renderProblem(render({ format: "mp4" }), COMP)).toMatch(/transparent WebM/);
    // A file anywhere but OpenMotion's own storage is never fetched.
    expect(renderProblem(render({ output_url: "https://elsewhere.example/x.webm" }), COMP)).toMatch(/no file/);
    // The path is appended to the proxy's address: a dot segment could climb out of the app.
    for (const climb of ["/api/uploads/../../../../v1/apps", "/api/uploads/%2e%2e/%2e%2e/v1/apps", "/api/uploads/./x.webm"]) {
      expect(renderProblem(render({ output_url: climb }), COMP)).toMatch(/no file/);
    }
    // OpenMotion's own form: the key encoded as one segment.
    expect(renderProblem(render({ output_url: "/api/uploads/renders%2Fc-7.webm" }), COMP)).toBeNull();
  });

  it("offers the dashboard's address that opens OpenMotion at the graphic", () => {
    const url = new URL(dashboardOpenUrl("open-motion", `/${COMP}`));
    expect(url.origin + url.pathname).toBe("https://app.clawnify.com/open");
    expect(Object.fromEntries(url.searchParams)).toEqual({ kind: "app", slug: "open-motion", path: `/${COMP}` });
  });

  it("starts a graphic two seconds long, or what is left of the cut", () => {
    expect(graphicLength(1, 10)).toBe(2);
    expect(graphicLength(9, 10)).toBe(1);
    expect(graphicLength(10, 10)).toBe(0.5);
  });

  it("keeps the OpenMotion link in the document, and never sends it to the render", () => {
    const valid = validateEdl(withGraphic({ app: "app-1", composition: COMP }));
    expect("edl" in valid).toBe(true);
    expect("edl" in validateEdl(withGraphic({ app: "app-1", composition: COMP, extra: 1 }))).toBe(false);
    expect("edl" in validateEdl(withGraphic({ app: "app-1", composition: "x" }))).toBe(false);
    if (!("edl" in valid)) return;
    const out = renderDoc(valid.edl, null);
    expect(JSON.stringify(out)).not.toContain("motion");
    expect(out.overlays![0].elements[0]).toMatchObject({ src: "asset:a1", width: 1 });
    // The editor's copy keeps it.
    expect(JSON.stringify(valid.edl)).toContain(COMP);
  });
});
