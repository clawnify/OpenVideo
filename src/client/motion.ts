// Motion graphics from OpenMotion (src/server/motion.ts says how the two apps
// hand a graphic back and forth). This side: which OpenMotion the workspace
// has, the frame a new graphic is drawn against, and reading the page's
// address when OpenMotion sends a finished graphic back.

/** A workspace app that makes motion graphics, as /api/motion/apps lists it. */
export interface MotionApp {
  id: string;
  slug: string;
  name: string;
}

/** Where to get OpenMotion when the workspace has none. */
export const MOTION_INSTALL_URL = "https://app.clawnify.com/deploy?repo=clawnify/OpenMotion";

/**
 * The dashboard's address that opens an app at a page: what openInDashboard
 * opens when this app runs on its own, offered as a link when a tab opened
 * after the click's work would be blocked.
 */
export function dashboardOpenUrl(slug: string, path: string): string {
  return `https://app.clawnify.com/open?${new URLSearchParams({ kind: "app", slug, path })}`;
}

/** What OpenMotion's "Use in edit" puts in this page's address. */
export interface GraphicReturn {
  /** The layer to fill: an overlay's id, existing or still to be made. */
  element: string;
  /** Where a new layer starts, in seconds on the cut. */
  at: number;
  app: string;
  composition: string;
  render: number;
}

/** The graphic OpenMotion sent back in `search`, or null when the address carries none. */
export function graphicReturn(search: string): GraphicReturn | null {
  const q = new URLSearchParams(search);
  const element = q.get("graphic");
  const app = q.get("motion_app");
  const composition = q.get("motion_composition");
  const render = Number(q.get("motion_render"));
  const at = Number(q.get("at") ?? 0);
  if (!element || !/^[A-Za-z0-9_-]{1,120}$/.test(element)) return null;
  if (!app || !composition || !/^[0-9a-f-]{36}$/i.test(composition)) return null;
  if (!Number.isInteger(render) || render <= 0) return null;
  return { element, at: Number.isFinite(at) && at >= 0 ? at : 0, app, composition, render };
}

/** The address without what OpenMotion added, so a reload does not take the graphic again. */
export function withoutGraphicReturn(search: string): string {
  const q = new URLSearchParams(search);
  for (const k of ["graphic", "at", "motion_app", "motion_composition", "motion_render"]) q.delete(k);
  const rest = q.toString();
  return rest ? `?${rest}` : "";
}

/** How long a new graphic runs: two seconds, or what is left of the cut, never under half a second. */
export function graphicLength(at: number, total: number): number {
  return Math.max(0.5, Math.min(2, total - at));
}

/** A picture from this app's origin as a data: URI, or null when it cannot be had. */
export async function frameDataUri(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!/^image\/(jpeg|png|webp)$/.test(blob.type) || blob.size > 6 * 1024 * 1024) return null;
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}
