// Motion graphics from OpenMotion, the workspace's app that declares
// "motion-graphics" in app.provides. "Add motion graphic" creates a graphic
// there at the cut's size, with a frame of the shot as its guide and this
// editor's page as its origin. OpenMotion's "Use in edit" renders a
// transparent WebM and opens that page again with the render to take, which
// this app pulls through the platform's app proxy into its OWN storage: the
// media service turns a video into an MP4, which has no alpha, and export
// stages a file from storage as it is (docs: agent.md, "Motion graphics").
//
// The calls go through the platform with the org's token, as every
// app-to-app call does (the same shape as OpenSequence's CRM lookup).

export interface PlatformEnv {
  CLAWNIFY_TOKEN?: string;
  /** Off-platform only: where the platform answers (a local stand-in). */
  CLAWNIFY_API_URL?: string;
}

/** A workspace app that makes motion graphics. */
export interface MotionApp {
  id: string;
  slug: string;
  name: string;
}

interface DirectoryApp extends MotionApp {
  url: string;
  provides?: string[];
}

export const CAPABILITY = "motion-graphics";

function platformBase(env: PlatformEnv): string {
  return (env.CLAWNIFY_API_URL || "https://provision.clawnify.com").replace(/\/+$/, "");
}

/** The org's live apps, this one included. Empty when the platform cannot be reached. */
async function directory(env: PlatformEnv): Promise<DirectoryApp[]> {
  if (!env.CLAWNIFY_TOKEN) return [];
  try {
    const res = await fetch(`${platformBase(env)}/v1/apps/directory`, {
      headers: { Authorization: `Bearer ${env.CLAWNIFY_TOKEN}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    return ((await res.json()) as { apps?: DirectoryApp[] }).apps ?? [];
  } catch {
    return [];
  }
}

/** The workspace's motion-graphics apps, and this app's own slug (for the way back). */
export async function motionApps(env: PlatformEnv, selfOrigin: string): Promise<{ apps: MotionApp[]; self: string | null }> {
  const all = await directory(env);
  const apps = all
    .filter((a) => a.url !== selfOrigin && Array.isArray(a.provides) && a.provides.includes(CAPABILITY))
    .map(({ id, slug, name }) => ({ id, slug, name }));
  return { apps, self: all.find((a) => a.url === selfOrigin)?.slug ?? null };
}

export class MotionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A call to a motion-graphics app, through the platform's app proxy. */
export async function motionFetch(
  env: PlatformEnv,
  appId: string,
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<Response> {
  if (!env.CLAWNIFY_TOKEN) throw new MotionError("Graphics from OpenMotion work in a deployed app, not in local dev.", 503);
  return fetch(`${platformBase(env)}/v1/apps/${encodeURIComponent(appId)}/proxy${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${env.CLAWNIFY_TOKEN}`,
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
  });
}

/** An export as OpenMotion answers it (GET /api/renders/:id). */
export interface MotionRender {
  id: number;
  composition_id: string;
  status: "rendering" | "completed" | "failed";
  output_url: string | null;
  error: string | null;
  seconds: number | null;
  format?: string;
}

/** Ids as the two apps write them: a composition is a UUID, an element id is the EDL's. */
export const COMPOSITION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ELEMENT_ID = /^[A-Za-z0-9_-]{1,120}$/;

/**
 * The page OpenMotion returns to: this video, with the layer to fill, where it
 * starts, and which app made it. OpenMotion adds motion_composition and
 * motion_render (its shared/graphic.ts returnPath).
 */
export function returnPage(projectId: string, elementId: string, at: number, appId: string): string {
  const q = new URLSearchParams({ graphic: elementId, at: String(Math.round(at * 1000) / 1000), motion_app: appId });
  return `/edits/${encodeURIComponent(projectId)}?${q}`;
}

/** Why a render cannot be put on a layer, or null when it can. */
export function renderProblem(r: MotionRender, compositionId: string): string | null {
  if (r.composition_id !== compositionId) return "That render belongs to another graphic.";
  if (r.status === "rendering") return "The graphic is still rendering.";
  if (r.status === "failed") return r.error || "The graphic's render failed.";
  if (r.format !== "webm") return "Only a transparent WebM can be laid over the video. Use in edit makes one.";
  if (!r.output_url || !isUploadPath(r.output_url)) return "The render has no file.";
  return null;
}

/**
 * A file path on OpenMotion's own uploads route. It is appended to the proxy's
 * address, so a "." or ".." segment (also as %2e) could climb out of the app:
 * the path must read the same once a URL has resolved it.
 */
function isUploadPath(path: string): boolean {
  if (!path.startsWith("/api/uploads/")) return false;
  try {
    const url = new URL(path, "https://app.invalid");
    return url.origin === "https://app.invalid" && url.pathname + url.search === path;
  } catch {
    return false;
  }
}
