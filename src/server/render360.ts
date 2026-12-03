import { Hono } from "hono";
import { ClawnifyServicesError, getVideo360Reframe, startVideo360Reframe } from "@clawnify/services";
import { get, query, run } from "./db";
import { importMedia } from "./media";

// A moment found in an Insta360 camera's preview (the small .lrv it records
// beside each .insv), rendered as a flat video from the camera original in the
// same Drive folder. The aim is chosen on the preview (src/shared/camera360.ts);
// the 360 service renders it on a server of its own, which takes minutes. The
// result joins the library as a video of its own.

export type Render360Env = { CLAWNIFY_TOKEN?: string; SERVICES_URL?: string };
type Env = Render360Env;

/** The sizes the service renders: landscape or portrait, 720p, or 1080p at twice the cost. */
export const RENDER_SIZES = ["1280x720", "720x1280", "1920x1080", "1080x1920"] as const;
// The service's own limits on one clip (apps/services/src/video360.ts).
const MAX_SECONDS = 120;
// A request that never confirmed its job, or a result whose import stopped
// half way, is picked up again after this.
const STALE_MS = 120_000;

type Row = {
  id: string; project_id: string; footage_id: string; highlight_id: string | null; camera_file_id: string;
  src_in: number; src_out: number; view: string; width: number; height: number; status: string; attempt: string;
  job_id: string | null; stage: string | null; error: string | null; asset_id: string | null; created_at: string; updated_at: number;
  asset_name?: string | null;
};

const sdk = (e: Env) => ({ CLAWNIFY_TOKEN: e.CLAWNIFY_TOKEN!, CLAWNIFY_SERVICES_URL: e.SERVICES_URL });
const out = (r: Row) => ({
  id: r.id, footage_id: r.footage_id, highlight_id: r.highlight_id, start: r.src_in, end: r.src_out,
  view: JSON.parse(r.view), size: `${r.width}x${r.height}`, status: r.status, stage: r.stage, error: r.error,
  asset_id: r.asset_id, asset_name: r.asset_name ?? null, created_at: r.created_at,
});
const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/**
 * The take an Insta360 file belongs to: its date, time and number, which the
 * preview (`LRV_20261202_170726_01_009.lrv`) and the original
 * (`VID_20261202_170726_00_009.insv`) share. Null for any other name.
 */
export function takeOf(name: string): string | null {
  const m = /^(?:LRV|VID)_(\d{8}_\d{6})_\d{2}_(\d{3,})\.(?:lrv|insv)$/i.exec(name.trim());
  return m ? `${m[1]}_${m[2]}` : null;
}

type Original = { preview: { id: string; name: string }; original: { drive_file_id: string; name: string } };
type Refusal = { code: 404 | 422; body: { error: string; detail: string } };

/** The camera original beside a preview clip of the project: same folder, same take. */
async function cameraOriginal(projectId: string, footageId: string): Promise<Original | Refusal> {
  const clip = await get<{ id: string; name: string; folder: string; source_kind: string }>(
    "SELECT id, name, folder, source_kind FROM project_footage WHERE id = ? AND project_id = ? AND status != 'removed'",
    [footageId, projectId],
  );
  if (!clip) return { code: 404, body: { error: "not_found", detail: "This clip is no longer in the project." } };
  const take = clip.source_kind === "drive" && /\.lrv$/i.test(clip.name) ? takeOf(clip.name) : null;
  if (!take) {
    return { code: 422, body: { error: "not_a_preview", detail: "Only a clip from an Insta360 camera's preview file (.lrv) can be rendered from its 360 original." } };
  }
  const originals = await query<{ drive_file_id: string; name: string }>(
    `SELECT drive_file_id, name FROM project_footage
      WHERE project_id = ? AND folder = ? AND source_kind = 'drive' AND status != 'removed' AND lower(name) LIKE '%.insv'`,
    [projectId, clip.folder],
  );
  const original = originals.find((o) => takeOf(o.name) === take);
  if (!original) {
    return { code: 404, body: { error: "no_camera_original", detail: `The camera original of ${clip.name} (a VID_…${take.slice(-3)}.insv file) isn't in the same Drive folder.` } };
  }
  return { preview: { id: clip.id, name: clip.name }, original };
}

/** A number within [lo, hi], or undefined. */
const within = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);

export const renders360 = new Hono<{ Bindings: Env }>();

// Whether a preview clip's camera original is there to render from.
renders360.get("/api/projects/:id/footage/:fid/camera-original", async (c) => {
  const found = await cameraOriginal(c.req.param("id"), c.req.param("fid"));
  if ("code" in found) return c.json(found.body, found.code);
  return c.json({ name: found.original.name });
});

renders360.get("/api/projects/:id/renders360", async (c) => {
  const id = c.req.param("id");
  const rows = await query<Row>("SELECT * FROM renders_360 WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100", [id]);
  for (const r of rows) await settle(c.env, r);
  const now = await query<Row>(
    `SELECT r.*, a.name AS asset_name FROM renders_360 r LEFT JOIN assets a ON a.id = r.asset_id
      WHERE r.project_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT 100`,
    [id],
  );
  return c.json({ items: now.map(out) });
});

renders360.post("/api/projects/:id/renders360", async (c) => {
  const id = c.req.param("id");
  if (!c.env.CLAWNIFY_TOKEN) return c.json({ error: "not_configured", detail: "Rendering from 360 originals is not configured." }, 503);
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  const v = (b?.view ?? {}) as Record<string, unknown>;
  const view = { yaw: within(v.yaw, -180, 180), pitch: within(v.pitch, -90, 90), roll: within(v.roll, -180, 180), fov: within(v.fov, 30, 150) };
  const start = within(b?.start, 0, 1e6), end = within(b?.end, 0, 1e6);
  const size = RENDER_SIZES.find((x) => x === b?.size);
  if (!b || typeof b.footage_id !== "string" || start === undefined || end === undefined || end - start < 0.5 || end - start > MAX_SECONDS
    || Object.values(view).some((x) => x === undefined) || !size || (b.highlight_id !== undefined && typeof b.highlight_id !== "string")) {
    return c.json({ error: "invalid_request", detail: `Choose a moment of 0.5 to ${MAX_SECONDS} seconds, an aim (yaw, pitch, roll, fov in degrees) and one of the sizes ${RENDER_SIZES.join(", ")}.` }, 400);
  }
  const found = await cameraOriginal(id, b.footage_id);
  if ("code" in found) return c.json(found.body, found.code);
  if (typeof b.highlight_id === "string" && !(await get("SELECT 1 FROM footage_highlights WHERE id = ? AND project_id = ? AND footage_id = ?", [b.highlight_id, id, b.footage_id]))) {
    return c.json({ error: "not_found", detail: "This highlight is no longer in the clip." }, 404);
  }
  const [width, height] = size.split("x").map(Number);
  const rid = crypto.randomUUID(), attempt = crypto.randomUUID();
  await run(
    `INSERT INTO renders_360 (id, project_id, footage_id, highlight_id, camera_file_id, src_in, src_out, view, width, height, status, attempt, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?)`,
    [rid, id, b.footage_id, (b.highlight_id as string | undefined) ?? null, found.original.drive_file_id, start, end, JSON.stringify(view), width, height, attempt, Date.now()],
  );
  try {
    const job = await startVideo360Reframe(sdk(c.env), {
      source: { drive: { fileId: found.original.drive_file_id } },
      size,
      clips: [{ start, end, view: view as { yaw: number; pitch: number; roll: number; fov: number } }],
    });
    await run("UPDATE renders_360 SET status = 'running', job_id = ?, stage = 'Waiting for a render server', updated_at = ? WHERE id = ? AND attempt = ?", [job.job_id, Date.now(), rid, attempt]);
  } catch (e) {
    const detail = e instanceof ClawnifyServicesError ? e.message : "The render service didn't answer.";
    await run("UPDATE renders_360 SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND attempt = ?", [`Couldn't start the render: ${detail}`.slice(0, 400), Date.now(), rid, attempt]);
  }
  const row = await get<Row>("SELECT * FROM renders_360 WHERE id = ?", [rid]);
  return c.json(out(row!), 201);
});

/** Bring one render up to date with its job; a finished one joins the library, once. */
async function settle(env: Env, r: Row) {
  const now = Date.now();
  if ((r.status === "starting" || r.status === "importing") && now - r.updated_at > STALE_MS) {
    // A start that never confirmed its job has no job to follow; an import that stopped is tried again.
    if (r.status === "starting") {
      await run("UPDATE renders_360 SET status = 'failed', error = 'The render request was interrupted. Render it again.', updated_at = ? WHERE id = ? AND status = 'starting' AND updated_at = ?", [now, r.id, r.updated_at]);
      return;
    }
    await run("UPDATE renders_360 SET status = 'running', updated_at = ? WHERE id = ? AND status = 'importing' AND updated_at = ?", [now, r.id, r.updated_at]);
    r.status = "running";
  }
  if (r.status !== "running" || !r.job_id || !env.CLAWNIFY_TOKEN) return;
  let job;
  try {
    job = await getVideo360Reframe(sdk(env), r.job_id);
  } catch (e) {
    if (e instanceof ClawnifyServicesError && (e.status === 404 || e.status === 410)) {
      await run("UPDATE renders_360 SET status = 'failed', error = 'This render expired. Render it again.', updated_at = ? WHERE id = ? AND attempt = ?", [now, r.id, r.attempt]);
    }
    return; // Anything else: asked again on the next read.
  }
  if (job.status === "queued" || job.status === "running") {
    const stage = job.status === "queued" ? "Waiting for a render server" : (job.stage ?? "Rendering");
    if (stage !== r.stage) await run("UPDATE renders_360 SET stage = ? WHERE id = ? AND status = 'running'", [stage, r.id]);
    return;
  }
  if (job.status === "failed") {
    await run("UPDATE renders_360 SET status = 'failed', stage = NULL, error = ?, updated_at = ? WHERE id = ? AND attempt = ? AND status = 'running'",
      [(job.detail || "The render failed.").slice(0, 400), now, r.id, r.attempt]);
    return;
  }
  // Done: whoever claims the import brings the file in; a reader at the same moment doesn't.
  const claim = await run("UPDATE renders_360 SET status = 'importing', stage = 'Adding it to the library', updated_at = ? WHERE id = ? AND attempt = ? AND status = 'running'", [now, r.id, r.attempt]);
  if (!claim.changes) return;
  const file = job.files[0];
  const original = await get<{ name: string }>("SELECT name FROM project_footage WHERE project_id = ? AND drive_file_id = ?", [r.project_id, r.camera_file_id]);
  const name = `${(original?.name ?? "360").replace(/\.insv$/i, "")} ${mmss(r.src_in)}-${mmss(r.src_out)}.mp4`;
  const imported = await importMedia({ servicesUrl: env.SERVICES_URL, token: env.CLAWNIFY_TOKEN }, file.url, name);
  if ("failure" in imported) {
    // The link lasts days: try again on the next read.
    await run("UPDATE renders_360 SET status = 'running', stage = 'Adding it to the library (trying again)', updated_at = ? WHERE id = ? AND status = 'importing'", [Date.now(), r.id]);
    return;
  }
  const uid = imported.media.id;
  await run("INSERT OR IGNORE INTO assets (key, name, content_type, size, media_uid) VALUES (?, ?, 'video/mp4', ?, ?)", [`media/${uid}`, name, file.size, uid]);
  const asset = await get<{ id: string }>("SELECT id FROM assets WHERE key = ?", [`media/${uid}`]);
  await run("UPDATE renders_360 SET status = 'done', stage = NULL, asset_id = ?, updated_at = ? WHERE id = ? AND status = 'importing'", [asset!.id, Date.now(), r.id]);
}
