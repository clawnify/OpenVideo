import { Hono } from "hono";
import type { ConnectionsEnv } from "@clawnify/connections";
import { enqueueJob, verifyDelivery, type QueueEnv } from "@clawnify/queue";
import { ClawnifyServicesError, getVideo360Reframe, startVideo360Reframe } from "@clawnify/services";
import { get, query, run } from "./db";
import { driveParent, driveUploadFromLink } from "./drive";
import { bookStep } from "./footage";
import { deleteMedia, importMedia } from "./media";
import { deleteUpload } from "./uploads";
import type { RenderedMoment } from "../shared/render360";
import { pathFor, pathKey, pathProblem, type PathPoint } from "../shared/path360";

// A moment found in an Insta360 camera's preview (the small .lrv it records
// beside each .insv), rendered as a flat video from the camera original in the
// same Drive folder. The aim is chosen on the preview (src/shared/camera360.ts);
// the 360 service renders it on a server of its own, which takes minutes.
//
// A render a pick card asked for joins the library as a video of its own and
// the project as a clip in the original's folder, then is put in that folder in
// Drive too. The clip carries the Drive file's id, so looking in the folder
// again knows the file and never brings it in a second time.
//
// A render a timeline clip asked for is that clip's own: it plays in the clip's
// place and exports with it, and is listed in no library, project footage or
// Drive folder, so aiming a clip again and again leaves no files to manage.
// Its video is kept on the media service while a saved cut names it, and
// deleted a day after none does (sweepClipRenders), or with its project.
//
// A timeline clip that follows someone (shared/path360.ts) sends its path, and
// the render turns along it; the render keeps the path's fingerprint, so the
// editor can tell when the clip was followed differently since.

export type Render360Env = ConnectionsEnv & QueueEnv & { CLAWNIFY_TOKEN?: string; SERVICES_URL?: string };
type Env = Render360Env;

/** The sizes the service renders: landscape or portrait, 720p, or 1080p at twice the cost. */
export const RENDER_SIZES = ["1280x720", "720x1280", "1920x1080", "1080x1920"] as const;
// The service's own limits on one clip (apps/services/src/video360.ts).
const MAX_SECONDS = 120;
// A request that never confirmed its job, or a result whose import stopped
// half way, is picked up again after this.
const STALE_MS = 120_000;
// A copy to Drive takes seconds (136 MB in 10 s); one asked for or claimed
// this long ago stopped, and says so.
const DRIVE_STALE_MS = 10 * 60_000;

type Row = {
  id: string; project_id: string; footage_id: string; highlight_id: string | null; camera_file_id: string;
  src_in: number; src_out: number; view: string; width: number; height: number; status: string; attempt: string;
  job_id: string | null; stage: string | null; error: string | null; asset_id: string | null; created_at: string; updated_at: number;
  drive_status: "waiting" | "uploading" | "done" | "failed" | null; drive_file_id: string | null; drive_error: string | null; drive_at: number | null;
  for_clip: number; unused_since: number | null; checked_at: number | null; path_key: string | null;
  asset_name?: string | null;
};

const sdk = (e: Env) => ({ CLAWNIFY_TOKEN: e.CLAWNIFY_TOKEN!, CLAWNIFY_SERVICES_URL: e.SERVICES_URL });
const out = (r: Row) => ({
  id: r.id, footage_id: r.footage_id, highlight_id: r.highlight_id, start: r.src_in, end: r.src_out,
  view: JSON.parse(r.view), size: `${r.width}x${r.height}`, status: r.status, stage: r.stage, error: r.error,
  asset_id: r.asset_id, asset_name: r.asset_name ?? null, created_at: r.created_at, for_clip: !!r.for_clip, path_key: r.path_key ?? null,
  drive_status: r.drive_status, drive_error: r.drive_error,
  drive_url: r.drive_file_id ? `https://drive.google.com/file/d/${encodeURIComponent(r.drive_file_id)}/view` : null,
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

// The project's newest renders, or with ?ids= the ones a cut names, however
// old. A finished one carries its video, which a clip's render is the only
// way to reach: it is in no library list.
renders360.get("/api/projects/:id/renders360", async (c) => {
  const id = c.req.param("id");
  const ids = (c.req.query("ids") ?? "").split(",").filter(Boolean).slice(0, MAX_IDS);
  const rows = await settled(c.env, new URL(c.req.url).origin, id, c.req.query("ids") === undefined ? null : ids);
  const made = rows.flatMap((r) => (r.status === "done" && r.asset_id ? [r.asset_id] : []));
  const videos = made.length
    ? new Map((await query<{ id: string }>(`SELECT * FROM assets WHERE id IN (${made.map(() => "?").join(", ")}) AND deleting = 0`, made)).map((a) => [a.id, a]))
    : new Map();
  return c.json({ items: rows.map((r) => ({ ...out(r), video: (r.asset_id && videos.get(r.asset_id)) ?? null })) });
});

const MAX_IDS = 50;

/** A project's renders brought up to date with their jobs: the newest, or those named. */
async function settled(env: Env, origin: string, projectId: string, ids: string[] | null): Promise<Row[]> {
  if (ids && !ids.length) return [];
  const which = ids ? `AND r.id IN (${ids.map(() => "?").join(", ")})` : "";
  const read = () =>
    query<Row>(
      // A render whose library video was deleted is gone with it: listed nowhere, swapped in by no export.
      `SELECT r.*, a.name AS asset_name FROM renders_360 r LEFT JOIN assets a ON a.id = r.asset_id
        WHERE r.project_id = ? ${which} AND (r.asset_id IS NULL OR a.deleting = 0)
        ORDER BY r.created_at DESC, r.rowid DESC LIMIT 100`,
      [projectId, ...(ids ?? [])],
    );
  for (const r of await read()) await settle(env, origin, r);
  return read();
}

/** The renders a cut names, as the export swaps them in (shared/render360.ts). */
export async function renderedMoments(env: Env, origin: string, projectId: string, ids: string[]): Promise<Map<string, RenderedMoment>> {
  const rows = await settled(env, origin, projectId, ids.slice(0, MAX_IDS));
  return new Map(rows.map((r) => [r.id, { id: r.id, status: r.status, start: r.src_in, end: r.src_out, asset_id: r.asset_id, view: JSON.parse(r.view), path_key: r.path_key ?? null }]));
}

renders360.post("/api/projects/:id/renders360", async (c) => {
  const id = c.req.param("id");
  if (!c.env.CLAWNIFY_TOKEN) return c.json({ error: "not_configured", detail: "Rendering from 360 originals is not configured." }, 503);
  const b = await c.req.json<Record<string, unknown>>().catch(() => null);
  // From the editor a clip names its preview by its asset; the pick card names
  // the footage. A clip's render is the clip's own (see the top of this file).
  const forClip = !!b && typeof b.footage_id !== "string" && typeof b.asset_id === "string";
  if (b && forClip) {
    const clip = await get<{ id: string }>("SELECT id FROM project_footage WHERE project_id = ? AND asset_id = ? AND status != 'removed'", [id, b.asset_id]);
    if (!clip) return c.json({ error: "not_found", detail: "This clip isn't one of the project's footage, so its 360 original can't be found." }, 404);
    b.footage_id = clip.id;
  }
  const v = (b?.view ?? {}) as Record<string, unknown>;
  const view = { yaw: within(v.yaw, -180, 180), pitch: within(v.pitch, -90, 90), roll: within(v.roll, -180, 180), fov: within(v.fov, 30, 150) };
  const start = within(b?.start, 0, 1e6), end = within(b?.end, 0, 1e6);
  const size = RENDER_SIZES.find((x) => x === b?.size);
  if (!b || typeof b.footage_id !== "string" || start === undefined || end === undefined || end - start < 0.5 || end - start > MAX_SECONDS
    || Object.values(view).some((x) => x === undefined) || !size || (b.highlight_id !== undefined && typeof b.highlight_id !== "string")) {
    return c.json({ error: "invalid_request", detail: `Choose a moment of 0.5 to ${MAX_SECONDS} seconds, an aim (yaw, pitch, roll, fov in degrees) and one of the sizes ${RENDER_SIZES.join(", ")}.` }, 400);
  }
  // A clip that follows someone sends its points for the moment (pathFor).
  let path: PathPoint[] | null = null;
  if (b.path !== undefined && b.path !== null) {
    const problem = forClip ? pathProblem(b.path) : "only a timeline clip follows a path";
    const points = problem ? [] : (b.path as PathPoint[]).map(({ t, yaw, pitch, roll }) => ({ t, yaw, pitch, roll }));
    if (problem || pathFor(points, { start, end }).length !== points.length) {
      return c.json({ error: "invalid_request", detail: `The path can't be rendered: ${problem ?? "its points must lie within half a second of the moment"}.` }, 400);
    }
    path = points;
  }
  const found = await cameraOriginal(id, b.footage_id);
  if ("code" in found) return c.json(found.body, found.code);
  if (typeof b.highlight_id === "string" && !(await get("SELECT 1 FROM footage_highlights WHERE id = ? AND project_id = ? AND footage_id = ?", [b.highlight_id, id, b.footage_id]))) {
    return c.json({ error: "not_found", detail: "This highlight is no longer in the clip." }, 404);
  }
  const [width, height] = size.split("x").map(Number);
  const rid = crypto.randomUUID(), attempt = crypto.randomUUID();
  await run(
    `INSERT INTO renders_360 (id, project_id, footage_id, highlight_id, camera_file_id, src_in, src_out, view, width, height, status, attempt, updated_at, for_clip, path_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?, ?, ?)`,
    [rid, id, b.footage_id, (b.highlight_id as string | undefined) ?? null, found.original.drive_file_id, start, end, JSON.stringify(view), width, height, attempt, Date.now(), forClip ? 1 : 0, path ? pathKey(path) : null],
  );
  try {
    const job = await startVideo360Reframe(sdk(c.env), {
      source: { drive: { fileId: found.original.drive_file_id } },
      size,
      clips: [{ start, end, view: view as { yaw: number; pitch: number; roll: number; fov: number }, ...(path ? { path } : {}) }],
    });
    await run("UPDATE renders_360 SET status = 'running', job_id = ?, stage = 'Waiting for a render server', updated_at = ? WHERE id = ? AND attempt = ?", [job.job_id, Date.now(), rid, attempt]);
  } catch (e) {
    const detail = e instanceof ClawnifyServicesError ? e.message : "The render service didn't answer.";
    await run("UPDATE renders_360 SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND attempt = ?", [`Couldn't start the render: ${detail}`.slice(0, 400), Date.now(), rid, attempt]);
  }
  const row = await get<Row>("SELECT * FROM renders_360 WHERE id = ?", [rid]);
  return c.json(out(row!), 201);
});

// Put a finished render in Drive again, or for the first time when it was
// rendered before renders went to Drive.
renders360.post("/api/projects/:id/renders360/:rid/drive", async (c) => {
  const r = await get<Row>("SELECT * FROM renders_360 WHERE id = ? AND project_id = ?", [c.req.param("rid"), c.req.param("id")]);
  if (!r) return c.json({ error: "not_found", detail: "This render is no longer in the project." }, 404);
  if (r.for_clip) return c.json({ error: "not_supported", detail: "A clip's render plays in its clip and isn't put in Drive. Export the video to keep a file of it." }, 422);
  if (r.status !== "done" || !r.asset_id) return c.json({ error: "not_ready", detail: "The render isn't finished yet." }, 409);
  if (r.drive_status === "done" || ((r.drive_status === "waiting" || r.drive_status === "uploading") && !driveStale(r))) {
    return c.json(out(r));
  }
  await askDrive(c.env, new URL(c.req.url).origin, r.id);
  return c.json(out((await get<Row>("SELECT * FROM renders_360 WHERE id = ?", [r.id]))!));
});

// The queue's delivery: copy one render to Drive. Always a 2xx: a render that
// is gone, already copied, or held by another delivery has nothing for this
// one to do, and a failure is kept on the render for a person to retry.
renders360.post("/api/renders360/drive", async (c) => {
  const body = await c.req.text();
  const signed = await verifyDelivery(body, {
    signature: c.req.header("X-Queue-Signature") ?? null,
    timestamp: c.req.header("X-Queue-Timestamp") ?? null,
    keyId: c.req.header("X-Queue-Key-Id") ?? null,
  }).catch(() => false);
  if (!signed) return c.json({ error: "unauthorized" }, 401);
  let rid = "";
  try {
    rid = String((JSON.parse(body) as { render_id?: unknown }).render_id ?? "");
  } catch {
    /* answered below */
  }
  const now = Date.now();
  const claim = await run("UPDATE renders_360 SET drive_status = 'uploading', drive_at = ? WHERE id = ? AND status = 'done' AND drive_status = 'waiting'", [now, rid]);
  if (!claim.changes) return c.json({ ok: true, status: "nothing to do" });
  const r = (await get<Row>("SELECT * FROM renders_360 WHERE id = ?", [rid]))!;
  const copied = await copyToDrive(c.env, r);
  if ("error" in copied) {
    await run("UPDATE renders_360 SET drive_status = 'failed', drive_error = ? WHERE id = ? AND drive_status = 'uploading' AND drive_at = ?", [copied.error, rid, now]);
    return c.json({ ok: true, status: "failed" });
  }
  await joinProject(r, r.asset_id!, copied.fileId);
  await run("UPDATE renders_360 SET drive_status = 'done', drive_file_id = ?, drive_error = NULL WHERE id = ? AND drive_status = 'uploading' AND drive_at = ?", [copied.fileId, rid, now]);
  return c.json({ ok: true, status: "done" });
});

const driveStale = (r: Row) => Date.now() - (r.drive_at ?? 0) > DRIVE_STALE_MS;

/** Ask the queue to copy a finished render to Drive. A queue that can't take it is said on the render. */
async function askDrive(env: Env, origin: string, rid: string) {
  const now = Date.now();
  await run("UPDATE renders_360 SET drive_status = 'waiting', drive_error = NULL, drive_at = ? WHERE id = ?", [now, rid]);
  try {
    await enqueueJob(env, {
      targetUrl: `${origin}/api/renders360/drive`,
      payload: { render_id: rid },
      runAt: new Date(now),
      // Per render and per asking: Try again is an asking of its own.
      idempotencyKey: `render360-drive-${new URL(origin).host}-${rid}-${now}`,
      maxAttempts: 3,
    });
  } catch {
    await run("UPDATE renders_360 SET drive_status = 'failed', drive_error = ? WHERE id = ? AND drive_at = ?", ["Couldn't start the copy to Drive.", rid, now]);
  }
}

/** Drive's reason, without the render's link: it reads the file for days. */
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "the render's link").slice(0, 300);

/** Put the render's file in the folder of its camera original in Drive, as a new file. */
async function copyToDrive(env: Env, r: Row): Promise<{ fileId: string } | { error: string }> {
  if (!r.job_id || !env.CLAWNIFY_TOKEN) return { error: "Rendering from 360 originals is not configured." };
  let url: string | undefined;
  try {
    // The job hands out a fresh link to its file each time it is read.
    const job = await getVideo360Reframe(sdk(env), r.job_id);
    if (job.status === "done") url = job.files[0]?.url;
  } catch (e) {
    if (e instanceof ClawnifyServicesError && (e.status === 404 || e.status === 410)) {
      return { error: "The render service no longer keeps this render's file. Render it again to put it in Drive." };
    }
    return { error: "The render service didn't answer. Try again." };
  }
  if (!url) return { error: "The render service no longer keeps this render's file. Render it again to put it in Drive." };
  let folderId: string | null;
  try {
    folderId = await driveParent(env, r.camera_file_id);
  } catch (e) {
    return { error: `Couldn't find the camera original's folder: ${reason(e)}` };
  }
  if (!folderId) return { error: "The camera original is in no folder the Drive connection can see." };
  const asset = await get<{ name: string }>("SELECT name FROM assets WHERE id = ?", [r.asset_id]);
  try {
    const file = await driveUploadFromLink(env, { url, name: asset?.name ?? "360 render.mp4", mimeType: "video/mp4", folderId });
    return { fileId: file.id };
  } catch (e) {
    return { error: reason(e) };
  }
}

/**
 * The render as a clip of its project, in its original's folder: a reference
 * to the library video, so deleting the project never deletes it. With the
 * Drive file's id as its key, looking in the folder again skips the file.
 */
async function joinProject(r: Row, assetId: string, driveFileId?: string) {
  const clip = await get<{ name: string; folder: string; language: string }>(
    `SELECT a.name, f.folder, f.language FROM assets a, project_footage f WHERE a.id = ? AND f.id = ? AND f.project_id = ?`,
    [assetId, r.footage_id, r.project_id],
  );
  if (!clip) return;
  await run(
    `INSERT INTO project_footage (project_id, drive_file_id, source_kind, name, folder, language, status, asset_id)
     SELECT ?, ?, 'library', ?, ?, ?, 'ready', ?
      WHERE EXISTS (SELECT 1 FROM edit_projects WHERE id = ?)
        AND NOT EXISTS (SELECT 1 FROM project_footage WHERE project_id = ? AND source_kind = 'library' AND asset_id = ?)`,
    [r.project_id, `asset:${assetId}`, clip.name, clip.folder, clip.language, assetId, r.project_id, r.project_id, assetId],
  );
  if (!driveFileId) return;
  // A look in the folder since the copy may have listed the file to bring in.
  await run(
    `DELETE FROM project_footage WHERE project_id = ? AND drive_file_id = ? AND source_kind = 'drive' AND asset_id IS NULL AND status IN ('waiting', 'failed')`,
    [r.project_id, driveFileId],
  );
  await run(
    "UPDATE project_footage SET drive_file_id = ? WHERE project_id = ? AND source_kind = 'library' AND asset_id = ?",
    [driveFileId, r.project_id, assetId],
  ).catch(() => {
    // Already being brought in from the folder: that copy stands for it.
  });
}

/** Bring one render up to date with its job; a finished one joins the library and the project, once, then goes to Drive. */
async function settle(env: Env, origin: string, r: Row) {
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
  if (r.status === "done" && (r.drive_status === "waiting" || r.drive_status === "uploading") && driveStale(r)) {
    await run("UPDATE renders_360 SET drive_status = 'failed', drive_error = 'The copy to Drive stopped part way. Try again.' WHERE id = ? AND drive_at = ?", [r.id, r.drive_at]);
    return;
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
  const done = await run("UPDATE renders_360 SET status = 'done', stage = NULL, asset_id = ?, updated_at = ? WHERE id = ? AND status = 'importing'", [asset!.id, Date.now(), r.id]);
  if (!done.changes) return;
  // A clip's render plays in that clip; the clip is already read and logged.
  if (r.for_clip) return;
  await joinProject(r, asset!.id);
  // The new clip is read like any other.
  const step = await get<{ footage_step_at: string | null }>("SELECT footage_step_at FROM edit_projects WHERE id = ?", [r.project_id]);
  await bookStep(env, origin, r.project_id, { after: "read", bookedAt: step?.footage_step_at ?? null });
  await askDrive(env, origin, r.id);
}

// ── A clip's render: deleted once no saved cut names it ─────────────────────

/** Leaves out a library video that is a clip's render (`alias` names the assets table). */
export const notClipRender = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM renders_360 cr WHERE cr.asset_id = ${alias}.id AND cr.for_clip = 1)`;

// A day, so undoing back to an earlier aim, or reverting an Ask edit, finds its render still there.
const UNUSED_MS = 24 * 3600_000;
const CHECK_BATCH = 20;

/**
 * Whether a saved cut names render `r`: its project's, one of that project's
 * videos (they cut from its footage), an Ask edit under way, or the cut an
 * applied Ask edit would revert to. Render ids are random, so the quoted id
 * matches nothing else.
 */
const NAMED = `EXISTS (SELECT 1 FROM edit_projects p WHERE (p.id = r.project_id OR p.parent_id = r.project_id)
  AND (p.edl LIKE '%"' || r.id || '"%' OR EXISTS (SELECT 1 FROM ask_jobs j WHERE j.project_id = p.id AND (
    (j.status IN ('proposed', 'queued', 'running') AND (j.base_edl LIKE '%"' || r.id || '"%' OR j.result_edl LIKE '%"' || r.id || '"%'))
    OR (j.status = 'applied' AND j.reverted_at IS NULL AND j.result_edl = p.edl AND j.base_edl LIKE '%"' || r.id || '"%')))))`;

/**
 * Look at a few clips' renders, the longest unlooked-at first: one a saved cut
 * names is kept; one none names is marked, and deleted once a day has passed
 * with none naming it. Runs with the library's sweep.
 */
export async function sweepClipRenders(env: Env): Promise<void> {
  const now = Date.now();
  const rows = await query<Row & { named: number }>(
    `SELECT r.*, ${NAMED} AS named FROM renders_360 r
      WHERE r.for_clip = 1 AND r.status = 'done' AND r.asset_id IS NOT NULL
      ORDER BY COALESCE(r.checked_at, 0), r.rowid LIMIT ?`,
    [CHECK_BATCH],
  );
  for (const r of rows) {
    if (!r.named && r.unused_since && now - r.unused_since > UNUSED_MS && (await dropClipRender(env, r)) === "dropped") continue;
    const since = r.named ? null : (r.unused_since ?? now);
    await run("UPDATE renders_360 SET unused_since = ?, checked_at = ? WHERE id = ?", [since, now, r.id]);
  }
}

/**
 * Delete a clip's render and its video. "in_use" when its video is used as a
 * library video after all (a cut or a project names it): kept. "failed" when
 * the media service didn't delete it: kept, and tried again later.
 */
async function dropClipRender(env: Env, r: Pick<Row, "id" | "asset_id">): Promise<"dropped" | "in_use" | "failed"> {
  const a = r.asset_id
    ? await get<{ id: string; key: string; media_uid: string | null; proxy_key: string | null }>("SELECT id, key, media_uid, proxy_key FROM assets WHERE id = ?", [r.asset_id])
    : null;
  if (a) {
    const claim = await run(
      `UPDATE assets SET deleting = 1 WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM library_highlights h WHERE h.asset_id = assets.id AND h.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM project_footage f WHERE f.asset_id = assets.id AND f.status != 'removed')
        AND NOT EXISTS (SELECT 1 FROM edit_projects WHERE edl LIKE ?)`,
      [a.id, `%"asset:${a.id}"%`],
    );
    if (!claim.changes) return "in_use";
    try {
      if (a.media_uid) await deleteMedia({ servicesUrl: env.SERVICES_URL, token: env.CLAWNIFY_TOKEN }, a.media_uid);
      else await deleteUpload(a.key);
    } catch {
      return "failed";
    }
    if (a.proxy_key) await deleteUpload(a.proxy_key).catch(() => {});
    await run("DELETE FROM assets WHERE id = ?", [a.id]);
  }
  await run("DELETE FROM renders_360 WHERE id = ?", [r.id]);
  return "dropped";
}

/**
 * Delete a project's clip renders with it. How many the media service kept,
 * to try again. One used as a library video stays one: without its render
 * row it is listed like any other.
 */
export async function dropProjectClipRenders(env: Env, projectId: string): Promise<number> {
  const rows = await query<Pick<Row, "id" | "asset_id">>("SELECT id, asset_id FROM renders_360 WHERE project_id = ? AND for_clip = 1 AND asset_id IS NOT NULL", [projectId]);
  let left = 0;
  for (const r of rows) if ((await dropClipRender(env, r)) === "failed") left++;
  return left;
}
