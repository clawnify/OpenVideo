// End-to-end check of OpenVideo's footage-from-Drive routes: the real Hono
// server over node:sqlite, with Drive, the media/analysis services and the
// queue stubbed at fetch. Run it with `pnpm test:e2e`, which bundles the
// server first. By hand: node run.mjs <bundle.mjs> <schema.sql>, the bundle
// path relative to this file and the schema path to the working directory.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { cameraFile, pictureRuns, stamps } from "../camera-file.mjs";

const [bundlePath, schemaPath] = process.argv.slice(2);
let n = 0;
const fresh = async () => (await import(`${bundlePath}?${n++}`)).default;

function storage() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(schemaPath, "utf8"));
  return {
    db,
    binding: {
      async query(sql, params = []) {
        // Production D1 rejects the UNION-based batch insert even though
        // node:sqlite accepts it. Keep the regression inside the real routes.
        if (sql.includes('INSERT INTO footage_highlights') && (sql.match(/UNION ALL/gi)?.length ?? 0) >= 7) {
          throw new Error('D1_ERROR: too many terms in compound SELECT: SQLITE_ERROR');
        }
        assert.ok(params.length <= 100, 'D1 allows at most 100 bound parameters');
        if (sql.includes('INSERT INTO footage_highlights') && sql.includes("'person'") && world.beforePersonPick) {
          const before = world.beforePersonPick; world.beforePersonPick = null; await before();
        }
        if (sql.includes('WITH clips(id, name, edl, creation_batch, highlight_id)') && world.beforePortraitInsert) {
          const before = world.beforePortraitInsert; world.beforePortraitInsert = null; await before();
        }
        const st = db.prepare(sql);
        const p = params.map((v) => (typeof v === "boolean" ? Number(v) : v === undefined ? null : v));
        if (/^\s*(select|pragma|with)/i.test(sql) || /\breturning\b/i.test(sql)) return { rows: st.all(...p) };
        const r = st.run(...p);
        return { rows: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      },
    },
  };
}

// ── the outside world ─────────────────────────────────────────────────────
const folderEntry = (id, name) =>
  `<div class="flip-entry" id="entry-${id}" tabindex="0" role="link"><div class="flip-entry-info"><a href="https://drive.google.com/drive/folders/${id}" target="_blank"><div class="flip-entry-list-icon"><div aria-label="Folder" class="drive-sprite-folder-list-shared-icon"></div></div><div class="flip-entry-title">${name}</div></a></div></div>`;
const fileEntry = (id, name, type = "video/mp4") =>
  `<div class="flip-entry" id="entry-${id}" tabindex="0" role="link"><div class="flip-entry-info"><a href="https://drive.google.com/file/d/${id}/view?usp=drive_web" target="_blank"><div class="flip-entry-list-icon"><img src="https://drive-thirdparty.googleusercontent.com/16/type/${type}" alt=""/></div><div class="flip-entry-title">${name}</div></a></div></div>`;
const page = (title, entries) => `<html><head><title>${title}</title></head><body>${entries.join("")}</body></html>`;
const fid = (s) => (s + "_".repeat(28)).slice(0, 28);

const world = {
  titlePrompts: [],
  drive: {},
  media: new Map(), // uid → { polls, name, deleted, pendingUpload }
  uploads: new Map(), // uid → { size, at, name, patches }: uploads opened on the media service
  big: {}, // Drive file id → { size, refuseFrom }: files Drive serves only in pieces
  jobs: new Map(),
  calls: [],
  importRefusal: null,
  analyzeRefusal: null,
  prompts: [],
  modelRefusal: null,
  vtt: "WEBVTT\n\n1\n00:00:04.800 --> 00:00:09.600\nWe made it.\n",
};
// The platform's delivery signature, with a key of our own served as its JWKS.
const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
world.jwk = await crypto.subtle.exportKey("jwk", signing.publicKey);
async function signed(body) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signing.privateKey, new TextEncoder().encode(`${ts}.${body}`)));
  return { "X-Queue-Signature": btoa(String.fromCharCode(...sig)), "X-Queue-Timestamp": String(ts), "X-Queue-Key-Id": "test" };
}
function setDrive(extra = []) {
  world.drive = {
    [fid("day1")]: page("Day 1", [folderEntry(fid("camb"), "Cam B"), folderEntry(fid("testi"), "Testimonials"), folderEntry(fid("photos"), "Photos")]),
    [fid("camb")]: page("Cam B", [fileEntry(fid("b1"), "B_0001.MP4"), fileEntry(fid("b2"), "B_0002.MP4"), ...extra]),
    [fid("testi")]: page("Testimonials", [folderEntry(fid("t1"), "Testimonial 1")]),
    [fid("t1")]: page("Testimonial 1", [fileEntry(fid("c1"), "C_9193.MP4"), fileEntry(fid("d1"), "D_7423.MP4")]),
    [fid("photos")]: page("Photos", [fileEntry(fid("p1"), "P_0001.JPG", "image/jpeg")]),
  };
}
setDrive();

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let uidN = 0;
// `n` bytes, made as they are read: a piece of a big file costs no memory.
const ZEROS = new Uint8Array(1 << 20);
const zeros = (n) => {
  let left = n;
  return new ReadableStream({
    pull(c) {
      if (left <= 0) return c.close();
      const k = Math.min(left, ZEROS.length);
      c.enqueue(ZEROS.subarray(0, k));
      left -= k;
    },
  });
};
const quotaPage = () =>
  new Response("<html><head><title>Google Drive - Quota exceeded</title></head><body>Too many users have viewed or downloaded this file recently.</body></html>", {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = init.method ?? "GET";
  world.calls.push(`${method} ${url}`);
  const u = new URL(url);
  if (u.hostname === "drive.google.com" && u.pathname === "/embeddedfolderview") {
    const html = world.drive[u.searchParams.get("id")];
    return html ? new Response(html, { status: 200, headers: { "content-type": "text/html" } }) : new Response("no", { status: 404 });
  }
  if (u.hostname === "drive.usercontent.google.com") {
    const range = new Headers(init.headers ?? {}).get("range");
    const ranged = range !== null;
    const id = u.searchParams.get("id");
    // A camera's file, served byte for byte; Drive refuses pieces from `refuseFrom` on.
    const cam = world.camera?.[id];
    if (cam) {
      if (!ranged) return new Response("x".repeat(64), { status: 200, headers: { "content-type": "video/mp4", "content-length": String(cam.bytes.length) } });
      const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(a);
      const end = Math.min(Number(b), cam.bytes.length - 1);
      if (cam.refuseFrom !== undefined && end >= cam.refuseFrom) return quotaPage();
      return new Response(cam.bytes.slice(start, end + 1), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${start}-${end}/${cam.bytes.length}` } });
    }
    // Over Drive's daily download limit: the whole file gets the quota page,
    // a piece its bytes, unless Drive is refusing pieces from some point on.
    const big = world.big[id];
    if (big) {
      if (!ranged) {
        (world.wholeAsks ??= []).push(id);
        return quotaPage();
      }
      const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = Number(a);
      const end = Math.min(Number(b), big.size - 1);
      if (big.refuseFrom !== undefined && start >= big.refuseFrom) return quotaPage();
      return new Response(zeros(end - start + 1), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${start}-${end}/${big.size}` } });
    }
    const served = world.servedSizes?.[id];
    if (served && !ranged) return new Response("x".repeat(64), { status: 200, headers: { "content-type": "video/mp4", "content-length": String(served) } });
    // Over the limit and refusing pieces too: nothing gets it in but waiting.
    if (id === fid("q1") && !world.quotaLifted) return quotaPage();
    if (id.startsWith("conn") && id !== "conn_big___________________" && !ranged) {
      // Over Drive's daily download limit: ranged reads still work, the whole file doesn't.
      return quotaPage();
    }
    return ranged
      ? new Response("xx", { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-1/123456789" } })
      : new Response("x".repeat(64), { status: 200, headers: { "content-type": "video/mp4", "content-length": "123456789" } });
  }
  // The broker's link to one piece it fetched (see proxyRequest below).
  if (u.hostname === "temp.r2.test" && u.pathname.startsWith("/piece/")) {
    const [a, b] = u.pathname.split("/").pop().split("-").map(Number);
    return new Response(zeros(b - a + 1), { status: 200, headers: { "content-type": "video/mp4" } });
  }
  // The media service's resumable upload, with the video host's rules: a
  // named user agent ("error code: 1010" otherwise), a piece only at the
  // upload's own offset, at most 200 MiB, and every piece but the last at
  // least 5 MiB and a multiple of 256 KiB.
  if (u.hostname === "upload.test") {
    const id = u.pathname.split("/").pop();
    const up = world.uploads.get(id);
    const h = new Headers(init.headers ?? {});
    if (!h.get("user-agent")) return new Response("error code: 1010", { status: 403 });
    if (h.get("tus-resumable") !== "1.0.0") return new Response(null, { status: 412 });
    if (!up || world.media.get(id)?.deleted) return new Response(null, { status: 404 });
    if (method === "HEAD") return new Response(null, { status: 200, headers: { "Upload-Offset": String(up.at), "Upload-Length": String(up.size) } });
    if (method === "PATCH") {
      if (world.refusePatches === id) return new Response("Decoding Error", { status: 400 });
      if (world.patchFails?.(id, up.at)) return new Response("busy", { status: 503 });
      if (Number(h.get("upload-offset")) !== up.at) return new Response(null, { status: 409 });
      if (h.get("content-type") !== "application/offset+octet-stream") return new Response(null, { status: 415 });
      let n = 0;
      for await (const chunk of init.body) {
        n += chunk.byteLength;
        // What a camera's preview brings in is kept, to be checked byte for byte.
        if (/\.lrv$/i.test(up.name)) (up.data ??= []).push(Uint8Array.from(chunk));
      }
      const last = up.at + n === up.size;
      if (n > 200 * 2 ** 20 || up.at + n > up.size || (!last && (n < 5 * 2 ** 20 || n % (256 * 1024) !== 0))) {
        return new Response("bad chunk", { status: 400 });
      }
      up.patches.push(up.at);
      up.at += n;
      if (last) world.media.get(id).pendingUpload = false;
      return new Response(null, { status: 204, headers: { "Upload-Offset": String(up.at) } });
    }
  }
  if (u.hostname === "svc.test") {
    if (u.pathname === "/media/uploads" && method === "POST") {
      const body = JSON.parse(init.body);
      const id = (++uidN).toString(16).padStart(32, "0");
      world.media.set(id, { polls: 0, name: body.name, pendingUpload: true });
      world.uploads.set(id, { size: body.size, at: 0, name: body.name, patches: [] });
      return json(201, { id, upload_url: `https://upload.test/tus/${id}?tusv2=true`, expires_at: new Date(Date.now() + 6 * 3600_000).toISOString() });
    }
    // A video above 1080p: parts go to the service's own storage, then it
    // makes the playable copy. Refused at or below 1080p, and when full.
    if (u.pathname === "/media/originals" && method === "POST") {
      const body = JSON.parse(init.body);
      if (Math.min(body.width, body.height) <= 1080) return json(422, { error: "invalid_request", detail: "an original is kept only for a video above 1080p" });
      if (world.originalsFull) return json(409, { error: "originals_full", detail: "this workspace keeps 200 of 200 GB of originals" });
      const id = `eu-00000000-0000-4000-8000-${(++uidN).toString(16).padStart(12, "0")}`;
      (world.originals ??= new Map()).set(id, { name: body.name, size: body.size, asked: [] });
      return json(201, { id, upload_id: `up-${id}`, part_size: 64 * 2 ** 20, parts: Math.ceil(body.size / (64 * 2 ** 20)) });
    }
    const orig = /^\/media\/originals\/((?:eu|us)-[0-9a-f-]{36})(?:\/(parts|complete))?$/.exec(u.pathname);
    if (orig) {
      const o = world.originals?.get(orig[1]);
      if (!o) return json(404, { error: "not_found" });
      if (method === "DELETE") { o.abandoned = u.searchParams.get("upload_id"); return new Response(null, { status: 204 }); }
      const body = JSON.parse(init.body);
      if (body.upload_id !== `up-${orig[1]}`) return json(422, { error: "upload_incomplete", detail: "no such upload" });
      if (orig[2] === "parts") {
        o.asked.push(...body.part_numbers);
        return json(200, { urls: Object.fromEntries(body.part_numbers.map((n) => [n, `https://r2.test/${orig[1]}?partNumber=${n}`])) });
      }
      const n = Math.ceil(o.size / (64 * 2 ** 20));
      if (body.parts.length !== n) return json(422, { error: "upload_incomplete", detail: "parts are missing" });
      const id = (++uidN).toString(16).padStart(32, "0");
      world.media.set(id, { polls: 0, name: body.name, original: orig[1] });
      return json(201, { id, state: "downloading", ready: false, original: true });
    }
    if (u.pathname === "/media/import") {
      if (world.importRefusal) return json(409, world.importRefusal);
      const id = (++uidN).toString(16).padStart(32, "0");
      world.media.set(id, { polls: 0, name: JSON.parse(init.body).name });
      (world.importUrls ??= []).push(JSON.parse(init.body).url);
      return json(201, { id, state: "downloading", ready: false });
    }
    if (u.pathname === "/media/transcode" && method === "POST") {
      world.transcodes = (world.transcodes ?? 0) + 1;
      (world.transcodeUrls ??= []).push(JSON.parse(init.body).url);
      return json(202, { job_id: `00000000-0000-0000-0000-00000000000${world.transcodes}` });
    }
    const tj = /^\/media\/transcode\/([0-9a-f-]{36})$/.exec(u.pathname);
    if (tj) {
      world.tpolls = (world.tpolls ?? 0) + 1;
      if (world.tpolls < 2) return json(200, { status: "running" });
      const id = (++uidN).toString(16).padStart(32, "0");
      world.media.set(id, { polls: 0, name: "re-encoded" });
      return json(200, { status: "done", id });
    }
    let m = /^\/media\/([0-9a-f]{32})$/.exec(u.pathname);
    if (m && method === "DELETE") {
      if (world.beforeMediaDelete) { const before = world.beforeMediaDelete; world.beforeMediaDelete = null; await before(); }
      if (world.refuseMediaDeletes > 0) {
        world.refuseMediaDeletes--;
        (world.refusedDeletes ??= []).push(m[1]);
        return json(503, { error: "media_failed", detail: "storage is busy" });
      }
      const v = world.media.get(m[1]);
      if (!v || v.deleted) return json(404, { error: "not_found" });
      v.deleted = true;
      return new Response(null, { status: 204 });
    }
    if (m) {
      const v = world.media.get(m[1]);
      if (!v || v.deleted) return json(404, { error: "not_found" });
      if (v.pendingUpload) return json(200, { id: m[1], state: "pendingupload", ready: false, duration: null, error: null });
      v.polls++;
      if (v.name === "HIGH.MP4") return json(200, { id: m[1], state: "error", ready: false, duration: null, error: "The video bitrate exceeded the maximum acceptable value of 200 Mbps." });
      const ready = v.polls >= 2;
      const length = v.name === "SHORT.MP4" ? 0.28 : 60;
      return json(200, { id: m[1], state: ready ? "ready" : "inprogress", ready, duration: ready ? length : null, error: null,
        ...(v.name === "TALK.MP4" ? { width: 1920, height: 1080, analysis: (v.prepares ?? 0) >= 1 ? "ready" : "none" } : {}) });
    }
    m = /^\/media\/([0-9a-f]{32})\/prepare$/.exec(u.pathname);
    if (m) {
      const v = world.media.get(m[1]);
      v.prepares = (v.prepares ?? 0) + 1;
      return json(200, { id: m[1], state: "ready", ready: true, duration: 60, download: { status: "ready", percent: 100 }, analysis: v.prepares >= 2 ? "ready" : "preparing" });
    }
    // The 360 service: a job is queued, runs, then is done with one MP4 (or
    // fails, when the start asked for it with a moment starting at 99 s).
    if (u.pathname === "/video/360/reframe" && method === "POST") {
      if (world.v360Refusal) return json(world.v360Refusal.status, world.v360Refusal.body);
      const body = JSON.parse(init.body);
      // As the service checks it (apps/services/src/video360.ts).
      if (!/^[A-Za-z0-9_-]{10,200}$/.test(body.source?.drive?.file_id ?? "")) return json(400, { error: "invalid_request", detail: "source.drive.file_id must be a Google Drive file id" });
      const id = `00000000-0000-4000-8000-${String((world.v360 ??= new Map()).size + 1).padStart(12, "0")}`;
      world.v360.set(id, { body, polls: 0 });
      return json(202, { job_id: id, status: "queued" });
    }
    m = /^\/video\/360\/reframe\/([0-9a-f-]{36})$/.exec(u.pathname);
    if (m) {
      const j = world.v360?.get(m[1]);
      if (!j) return json(404, { error: "not_found", detail: "no such job" });
      j.polls++;
      if (j.polls === 1) return json(200, { status: "queued" });
      if (j.polls === 2) return json(200, { status: "running", stage: "Rendering clip 1 of 1" });
      if (j.body.clips[0].start === 99) return json(200, { status: "failed", error: "unsupported_file", detail: "This isn't an Insta360 camera file this service can read." });
      return json(200, { status: "done", files: [{ url: `https://r2.test/360/${m[1]}.mp4`, expires_at: "2026-12-10T00:00:00Z", size: 4321, start: j.body.clips[0].start, end: j.body.clips[0].end }] });
    }
    m = /^\/media\/([0-9a-f]{32})\/playback$/.exec(u.pathname);
    if (m && method === "POST") {
      return json(200, { hls: `https://stream.test/${m[1]}/manifest/video.m3u8`, thumbnail: `https://stream.test/${m[1]}/thumbnails/thumbnail.jpg?time={time}s&height=360` });
    }
    if (u.pathname === "/video/edit" && method === "POST") {
      world.lastEdit = JSON.parse(init.body);
      if (world.editRefusal) return json(422, world.editRefusal);
      world.renders = (world.renders ?? 0) + 1;
      return json(202, { job_id: `render${world.renders}`, status: "running" });
    }
    if (u.pathname === "/video/analyze") {
      if (world.analyzeRefusal) return json(world.analyzeRefusal.status, world.analyzeRefusal.body);
      const body = JSON.parse(init.body);
      const job = `job${world.jobs.size + 1}`;
      world.jobs.set(job, { polls: 0, source: body.source, framing: body.schema?.properties?.shots ? body.window : null });
      return json(202, { job_id: job, status: "running" });
    }
    m = /^\/video\/analyze\/(job\d+)$/.exec(u.pathname);
    if (m) {
      const j = world.jobs.get(m[1]);
      j.polls++;
      if (j.polls < 2) return json(200, { status: "running" });
      // Framing for 9:16 (server/reframe.ts): one person speaking through the stretch.
      if (j.framing) {
        const clock = (t) => `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}:${(t % 60).toFixed(3).padStart(6, "0")}`;
        return json(200, { status: "done", result: { shots: [{ from: clock(j.framing.start), to: clock(j.framing.end), layout: "speaker", confidence: "high", reason: "one person speaking",
          subjects: [{ label: "guest", region: { x: 0.4, y: 0.1, width: 0.2, height: 0.6 } }] }] } });
      }
      return json(200, {
        status: "done",
        result: {
          summary: `Log of ${j.source}`,
          kind: j.source.endsWith("1") ? "interview" : "b-roll",
          quality: "good",
          issues: "",
          quotes: [{ start: "0:05", end: "0:09.5", text: "We made it.", speaker: "woman in a red jacket" }],
          moments: [{ start: "0:20", end: "0:26", description: "Crowd at the booth" }],
          visible_text: ["Northwind"],
        },
      });
    }
  }
  if (u.hostname === "stream.test" && u.pathname.endsWith("/thumbnail.jpg")) {
    (world.stills ??= []).push(url);
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } });
  }
  if (u.hostname === "services.clawnify.com" && u.pathname === "/.well-known/jwks.json") {
    return json(200, { keys: [{ ...world.jwk, kid: "test" }] });
  }
  if (u.hostname === "svc.test" && /^\/media\/[0-9a-f]{32}\/captions\/en$/.test(u.pathname)) {
    return new Response(world.vtt, { status: 200, headers: { "content-type": "text/vtt" } });
  }
  if (u.hostname === "openrouter.ai") {
    const body = JSON.parse(init.body);
    const prompt = body.messages[0].content;
    // A search's title: kept apart, so the reading's prompts stay countable.
    if (prompt.startsWith("Name a search")) {
      world.titlePrompts.push(prompt);
      const title = prompt.includes("other searches are titled") ? "Wipeouts" : "Booth sizzle";
      return json(200, { choices: [{ message: { content: JSON.stringify({ title }) } }] });
    }
    world.prompts.push(prompt);
    if (world.beforeModel) { const before = world.beforeModel; world.beforeModel = null; await before(); }
    if (world.modelRefusal) return new Response(world.modelRefusal.body, { status: world.modelRefusal.status });
    // Ask: the editor's operations are offered as tools; answer from the queue.
    if (body.tools && world.askReplies) {
      world.askBodies.push(body);
      const next = world.askReplies.shift();
      return json(200, { choices: [{ message: (typeof next === "function" ? next(body) : next) ?? { content: "Done." } }] });
    }
    // Clips from a long video (server/clips.ts): the moments to cut.
    if (prompt.startsWith("You cut short vertical videos")) {
      return json(200, { choices: [{ message: { content: JSON.stringify(world.clipPicks) } }] });
    }
    // Choosing the best: the b-roll, last listed first, then the soundbites as
    // stand-ins. By score alone the soundbites (5) would come first.
    if (/^PICK 1: /m.test(prompt)) {
      const picks = [...prompt.matchAll(/^PICK (\d+): (soundbite|b-roll),/gm)].map((m) => ({ n: Number(m[1]), kind: m[2] }));
      const content = JSON.stringify({
        best: picks.filter((x) => x.kind === "b-roll").map((x) => x.n).reverse(),
        reserve: picks.filter((x) => x.kind === "soundbite").map((x) => x.n),
      });
      return json(200, { choices: [{ message: { content } }] });
    }
    // One answer per clip in the prompt: a soundbite where there is speech,
    // a shot everywhere, and B_0003 set aside.
    const clips = [...prompt.matchAll(/^CLIP (\d+): "([^"]+)"/gm)].map((m) => ({ n: Number(m[1]), name: m[2] }));
    const content = JSON.stringify({
      clips: clips.map(({ n, name }) =>
        name === "B_0003.MP4"
          ? { clip: n, use: false, skip_reason: "camera pointed at the floor", highlights: [] }
          : {
              clip: n,
              use: true,
              skip_reason: "",
              highlights: [
                ...Array.from({ length: world.extraHighlights ?? 0 }, (_, i) => ({ kind: "broll", start: 30 + i * 10, end: 35 + i * 10, text: `Additional moment ${i}`, speaker: "", score: 3, reason: "distinct moment" })),
                { kind: "broll", start: "0:20", end: "0:26", text: `Crowd at the booth (${name})`, speaker: "", score: 3, reason: "energy" },
                ...(prompt.includes("Transcript:") ? [{ kind: "soundbite", start: "0:05.2", end: "0:09", text: "We made it.", speaker: "woman in a red jacket", score: 5, reason: "the day in three words" }] : []),
              ],
            },
      ),
    });
    return json(200, { choices: [{ message: { content } }] });
  }
  if (u.hostname === "queue.test") {
    if (world.failNextEnqueue) { world.failNextEnqueue = false; return json(503, { error: "busy" }); }
    const body = JSON.parse(init.body);
    world.lastEnqueue = body;
    return json(201, { id: `qjob_${world.calls.length}`, job_id: `qjob_${world.calls.length}`, status: "pending", run_at: body.run_at });
  }
  // Where the follow detector and its runtime are published: whatever the test serves.
  if (u.hostname === "huggingface.co" || u.hostname === "cdn.jsdelivr.net") {
    world.trackFetches = [...(world.trackFetches ?? []), { url, headers: Object.fromEntries(new Headers(init.headers ?? {})) }];
    return world.trackFile ? new Response(world.trackFile, { status: 200 }) : new Response("down", { status: 503 });
  }
  throw new Error(`unexpected fetch ${method} ${url}`);
};

// ── the scenario ──────────────────────────────────────────────────────────
const MAX_WANTED_PLUS_ONE = () => 201;
const { db, binding } = storage();
const app = await fresh();
const env = { STORAGE: binding, UPLOADS: {}, CLAWNIFY_TOKEN: "clw_test", SERVICES_URL: "https://svc.test", CLAWNIFY_QUEUE_URL: "https://queue.test/queue" };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const call = async (method, path, body) => {
  const res = await app.request(`https://open-video.apps.clawnify.com${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  }, env, ctx);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};

// The same source map is readable across edits and concurrent measurements.
{
  db.prepare("INSERT INTO assets (id,key,name,content_type) VALUES ('map-song','song.mp3','Song','audio/mpeg')").run();
  const path = "/api/assets/map-song/music-map";
  const map = { version: 1, timebase: "source_seconds", duration: 2, bpm: 120, beats: [0, 0.5, 1, 1.5], cues: [{ at: 0, kind: "pulse_enters" }], sections: [{ start: 0, end: 2, energy: "high" }] };
  assert.deepEqual((await call("GET", path)).data, { map: null });
  assert.equal((await call("PUT", path, { ...map, beats: [1, 0.5] })).status, 422);
  assert.deepEqual((await call("PUT", path, map)).data, { map });
  assert.deepEqual((await call("PUT", path, { ...map, bpm: 121 })).data, { map });
  assert.deepEqual((await call("GET", path)).data, { map });
  assert.equal((await call("PUT", "/api/assets/missing/music-map", map)).status, 404);
  const labeled = { ...map, version: 2, segments: [{ start: 0, end: 0.5, label: "intro" }, { start: 0.5, end: 2, label: "chorus" }] };
  assert.equal((await call("PUT", path, { ...labeled, segments: [{start: 1, end: 2, label: "verse"}] })).status, 422);
  assert.deepEqual((await call("PUT", path, labeled)).data.map, labeled);
  assert.deepEqual((await call("PUT", path, map)).data.map, labeled, "a late beat-only result cannot erase song sections");
  const bars = { ...labeled, version: 3, downbeats: [0.5] };
  assert.equal((await call("PUT", path, { ...bars, downbeats: [0.51] })).status, 422);
  assert.deepEqual((await call("PUT", path, bars)).data.map, bars);
  assert.deepEqual((await call("PUT", path, labeled)).data.map, bars);
  db.prepare("DELETE FROM assets WHERE id = 'map-song'").run();
  assert.equal((await call("GET", path)).status, 404);
}


// 1. A project from a folder: every video in every folder inside it, no stills.
let r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day1")}?usp=sharing` });
assert.equal(r.status, 201, JSON.stringify(r.data));
assert.equal(r.data.name, "Day 1");
assert.deepEqual(r.data.footage, { folder: { id: fid("day1"), name: "Day 1" }, found: 4, added: 4, truncated: false });
const pid = r.data.id;
assert.ok(world.lastEnqueue, "a background step was booked");
assert.equal(world.lastEnqueue.target_url ?? world.lastEnqueue.targetUrl, "https://open-video.apps.clawnify.com/api/footage/step");
console.log("1 ok: project from folder, 4 videos, step booked:", world.lastEnqueue.idempotency_key ?? world.lastEnqueue.idempotencyKey);

// A link that isn't a folder, and a folder that isn't public.
r = await call("POST", "/api/projects", { folder: "https://example.com/x" });
assert.equal(r.status, 400);
r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("private")}` });
assert.equal(r.status, 422);
assert.match(r.data.detail, /shared with anyone who has the link/);
console.log("1b ok: bad link 400, private folder 422");

// 2. Reads move it on: import → ready → analysis copy → log.
const statuses = async () => {
  const x = await call("GET", `/api/projects/${pid}/footage?logs=0`);
  assert.equal(x.status, 200, JSON.stringify(x.data));
  return x.data;
};
let f = await statuses();
assert.equal(f.counts.importing, 4, JSON.stringify(f.counts));
assert.deepEqual(f.items.map((i) => i.folder), ["Day 1/Cam B", "Day 1/Cam B", "Day 1/Testimonials/Testimonial 1", "Day 1/Testimonials/Testimonial 1"]);
const enqueuesAfterFirstRead = world.calls.filter((c) => c.includes("queue.test")).length;
f = await statuses();
assert.equal(world.calls.filter((c) => c.includes("queue.test")).length, enqueuesAfterFirstRead, "a read within the booked minute books nothing more");
for (let i = 0; i < 6 && f.counts.logged < 4; i++) f = await statuses();
assert.equal(f.counts.ready, 4, JSON.stringify(f.counts));
assert.equal(f.counts.logged, 4, JSON.stringify(f.counts));
assert.equal(f.next_step_at, null, "nothing left: no step booked");
assert.deepEqual(f.items[0].log, { summary: f.items[0].log.summary, kind: f.items[0].log.kind, quality: "good" }, "logs=0 gives the short log");
assert.equal(f.items[0].asset.duration, 60);
console.log("2 ok: imported and logged in", world.jobs.size, "analysis jobs");

// 3. The full log, paged and narrowed.
r = await call("GET", `/api/projects/${pid}/footage?limit=1`);
assert.equal(r.data.items.length, 1);
assert.equal(r.data.next_offset, 1);
assert.deepEqual(r.data.items[0].log.quotes, [{ start: 5, end: 9.5, text: "We made it.", speaker: "woman in a red jacket" }]);
r = await call("GET", `/api/projects/${pid}/footage?folder=Day 1/Testimonials`);
assert.equal(r.data.items.length, 2);
r = await call("GET", `/api/projects/${pid}/footage?folder=Day 1/Test`);
assert.equal(r.data.items.length, 0, "a folder prefix matches whole folder names only");
r = await call("GET", `/api/projects/${pid}/footage?kind=interview`);
assert.ok(r.data.items.length >= 1 && r.data.items.every((i) => i.log.kind === "interview"));
const one = await call("GET", `/api/projects/${pid}/footage/${r.data.items[0].id}`);
assert.equal(one.status, 200);
assert.equal(one.data.log.moments[0].description, "Crowd at the booth");
console.log("3 ok: paging, folder and kind filters, one clip");

// 4. The library: a project's footage is its own.
r = await call("GET", "/api/assets");
assert.equal(r.data.length, 0, JSON.stringify(r.data));
r = await call("GET", `/api/assets?project=${pid}`);
assert.equal(r.data.length, 4);
console.log("4 ok: footage listed with its project only");

// 5. New files in Drive; a removed clip stays removed.
setDrive([fileEntry(fid("b3"), "B_0003.MP4")]);
r = await call("POST", `/api/projects/${pid}/footage/sync`);
assert.equal(r.data.added, 1, JSON.stringify(r.data));
const firstAsset = f.items[0].asset.id;
world.refuseMediaDeletes = 1;
r = await call("DELETE", `/api/assets/${firstAsset}`);
assert.equal(r.status, 502, "a copy the service would not delete is not reported deleted");
assert.match(r.data.detail, /could not be deleted/);
assert.ok(db.prepare("SELECT 1 FROM assets WHERE id = ?").get(firstAsset), "the asset stays, to be deleted again");
r = await call("DELETE", `/api/assets/${firstAsset}`);
assert.equal(r.status, 200);
r = await call("POST", `/api/projects/${pid}/footage/sync`);
assert.equal(r.data.added, 0, "a removed clip is not brought back");
f = await statuses();
assert.equal(f.counts.total, 4, "the removed clip is not listed");
console.log("5 ok: sync adds new files, removed clips stay out; a refused copy delete keeps the asset");

// 6. An org-wide refusal pauses imports and leaves the clip in line.
for (let i = 0; i < 8 && f.counts.logged < 4; i++) f = await statuses();
setDrive([fileEntry(fid("b3"), "B_0003.MP4"), fileEntry(fid("b5"), "B_0005.MP4")]);
r = await call("POST", `/api/projects/${pid}/footage/sync`);
assert.equal(r.data.added, 1);
world.importRefusal = { error: "storage_full", detail: "Your workspace's video storage is full" };
f = await statuses();
assert.equal(f.imports_paused, "Your workspace's video storage is full");
assert.equal(f.counts.waiting, 1, JSON.stringify(f.counts));
assert.equal(f.counts.failed, 0);
world.importRefusal = null;
for (let i = 0; i < 8 && f.counts.logged < 5; i++) f = await statuses();
assert.equal(f.counts.logged, 5, JSON.stringify(f.counts));
console.log("6 ok: storage full pauses imports, they resume after");

// 7. Logging that the plan's allowance refuses pauses, without failing clips.
setDrive([fileEntry(fid("b3"), "B_0003.MP4"), fileEntry(fid("b5"), "B_0005.MP4"), fileEntry(fid("b4"), "B_0004.MP4")]);
await call("POST", `/api/projects/${pid}/footage/sync`);
world.analyzeRefusal = { status: 403, body: { error: "quota_exceeded", detail: "monthly allowance used" } };
for (let i = 0; i < 5; i++) f = await statuses();
assert.equal(f.logging_paused, "monthly allowance used", JSON.stringify(f));
assert.equal(f.counts.log_failed, 0);
assert.equal(f.next_step_at, null, "only a limit holds the rest: no step booked");
world.analyzeRefusal = null;
for (let i = 0; i < 6 && f.counts.logged < 6; i++) f = await statuses();
assert.equal(f.counts.logged, 6, JSON.stringify(f.counts));
console.log("7 ok: allowance used pauses logging and books nothing; resumes after");

// 7b. A file over Drive's download limit waits and is tried again by itself:
// no import is attempted, no clip fails, and the next step is booked for when
// it is due, not every minute. A person can ask Drive again now; after about a
// day of refusals the clip gives up with the reason.
const importsBefore = world.calls.filter((c) => c.endsWith("/media/import")).length;
setDrive([fileEntry(fid("b3"), "B_0003.MP4"), fileEntry(fid("b5"), "B_0005.MP4"), fileEntry(fid("b4"), "B_0004.MP4"), fileEntry(fid("q1"), "B_0009.MP4")]);
await call("POST", `/api/projects/${pid}/footage/sync`);
f = await statuses();
let blocked = f.items.find((i) => i.name === "B_0009.MP4");
assert.equal(blocked.status, "waiting", JSON.stringify(blocked));
assert.match(blocked.error, /Waiting for Google Drive/);
const due = Date.parse(blocked.retry_at);
assert.ok(due > Date.now() + 25 * 60_000 && due < Date.now() + 35 * 60_000, "tried again in about half an hour");
assert.equal(f.counts.failed, 0);
assert.equal(f.counts.drive_waiting, 1);
assert.match(f.imports_paused, /limiting downloads of these files/);
assert.equal(world.calls.filter((c) => c.endsWith("/media/import")).length, importsBefore, "no import was attempted");
// The step already booked a minute out runs, finds nothing due, and books
// the next for when the clip is.
{
  const body = JSON.stringify({ project_id: pid });
  const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
  assert.equal(res.status, 200);
  const bookedFor = Date.parse(world.lastEnqueue.run_at ?? world.lastEnqueue.runAt);
  assert.ok(bookedFor >= due && bookedFor < due + 61_000, `the next step is booked for when the clip is due (${new Date(bookedFor).toISOString()} vs ${blocked.retry_at})`);
}
// Reads in the meantime don't ask Drive again.
const probes = () => world.calls.filter((c) => c.includes(fid("q1")) && c.includes("drive.usercontent")).length;
const probesBefore = probes();
await statuses();
assert.equal(probes(), probesBefore, "a read before it is due leaves Drive alone");
// "Try Google Drive again now" asks at once: the whole file, then one byte to
// see whether it would come in pieces (this file's pieces are refused too).
// It also books a step a minute out, in place of the one booked for when the
// clip was due: with a Drive connection only a delivery starts an import.
r = await call("POST", `/api/projects/${pid}/footage/retry`);
assert.equal(r.data.imports, 1);
assert.ok(Date.parse(world.lastEnqueue.run_at ?? world.lastEnqueue.runAt) < Date.now() + 3 * 60_000, "a step is booked for now, not for when the clip was due");
f = await statuses();
assert.equal(probes(), probesBefore + 2);
assert.ok(![...world.uploads.values()].some((x) => x.name === "B_0009.MP4"), "Drive refusing pieces too: no upload is opened");
// Drive lifts the limit: when it is due, it imports.
world.quotaLifted = true;
db.prepare("UPDATE project_footage SET retry_at = ? WHERE name = 'B_0009.MP4'").run(new Date(Date.now() - 1000).toISOString());
f = await statuses();
blocked = f.items.find((i) => i.name === "B_0009.MP4");
assert.equal(blocked.status, "importing", JSON.stringify(blocked));
assert.equal(world.calls.filter((c) => c.endsWith("/media/import")).length, importsBefore + 1);
// A clip refused for about a day gives up, saying why.
world.quotaLifted = false;
db.prepare("UPDATE project_footage SET status = 'waiting', drive_tries = 8, retry_at = ? WHERE name = 'B_0009.MP4'").run(new Date(Date.now() - 1000).toISOString());
f = await statuses();
blocked = f.items.find((i) => i.name === "B_0009.MP4");
assert.equal(blocked.status, "failed", JSON.stringify(blocked));
assert.match(blocked.error, /download limit for this file is used up/);
console.log("7b ok: a clip Drive refuses waits, is tried again when due (or now on request), imports once Drive lets go, gives up after a day");
db.prepare("DELETE FROM assets WHERE id = (SELECT asset_id FROM project_footage WHERE name = 'B_0009.MP4')").run();
db.prepare("DELETE FROM project_footage WHERE name = 'B_0009.MP4'").run();
world.quotaLifted = true;

// 7c. A file Drive won't hand over whole still serves pieces: it comes in a
// piece at a time, on deliveries only, into an upload on the media service,
// and carries on from where the upload stands after a piece that didn't land
// or a wait on Drive. An upload about to expire starts again on a new one; a
// file over the video host's 30 GB limit fails at once, saying so.
{
  const P = 200 * 2 ** 20;
  const A = 2 * P + 3 * 2 ** 20;
  world.big[fid("big1")] = { size: A };
  world.big[fid("big2")] = { size: 12 * 2 ** 20 };
  world.big[fid("huge")] = { size: 31 * 2 ** 30 };
  world.drive[fid("day4")] = page("Day 4", [
    fileEntry(fid("big1"), "INTERVIEW_A.MP4"),
    fileEntry(fid("big2"), "INTERVIEW_B.MP4"),
    fileEntry(fid("huge"), "STATIC.MP4"),
  ]);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day4")}` });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const p4 = r.data.id;
  const items4 = async () => Object.fromEntries((await call("GET", `/api/projects/${p4}/footage?logs=0`)).data.items.map((i) => [i.name, i]));
  const deliver4 = async () => {
    const body = JSON.stringify({ project_id: p4 });
    const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
    assert.equal(res.status, 200, await res.text());
  };
  const uploadOf = (name) => db.prepare("SELECT upload_uid FROM project_footage WHERE project_id = ? AND name = ?").get(p4, name).upload_uid;
  const pieces = () => world.calls.filter((c) => c.startsWith("PATCH https://upload.test/")).length;

  // A read opens the uploads and sends no pieces.
  let it = await items4();
  assert.equal(it["INTERVIEW_A.MP4"].status, "importing", JSON.stringify(it["INTERVIEW_A.MP4"]));
  assert.deepEqual(it["INTERVIEW_A.MP4"].received, { bytes: 0, size: A });
  assert.equal(pieces(), 0, "a read sends no pieces");
  const a1 = uploadOf("INTERVIEW_A.MP4");
  assert.deepEqual([world.uploads.get(a1).size, world.uploads.get(a1).name], [A, "INTERVIEW_A.MP4"]);
  assert.equal(it["STATIC.MP4"].status, "failed", "over 30 GB: no wait can get it in");
  assert.equal(it["STATIC.MP4"].error, "33.3 GB is over the video host's 30 GB limit");
  assert.ok(![...world.uploads.values()].some((x) => x.name === "STATIC.MP4"), "and no upload is opened for it");

  // First delivery: INTERVIEW_A's second piece doesn't land, and INTERVIEW_B's
  // upload is about to expire, so it starts again on a new one.
  world.patchFails = (id, at) => id === a1 && at === P && !world.patchFailed && (world.patchFailed = true);
  const b1 = uploadOf("INTERVIEW_B.MP4");
  db.prepare("UPDATE project_footage SET upload_expires = ? WHERE project_id = ? AND name = 'INTERVIEW_B.MP4'").run(new Date(Date.now() + 60_000).toISOString(), p4);
  await deliver4();
  assert.deepEqual(world.uploads.get(a1).patches, [0], "one piece in; the next didn't land");
  it = await items4();
  assert.deepEqual(it["INTERVIEW_A.MP4"].received, { bytes: P, size: A });
  assert.equal(world.media.get(b1).deleted, true, "the upload about to expire is deleted");
  const b2 = uploadOf("INTERVIEW_B.MP4");
  assert.ok(b2 && b2 !== b1, "and a new one opened");

  // Second delivery: A carries on from where its upload stands, until Drive
  // refuses a piece; it then waits on Drive and keeps its upload. B is all in.
  world.big[fid("big1")].refuseFrom = 2 * P;
  await deliver4();
  assert.deepEqual(world.uploads.get(a1).patches, [0, P], "carried on from where the upload stood");
  it = await items4();
  assert.equal(it["INTERVIEW_A.MP4"].status, "waiting", JSON.stringify(it["INTERVIEW_A.MP4"]));
  assert.ok(it["INTERVIEW_A.MP4"].retry_at);
  assert.equal(uploadOf("INTERVIEW_A.MP4"), a1, "its upload is kept while it waits");
  assert.equal(it["INTERVIEW_B.MP4"].asset?.media_uid, b2, "INTERVIEW_B is in, as its upload's video");

  // Asking Drive again now: it carries on without asking for the whole file again.
  world.big[fid("big1")].refuseFrom = undefined;
  const wholeAsks = () => world.wholeAsks.filter((x) => x === fid("big1")).length;
  const asked = wholeAsks();
  r = await call("POST", `/api/projects/${p4}/footage/retry`);
  assert.equal(r.data.imports, 2, "A, and the file over the limit");
  it = await items4();
  assert.equal(it["INTERVIEW_A.MP4"].status, "importing");
  assert.equal(wholeAsks(), asked, "an upload under way carries on: Drive isn't asked for the whole file");
  await deliver4();
  assert.deepEqual(world.uploads.get(a1).patches, [0, P, 2 * P], "every piece once, in order");
  it = await items4();
  assert.deepEqual(it["INTERVIEW_A.MP4"].received, { bytes: A, size: A }, "all of it in, while the video host processes it");
  assert.deepEqual([it["INTERVIEW_A.MP4"].asset?.media_uid, it["INTERVIEW_A.MP4"].asset?.size], [a1, A]);

  // From there it is imported like any other: ready, then logged.
  for (let i = 0; i < 10 && !["INTERVIEW_A.MP4", "INTERVIEW_B.MP4"].every((n) => it[n].log_status === "done"); i++) it = await items4();
  assert.equal(it["INTERVIEW_A.MP4"].status, "ready");
  assert.equal(it["INTERVIEW_A.MP4"].received, null, "a ready clip reports nothing still coming in");
  assert.equal(it["INTERVIEW_A.MP4"].log_status, "done");
  assert.equal(it["INTERVIEW_B.MP4"].log_status, "done");
  r = await call("DELETE", `/api/projects/${p4}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(world.media.get(a1).deleted && world.media.get(b2).deleted);
  console.log("7c ok: a file Drive won't hand over whole comes in by pieces on deliveries, carries on after a failed piece and a wait on Drive, restarts an expiring upload; over 30 GB fails at once, saying so");
}

// 7d. Deleting a project deletes an upload still under way; one the service
// won't delete keeps its clip for the next call.
{
  world.big[fid("big5")] = { size: 2 * 2 ** 20 };
  world.drive[fid("day5")] = page("Day 5", [fileEntry(fid("big5"), "INTERVIEW_C.MP4")]);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day5")}` });
  const p5 = r.data.id;
  await call("GET", `/api/projects/${p5}/footage?logs=0`);
  const u5 = db.prepare("SELECT upload_uid FROM project_footage WHERE project_id = ?").get(p5).upload_uid;
  assert.ok(u5, "the read opened an upload");
  world.refuseMediaDeletes = 1;
  r = await call("DELETE", `/api/projects/${p5}`);
  assert.equal(r.status, 202, JSON.stringify(r.data));
  assert.ok(!world.media.get(u5).deleted, "refused: the clip stays, with its upload");
  r = await call("DELETE", `/api/projects/${p5}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(world.media.get(u5).deleted, true);
  console.log("7d ok: deleting a project deletes an upload under way, after a refusal too");
}

// 7e. A piece the video host turns away for good fails the clip with the
// host's reason, and its upload is deleted: sending it again can't help.
{
  world.big[fid("big6")] = { size: 3 * 2 ** 20 };
  world.drive[fid("day6")] = page("Day 6", [fileEntry(fid("big6"), "INTERVIEW_D.MP4")]);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day6")}` });
  const p6 = r.data.id;
  await call("GET", `/api/projects/${p6}/footage?logs=0`);
  const u6 = db.prepare("SELECT upload_uid FROM project_footage WHERE project_id = ?").get(p6).upload_uid;
  assert.ok(u6, "the read opened an upload");
  world.refusePatches = u6;
  const body = JSON.stringify({ project_id: p6 });
  const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
  assert.equal(res.status, 200, await res.text());
  const row = db.prepare("SELECT status, error, upload_uid FROM project_footage WHERE project_id = ?").get(p6);
  assert.equal(row.status, "failed", JSON.stringify(row));
  assert.equal(row.error, "the video host refused a piece of this file (400: Decoding Error)");
  assert.equal(row.upload_uid, null);
  assert.equal(world.media.get(u6).deleted, true, "its upload is deleted");
  r = await call("DELETE", `/api/projects/${p6}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("7e ok: a piece the video host refuses for good fails the clip with its reason, and deletes the upload");
}

// 7f. A file Drive serves whole but over the video host's 30 GB limit is not
// handed over to be refused after the pull: it fails at once, saying so.
{
  world.servedSizes = { [fid("stage")]: 34_000_000_000 };
  world.drive[fid("day8")] = page("Day 8", [fileEntry(fid("stage"), "STAGE.MP4")]);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day8")}` });
  const p8 = r.data.id;
  const before = (world.importUrls ?? []).length;
  const item = (await call("GET", `/api/projects/${p8}/footage?logs=0`)).data.items[0];
  assert.equal(item.status, "failed", JSON.stringify(item));
  assert.equal(item.error, "34.0 GB is over the video host's 30 GB limit");
  assert.equal((world.importUrls ?? []).length, before, "nothing was handed to the video host");
  r = await call("DELETE", `/api/projects/${p8}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("7f ok: a file over the video host's 30 GB limit fails at once with the reason, never pulled");
}

// 7g. An Insta360 preview whose picture runs behind its sound comes in with
// its index put right: a piece at a time whatever its size, the file as it is
// in Drive up to its index, then the corrected index, without the camera's
// trailer. One in step comes in whole, as any file. One whose end Drive won't
// serve waits on Drive rather than coming in as it is.
{
  const late = cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8, footage: 3_000_000 });
  const inStep = cameraFile({ frames: 200, stampsMs: stamps(200, 0), soundS: 8 });
  const shut = cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8 });
  world.camera = {
    [fid("lrv1")]: { bytes: late.bytes },
    [fid("lrv2")]: { bytes: inStep.bytes },
    [fid("lrv3")]: { bytes: shut.bytes, refuseFrom: shut.keep },
  };
  const names = { late: "LRV_20261202_170726_01_011.lrv", inStep: "LRV_20261202_170726_01_012.lrv", shut: "LRV_20261202_170726_01_013.lrv" };
  world.drive[fid("day9")] = page("Day 9", [fileEntry(fid("lrv1"), names.late), fileEntry(fid("lrv2"), names.inStep), fileEntry(fid("lrv3"), names.shut)]);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day9")}` });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const p9 = r.data.id;
  const items9 = async () => Object.fromEntries((await call("GET", `/api/projects/${p9}/footage?logs=0`)).data.items.map((i) => [i.name, i]));
  const imported = () => (world.importUrls ?? []).length;
  const before = imported();

  let it = await items9();
  const up1 = db.prepare("SELECT upload_uid, upload_size FROM project_footage WHERE project_id = ? AND name = ?").get(p9, names.late);
  assert.equal(it[names.late].status, "importing", JSON.stringify(it[names.late]));
  assert.ok(up1.upload_uid, "the late preview comes in a piece at a time, small as it is");
  assert.ok(up1.upload_size < late.bytes.length, "its upload is the corrected file's size, without the camera's trailer");
  assert.equal(it[names.inStep].status, "importing", JSON.stringify(it[names.inStep]));
  assert.ok(world.importUrls.slice(before).includes(`https://drive.usercontent.google.com/download?id=${fid("lrv2")}&export=download&confirm=t`), "the preview in step comes in whole");
  assert.equal(imported(), before + 1, "and only it");
  assert.equal(it[names.shut].status, "waiting", JSON.stringify(it[names.shut]));
  assert.ok(it[names.shut].retry_at, "the one Drive won't read the end of waits on Drive");
  assert.ok(![...world.uploads.values()].some((x) => x.name === names.shut), "with no upload");

  const body = JSON.stringify({ project_id: p9 });
  const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
  assert.equal(res.status, 200, await res.text());
  const got = Buffer.concat(world.uploads.get(up1.upload_uid).data);
  assert.equal(got.length, up1.upload_size, "every byte of the corrected file");
  assert.ok(got.subarray(0, late.keep).equals(Buffer.from(late.bytes.subarray(0, late.keep))), "the footage as it is in Drive");
  const index = got.subarray(late.keep);
  assert.equal(index.subarray(4, 8).toString(), "moov");
  assert.equal(index.readUInt32BE(0), index.length, "then the corrected index, and nothing after it");
  assert.deepEqual(pictureRuns(index), [[4, 100], [10, 50], [186, 100]], "its frames at the times the camera took them");
  for (let i = 0; i < 10 && it[names.late].status !== "ready"; i++) it = await items9();
  assert.equal(it[names.late].status, "ready", JSON.stringify(it[names.late]));
  assert.equal(it[names.late].asset?.media_uid, up1.upload_uid, "the upload is its video");
  r = await call("DELETE", `/api/projects/${p9}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  world.camera = {};
  console.log("7g ok: an Insta360 preview whose picture runs behind its sound comes in with its index put right; one in step comes in whole; one whose end Drive won't serve waits");
}

// 8. Retry puts failures back in line.
db.prepare("UPDATE project_footage SET status = 'failed', error = 'x' WHERE project_id = ? AND name = 'B_0002.MP4'").run(pid);
r = await call("POST", `/api/projects/${pid}/footage/retry`);
assert.deepEqual(r.data, { imports: 1, logs: 0 });
console.log("8 ok: retry");

// 8b. Export: the handover runs under the request's waitUntil, so a caller
// going away mid-request cannot cut it off, and it records the render's job.
const clipAsset = f.items.find((i) => i.status === "ready").asset.id;
const doc = (els) => ({ version: 1, output: { width: 1280, height: 720, fps: 30, background: "#000000" }, main: { elements: els }, overlays: [], audio: [] });
r = await call("PUT", `/api/projects/${pid}`, { edl: doc([{ id: "a", type: "video", src: `asset:${clipAsset}`, duration: 2 }, { id: "b", type: "video", src: `asset:${clipAsset}`, trimStart: 3, duration: 2 }]) });
assert.equal(r.status, 200, JSON.stringify(r.data));
const held = [];
ctx.waitUntil = (p) => held.push(p);
r = await call("POST", `/api/projects/${pid}/export`, { quality: "draft" });
assert.equal(r.status, 201, JSON.stringify(r.data));
assert.ok(held.length >= 1, "the handover is held past the response");
assert.equal(db.prepare("SELECT service_job_id FROM export_jobs WHERE id = ?").get(r.data.id).service_job_id, "render1");
world.editRefusal = { error: "edl_invalid", detail: "bad trim", path: "/main/elements/1/trimStart" };
r = await call("POST", `/api/projects/${pid}/export`, { quality: "draft" });
assert.equal(r.data.status, "failed");
assert.deepEqual(r.data.failure, { error: "edl_invalid", detail: "bad trim", path: "/main/elements/1/trimStart" });
assert.match(db.prepare("SELECT error FROM export_jobs WHERE id = ?").get(r.data.id).error, /bad trim \(at \/main\/elements\/1\/trimStart\)/);
world.editRefusal = null;
ctx.waitUntil = () => {};
console.log("8b ok: export handover held past the response; refusals recorded with their pointer");

// 8c. One cut, two formats: the 9:16 export renders that format's framing and
// frame, the main export is untouched by it, and the render service never
// sees this app's format fields.
{
  const top = { x: 0, y: 0.1, width: 0.5, height: 0.79 };
  const bottom = { x: 0.5, y: 0.1, width: 0.5, height: 0.79 };
  const two = {
    ...doc([{ id: "a", type: "video", src: `asset:${clipAsset}`, duration: 2, fit: "cover", framing: { "9:16": { fit: "contain", split: { top, bottom } } } }]),
    formats: [{ id: "9:16", width: 720, height: 1280 }],
  };
  r = await call("PUT", `/api/projects/${pid}`, { edl: two });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call("POST", `/api/projects/${pid}/export`, { quality: "draft", format: "9:16" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.format, "9:16");
  const tall = world.lastEdit.edl;
  assert.deepEqual([tall.output.width, tall.output.height], [720, 1280]);
  assert.deepEqual(tall.main.elements[0].split, { top, bottom });
  assert.doesNotMatch(JSON.stringify(world.lastEdit), /framing|placement|formats/);
  assert.match(world.lastEdit.filename, /9x16/);
  r = await call("POST", `/api/projects/${pid}/export`, { quality: "draft" });
  assert.equal(r.data.format, null);
  const wide = world.lastEdit.edl;
  assert.deepEqual([wide.output.width, wide.output.height], [1280, 720]);
  assert.equal(wide.main.elements[0].fit, "cover");
  assert.equal(wide.main.elements[0].split, undefined);
  r = await call("POST", `/api/projects/${pid}/export`, { format: "1:1" });
  assert.equal(r.status, 422);
  assert.equal(r.data.error, "format_unknown");
  r = await call("PUT", `/api/projects/${pid}`, { edl: { ...two, formats: [] } });
  assert.equal(r.status, 422, "framing for a format the project does not have is refused");
  assert.equal(r.data.path, "/main/elements/0/framing/9:16");
  console.log("8c ok: each format exports its own frame and framing; unknown formats refused");
}

// 9. The queue's call must be signed.
r = await call("POST", "/api/footage/step", { project_id: pid });
assert.equal(r.status, 401);
console.log("9 ok: unsigned step refused");

// 11. Highlights: asked for, read on the queue's delivery (never on a read),
// reviewed, exported, found again without losing a person's calls.
const deliver = async () => {
  const body = JSON.stringify({ project_id: pid });
  const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
  const text = await res.text();
  assert.equal(res.status, 200, text);
  return JSON.parse(text);
};
const logged = db.prepare("SELECT COUNT(*) AS n FROM project_footage WHERE project_id = ? AND status = 'ready' AND log_status = 'done'").get(pid).n;
r = await call("GET", `/api/projects/${pid}/highlights`);
assert.equal(r.data.asked, false);
assert.deepEqual([r.data.search, r.data.searches], [null, []]);
const projectBrief = db.prepare("SELECT brief FROM edit_projects WHERE id = ?").get(pid).brief;
r = await call("POST", `/api/projects/${pid}/highlights`, { brief: "A 60 s sizzle of the booth" });
const sid = r.data.search.id;
assert.deepEqual([r.data.search.title, r.data.search.brief], ["A 60 s sizzle", "A 60 s sizzle of the booth"], "no key: the title is the prompt's first words");
assert.equal(r.status, 202, JSON.stringify(r.data));
assert.equal(r.data.paused, "finding highlights needs an OpenRouter key: add one in the dashboard's API Keys settings", "no key: says so");
env.OPENROUTER_API_KEY = "or_test";
r = await call("POST", `/api/projects/${pid}/highlights`, {});
assert.equal(r.data.pending, logged, JSON.stringify(r.data));
assert.equal(r.data.paused, null);
assert.equal(r.data.search.id, sid, "no prompt: the latest search");
assert.equal(db.prepare("SELECT brief FROM edit_projects WHERE id = ?").get(pid).brief, projectBrief, "the project's brief is the editor's: a search never writes it");
// Reads of one search's clips, by clip name.
const readOf = (name, search = sid) => db.prepare("SELECT sc.status, sc.error, sc.skip_reason FROM search_clips sc JOIN project_footage f ON f.id = sc.footage_id WHERE sc.search_id = ? AND f.project_id = ? AND f.name = ?").get(search, pid, name);
const setRead = (name, status) => db.prepare("UPDATE search_clips SET status = ? WHERE search_id = ? AND footage_id = (SELECT id FROM project_footage WHERE project_id = ? AND name = ?)").run(status, sid, pid, name);
r = await call("GET", `/api/projects/${pid}/highlights`);
assert.equal(world.prompts.length, 0, "a read never calls the model");
assert.equal(r.data.clips.pending, logged);
let d = await deliver();
assert.ok(world.prompts.length >= 1, "the delivery read the clips");
assert.match(world.prompts[0], /A 60 s sizzle of the booth/);
r = await call("GET", `/api/projects/${pid}/highlights?skipped=1`);
assert.equal(r.data.clips.pending, 0, JSON.stringify(r.data.clips));
assert.equal(r.data.clips.done, logged);
assert.equal(r.data.clips.skipped, 1);
assert.deepEqual(r.data.skipped.map((s) => [s.name, s.reason]), [["B_0003.MP4", "camera pointed at the floor"]]);
const soundbites = r.data.highlights.filter((h) => h.kind === "soundbite");
assert.ok(soundbites.length >= 1, JSON.stringify(r.data.highlights));
assert.equal(r.data.highlights[0].score, 5, "best first");
assert.deepEqual([soundbites[0].start, soundbites[0].end], [4.6, 9.9], "the soundbite is snapped to its transcript line, with a breath");
assert.equal(r.data.counts.total, r.data.highlights.length);
assert.equal(r.data.highlights[0].clip.asset_id !== null, true);
console.log(`11 ok: ${logged} clips read in one delivery (${world.prompts.length} model calls), ${r.data.counts.total} picks, 1 set aside`);

// Review: keep, drop, bad calls refused; a person's own pick.
const [first, second] = r.data.highlights;
r = await call("PATCH", `/api/projects/${pid}/highlights/${first.id}`, { pick: "keep" });
assert.equal(r.data.pick, "keep");
r = await call("PATCH", `/api/projects/${pid}/highlights/${second.id}`, { pick: "drop" });
assert.equal(r.data.pick, "drop");
r = await call("PATCH", `/api/projects/${pid}/highlights/${second.id}`, { pick: "maybe" });
assert.equal(r.status, 400);
r = await call("PATCH", `/api/projects/${pid}/highlights/${second.id}`, { start: 10, end: 500 });
assert.equal(r.status, 400, "an out past the clip's end is refused");
const skippedClip = db.prepare("SELECT id FROM project_footage WHERE project_id = ? AND name = 'B_0003.MP4'").get(pid).id;
r = await call("POST", `/api/projects/${pid}/highlights/items`, { clip: skippedClip, kind: "broll", text: "Used anyway" });
assert.equal(r.status, 201, JSON.stringify(r.data));
assert.deepEqual([r.data.start, r.data.end, r.data.pick, r.data.origin], [0, 60, "keep", "person"]);
r = await call("GET", `/api/projects/${pid}/highlights?pick=keep`);
assert.equal(r.data.highlights.length, 2);
r = await call("GET", `/api/projects/${pid}/highlights?kind=soundbite&min_score=5`);
assert.ok(r.data.highlights.every((h) => h.kind === "soundbite" && h.score === 5));
console.log("11b ok: keep, drop, refusals, a person's own pick, filters");

// Export: a sheet of everything not dropped by default, or only the kept.
let res = await app.request(`https://open-video.apps.clawnify.com/api/projects/${pid}/highlights/export?format=csv`, {}, env, ctx);
assert.equal(res.status, 200);
assert.match(res.headers.get("content-type"), /text\/csv/);
assert.match(res.headers.get("content-disposition"), /attachment; filename="Day 1 - A 60 s sizzle.csv"/, "a file per search, named by its title");
let csv = (await res.text()).replace(/^\uFEFF/, "").trim().split("\r\n");
const total = db.prepare("SELECT COUNT(*) AS n FROM footage_highlights WHERE project_id = ? AND (pick IS NULL OR pick = 'keep')").get(pid).n;
assert.equal(csv.length, total + 1, "a header and every pick not dropped");
res = await app.request(`https://open-video.apps.clawnify.com/api/projects/${pid}/highlights/export?format=csv&pick=keep`, {}, env, ctx);
csv = (await res.text()).trim().split("\r\n");
assert.equal(csv.length, 3);
assert.ok(csv.slice(1).every((l) => l.includes(",Kept,")));
console.log("11c ok: sheet export,", total, "rows by default, 2 kept");

// Find again: unreviewed picks are replaced, a person's calls stay, and the
// model is told what was already reviewed. A b-roll shot is dropped too, so
// the taste holds a dropped pick whose words no kept pick has.
const droppedShot = (await call("GET", `/api/projects/${pid}/highlights?kind=broll&pick=open`)).data.highlights[0];
r = await call("PATCH", `/api/projects/${pid}/highlights/${droppedShot.id}`, { pick: "drop" });
assert.equal(r.status, 200, JSON.stringify(r.data));
const promptsBefore = world.prompts.length;
r = await call("POST", `/api/projects/${pid}/highlights`, { again: true });
assert.equal(r.data.pending, logged);
d = await deliver();
assert.ok(world.prompts.length > promptsBefore);
assert.ok(world.prompts.slice(promptsBefore).some((p) => p.includes("Already reviewed by a person")), "reviewed stretches are passed as taken");
const again = world.prompts.slice(promptsBefore).join("\n");
assert.match(again, /\] kept: /, "each reviewed stretch says whether it was kept");
assert.match(again, /\] dropped: /, "or dropped");
assert.match(again, /Learn their taste from it/, "the reading learns from the calls");
assert.ok(again.includes(`"${first.text.slice(0, 160)}" (scored ${first.score} when proposed)`), "a kept pick is shown as kept, with the score it had");
assert.ok(again.includes('"Used anyway" (added by them)'), "and a person's own pick as theirs");
assert.ok(again.indexOf("Dropped:") > again.indexOf("Kept:"), "dropped picks follow kept ones");
const droppedList = again.slice(again.indexOf("Dropped:")).split("\n\n")[0];
assert.ok(droppedList.includes(`"${droppedShot.text}" (scored`), "a dropped pick is shown as dropped");
// The two best picks are two takes of one line (the stub says the same words
// on every clip with speech): one kept, one dropped. The dropped take is not
// taught as a line the person didn't want.
assert.equal(second.text, first.text);
assert.ok(!droppedList.includes(`"${second.text}"`), "a dropped take of a kept line is left out of the taste");
assert.equal(db.prepare("SELECT pick FROM footage_highlights WHERE id = ?").get(first.id).pick, "keep", "a kept pick survives finding again");
assert.equal(db.prepare("SELECT pick FROM footage_highlights WHERE id = ?").get(second.id).pick, "drop", "so does a dropped one");
console.log("11d ok: finding again keeps a person's calls, tells the model about them, and passes kept and dropped as the taste to learn, without another take of a kept line");

// Stop: a find-again in line is stopped before any delivery reads it. Clips
// read before keep their picks and count as read; a clip never read goes back
// to not asked and doesn't rejoin on a delivery; asking again resumes.
{
  const picksBefore = db.prepare("SELECT COUNT(*) AS n FROM footage_highlights WHERE project_id = ?").get(pid).n;
  r = await call("POST", `/api/projects/${pid}/highlights`, { again: true });
  assert.ok(r.data.pending > 0);
  // A clip to make "never read": none of its picks reviewed, so no call is lost.
  const fresh = db.prepare(`SELECT sc.footage_id AS id FROM search_clips sc WHERE sc.search_id = ? AND sc.status = 'waiting'
    AND NOT EXISTS (SELECT 1 FROM footage_highlights h WHERE h.footage_id = sc.footage_id AND h.pick IS NOT NULL) LIMIT 1`).get(sid).id;
  db.prepare("DELETE FROM footage_highlights WHERE footage_id = ?").run(fresh);
  db.prepare("UPDATE search_clips SET skip_reason = NULL WHERE footage_id = ?").run(fresh);
  const prompts = world.prompts.length;
  r = await call("POST", `/api/projects/${pid}/highlights/stop`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.pending, 0);
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.equal(r.data.stopped, true);
  assert.equal(r.data.clips.pending, 0);
  assert.equal(r.data.clips.not_asked, 1, JSON.stringify(r.data.clips));
  assert.equal(r.data.clips.done, logged - 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM footage_highlights WHERE project_id = ?").get(pid).n <= picksBefore, true, "nothing new was found");
  await deliver();
  assert.equal(world.prompts.length, prompts, "stopped: a delivery reads nothing");
  assert.equal(db.prepare("SELECT status FROM search_clips WHERE search_id = ? AND footage_id = ?").get(sid, fresh), undefined, "stopped: the clip doesn't rejoin");
  r = await call("GET", `/api/projects/${pid}/highlights`);
  const waitingNow = r.data.clips.not_asked;
  assert.ok(waitingNow >= 1, "the stopped clip, and any logged since, wait");
  r = await call("POST", `/api/projects/${pid}/highlights`, {});
  assert.equal(r.data.pending, waitingNow, JSON.stringify(r.data));
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.equal(r.data.stopped, false);
  const loggedNow = r.data.clips.logged;
  await deliver();
  assert.ok(world.prompts.length > prompts, "asking again resumes");
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.equal(r.data.clips.done + r.data.clips.pending, loggedNow, JSON.stringify(r.data.clips));
  assert.equal(r.data.clips.not_asked, 0);
  console.log("11d2 ok: stopping keeps what was found, and later clips wait until asked again");
}

// A busy model puts clips back in line; a refusal fails them with the reason;
// retry puts the failed back in line.
// (B_0001 was deleted from the project in 5: a ready clip is the one to use.)
const target = db.prepare("SELECT f.name FROM project_footage f JOIN search_clips sc ON sc.footage_id = f.id WHERE sc.search_id = ? AND f.status = 'ready' AND sc.status = 'done' ORDER BY f.name LIMIT 1").get(sid).name;
setRead(target, "waiting");
world.modelRefusal = { status: 429, body: "rate limited" };
d = await deliver();
assert.equal(readOf(target).status, "waiting");
assert.ok(d.next_step_at, "another step is booked");
world.modelRefusal = { status: 400, body: "context too long" };
d = await deliver();
const failed = readOf(target);
assert.equal(failed.status, "failed");
assert.match(failed.error, /context too long/);
world.modelRefusal = null;
r = await call("POST", `/api/projects/${pid}/highlights`, {});
const wasFailed = db.prepare("SELECT COUNT(*) AS n FROM search_clips WHERE search_id = ? AND status = 'waiting'").get(sid).n;
assert.ok(r.data.pending >= 1 && r.data.pending === wasFailed, "retry puts every failed clip of the batch back in line");
d = await deliver();
assert.equal(readOf(target).status, "done");
console.log("11e ok: busy model waits, a refusal fails with its reason, retry");

// A clip logged after highlights were asked for joins in by itself.
setDrive([fileEntry(fid("b3"), "B_0003.MP4"), fileEntry(fid("b5"), "B_0005.MP4"), fileEntry(fid("b4"), "B_0004.MP4"), fileEntry(fid("b6"), "B_0006.MP4")]);
await call("POST", `/api/projects/${pid}/footage/sync`);
const b6 = () => ({ ...db.prepare("SELECT log_status FROM project_footage WHERE project_id = ? AND name = 'B_0006.MP4'").get(pid), highlights_status: readOf("B_0006.MP4")?.status ?? null });
for (let i = 0; i < 10 && b6().log_status !== "done"; i++) f = await statuses();
assert.equal(b6().log_status, "done");
assert.equal(b6().highlights_status, null, "not read until a delivery");
d = await deliver();
assert.equal(readOf("B_0006.MP4").status, "done");
console.log("11f ok: a clip logged later is read by itself");

// A clip a fraction of a second long is logged as too short, without an
// analysis: there is nothing in it to read, and the analysis fails on it.
setDrive([fileEntry(fid("b3"), "B_0003.MP4"), fileEntry(fid("b5"), "B_0005.MP4"), fileEntry(fid("b4"), "B_0004.MP4"), fileEntry(fid("b6"), "B_0006.MP4"), fileEntry(fid("s1"), "SHORT.MP4")]);
await call("POST", `/api/projects/${pid}/footage/sync`);
const jobsBeforeShort = world.jobs.size;
const short = () => db.prepare("SELECT status, log_status, log FROM project_footage WHERE project_id = ? AND name = 'SHORT.MP4'").get(pid);
for (let i = 0; i < 10 && short().log_status !== "done"; i++) f = await statuses();
assert.equal(short().status, "ready");
assert.equal(short().log_status, "done", JSON.stringify(short()));
assert.deepEqual(JSON.parse(short().log), { summary: "A 0.3 s clip, too short to use.", kind: "other", quality: "unusable", issues: "too short to use", quotes: [], moments: [], visible_text: [] });
assert.equal(world.jobs.size, jobsBeforeShort, "no analysis was asked for");
console.log("11g ok: a clip under a second is logged as too short, without an analysis");

// How many: a number of highlights is chosen from all the picks in one more
// model call, on a delivery once nothing is left to read. Dropping one of the
// best brings in the next without the model; a new number orders them again.
{
  const isRanking = (p) => /^PICK 1: /m.test(p);
  const rankings = () => world.prompts.filter(isRanking).length;
  // At least one kept pick, so the best has to count it in.
  if (!db.prepare("SELECT 1 FROM footage_highlights WHERE project_id = ? AND pick = 'keep'").get(pid)) {
    const open = db.prepare("SELECT id FROM footage_highlights WHERE project_id = ? AND pick IS NULL AND kind = 'soundbite' LIMIT 1").get(pid);
    assert.equal((await call("PATCH", `/api/projects/${pid}/highlights/${open.id}`, { pick: "keep" })).status, 200);
  }
  const kept = db.prepare("SELECT id FROM footage_highlights WHERE project_id = ? AND pick = 'keep'").all(pid).map((x) => x.id);
  for (const bad of [0, MAX_WANTED_PLUS_ONE(), 2.5, "7"]) {
    r = await call("PUT", `/api/projects/${pid}/highlights/wanted`, { wanted: bad });
    assert.equal(r.status, 400, `refused: ${bad}`);
  }
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.deepEqual([r.data.wanted, r.data.ranking, r.data.counts.best], [null, null, 0], "no number: no best");
  const wanted = kept.length + 2;
  const before = world.prompts.length;
  r = await call("PUT", `/api/projects/${pid}/highlights/wanted`, { wanted });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.next_step_at, "a step is booked to choose them");
  r = await call("GET", `/api/projects/${pid}/highlights?pick=best`);
  assert.equal(world.prompts.length, before, "a read never calls the model");
  assert.deepEqual([r.data.wanted, r.data.ranking.status, r.data.ranking.due], [wanted, "waiting", true]);
  d = await deliver();
  assert.equal(rankings(), 1, "one call chose them");
  const prompt = world.prompts.at(-1);
  assert.match(prompt, new RegExp(`Choose the ${wanted} that make the best set`));
  assert.match(prompt, /picks marked KEPT were kept by the person reviewing: they are in `best`. Choose the other 2 to go with them/);
  assert.match(prompt, /A 60 s sizzle of the booth/, "for the brief");
  const pickLines = prompt.split("\n").filter((l) => l.startsWith("PICK "));
  assert.ok(!pickLines.some((l) => l.includes(droppedShot.text)), "a dropped pick is not a candidate");
  assert.ok(prompt.slice(prompt.indexOf("Dropped:")).includes(droppedShot.text), "only taste to learn from");
  r = await call("GET", `/api/projects/${pid}/highlights?pick=best`);
  assert.equal(r.data.ranking.status, "done");
  assert.equal(r.data.counts.best, wanted);
  let best = r.data.highlights;
  assert.equal(best.length, wanted, JSON.stringify(best.map((h) => [h.kind, h.pick, h.score])));
  assert.ok(kept.every((k) => best.some((h) => h.id === k)), "every kept pick is in");
  const chosen = best.filter((h) => h.pick !== "keep");
  assert.ok(chosen.every((h) => h.kind === "broll"), "the model's choice, not the score's");
  assert.ok(best.every((h, i) => i === 0 || best[i - 1].score >= h.score), "listed best scored first");
  const ranks = db.prepare("SELECT rank FROM footage_highlights WHERE project_id = ? AND pick IS NOT 'drop' ORDER BY rank").all(pid).map((x) => x.rank);
  assert.ok(ranks.every((x, i) => x === i + 1), `every pick not dropped has a place: ${ranks}`);
  console.log(`11h ok: best ${wanted} chosen in one call, kept picks in, the model's order over the score`);

  // Dropping one of the best brings in the next, with no call; so does the export.
  const out = chosen[0];
  r = await call("PATCH", `/api/projects/${pid}/highlights/${out.id}`, { pick: "drop" });
  assert.equal(r.status, 200);
  r = await call("GET", `/api/projects/${pid}/highlights?pick=best`);
  assert.equal(r.data.highlights.length, wanted);
  assert.ok(!r.data.highlights.some((h) => h.id === out.id), "the dropped one left");
  assert.ok(r.data.highlights.some((h) => !best.some((b) => b.id === h.id)), "the next came in");
  assert.equal(rankings(), 1, "without a call");
  best = r.data.highlights;
  res = await app.request(`https://open-video.apps.clawnify.com/api/projects/${pid}/highlights/export?format=csv&pick=best`, {}, env, ctx);
  csv = (await res.text()).replace(/^\uFEFF/, "").trim().split("\r\n");
  assert.equal(csv.length, wanted + 1, "the export takes the best");
  r = await call("GET", `/api/projects/${pid}/highlights?pick=best&kind=broll`);
  assert.ok(r.data.highlights.every((h) => h.kind === "broll" && best.some((b) => b.id === h.id)), "filters narrow the best");
  console.log("11h2 ok: a drop brings in the next without the model; the export and filters take the best");

  // A new number orders them again; a busy model waits; a refusal says why
  // and waits for a person; no number, no best.
  r = await call("PUT", `/api/projects/${pid}/highlights/wanted`, { wanted: wanted + 1 });
  d = await deliver();
  assert.equal(rankings(), 2);
  assert.match(world.prompts.at(-1), new RegExp(`Choose the ${wanted + 1} that make`));
  world.modelRefusal = { status: 429, body: "rate limited" };
  r = await call("PUT", `/api/projects/${pid}/highlights/wanted`, { wanted });
  d = await deliver();
  assert.ok(d.next_step_at, "busy: another step is booked");
  assert.equal(db.prepare("SELECT rank_status FROM highlight_searches WHERE id = ?").get(sid).rank_status, "waiting");
  world.modelRefusal = { status: 400, body: "context too long" };
  d = await deliver();
  r = await call("GET", `/api/projects/${pid}/highlights?pick=best`);
  assert.equal(r.data.ranking.status, "failed");
  assert.match(r.data.ranking.error, /context too long/);
  assert.equal(r.data.ranking.due, false);
  assert.equal(r.data.highlights.length, wanted, "the last order still stands");
  world.modelRefusal = null;
  r = await call("PUT", `/api/projects/${pid}/highlights/wanted`, { wanted });
  d = await deliver();
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.equal(r.data.ranking.status, "done", "trying again chose them");
  console.log("11h3 ok: a new number orders again; busy waits, a refusal says why, trying again works");

  // Footage still coming in: new picks wait to be ordered again for a while,
  // and a number a person sets never waits.
  db.prepare("INSERT INTO project_footage (project_id, drive_file_id, name, folder, status, retry_at) VALUES (?, 'coming_file_000000000000000', 'LATE.MP4', 'Day 1/Cam B', 'waiting', '2099-01-01T00:00:00Z')").run(pid);
  const reread = db.prepare("SELECT f.name FROM project_footage f JOIN search_clips sc ON sc.footage_id = f.id WHERE sc.search_id = ? AND f.status = 'ready' AND sc.status = 'done' AND sc.skip_reason IS NULL ORDER BY f.name LIMIT 1").get(sid).name;
  setRead(reread, "waiting");
  const n = rankings();
  d = await deliver();
  assert.equal(rankings(), n, "new picks while footage is coming: not ordered again at once");
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.deepEqual([r.data.ranking.status, r.data.ranking.due], ["waiting", false]);
  db.prepare("UPDATE highlight_searches SET rank_at = datetime('now', '-16 minutes') WHERE id = ?").run(sid);
  d = await deliver();
  assert.equal(rankings(), n + 1, "but again after a while");
  r = await call("PUT", `/api/projects/${pid}/highlights/wanted`, { wanted: wanted + 2 });
  d = await deliver();
  assert.equal(rankings(), n + 2, "a new number never waits");
  db.prepare("DELETE FROM project_footage WHERE project_id = ? AND name = 'LATE.MP4'").run(pid);
  r = await call("PUT", `/api/projects/${pid}/highlights/wanted`, { wanted: null });
  assert.equal(r.status, 200);
  r = await call("GET", `/api/projects/${pid}/highlights?pick=best`);
  assert.deepEqual([r.data.wanted, r.data.ranking], [null, null]);
  assert.equal(r.data.highlights.length, r.data.counts.total - r.data.counts.dropped, "no number: best is everything not dropped");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM footage_highlights WHERE project_id = ? AND rank IS NOT NULL").get(pid).n, 0);
  console.log("11h4 ok: while footage comes in the order waits a while, a person's number never; no number, no best");
}

// Searches: Find more starts a second search with its own title, picks,
// number and reading, and the first stays as it was; the same prompt again is
// the same search; a new prompt rewrites one search; deleting one leaves the
// other. No search ever writes the project's brief.
{
  const firstPicks = db.prepare("SELECT id, pick FROM footage_highlights WHERE search_id = ? ORDER BY id").all(sid);
  const before = world.prompts.length;
  r = await call("POST", `/api/projects/${pid}/highlights`, { brief: "Wipeouts and crashes", wanted: 2 });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  const sid2 = r.data.search.id;
  assert.notEqual(sid2, sid, "a new prompt is a new search");
  assert.equal(r.data.search.title, "Wipeouts");
  assert.match(world.titlePrompts.at(-1), /other searches are titled: "A 60 s sizzle"/, "the title is written knowing the others");
  r = await call("POST", `/api/projects/${pid}/highlights`, { brief: "Wipeouts and crashes" });
  assert.equal(r.data.search.id, sid2, "the same prompt again is the same search");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM highlight_searches WHERE project_id = ?").get(pid).n, 2);
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.equal(r.data.search.id, sid2, "no search named: the latest");
  assert.deepEqual(r.data.searches.map((s) => s.title), ["A 60 s sizzle", "Wipeouts"], "oldest first");
  assert.ok(r.data.searches[1].reading && !r.data.searches[0].reading);
  assert.equal(r.data.highlights.length, 0, "its picks only, and it has none yet");
  assert.equal(r.data.wanted, 2);
  await deliver();
  assert.ok(world.prompts.slice(before).some((p) => p.includes("Wipeouts and crashes")), "the clips are read for the new prompt");
  r = await call("GET", `/api/projects/${pid}/highlights?pick=all`);
  assert.ok(r.data.highlights.length > 0 && r.data.highlights.every((h) => h.pick === null), "its own picks, none reviewed");
  assert.equal(r.data.searches[1].reading, false);
  assert.deepEqual(db.prepare("SELECT id, pick FROM footage_highlights WHERE search_id = ? ORDER BY id").all(sid), firstPicks, "the first search's picks and calls are untouched");
  r = await call("GET", `/api/projects/${pid}/highlights?search=${sid}`);
  assert.deepEqual([r.data.search.id, r.data.wanted], [sid, null], "each search keeps its own number");
  assert.equal(r.data.highlights.length, firstPicks.length);
  assert.equal((await call("GET", `/api/projects/${pid}/highlights?search=nope`)).status, 404);
  // A moment only this search has (one both found is one shared entry, named
  // by the search that found it first).
  const wipeClip = db.prepare("SELECT footage_id FROM search_clips WHERE search_id = ? AND status = 'done' AND skip_reason IS NULL LIMIT 1").get(sid2).footage_id;
  r = await call("POST", `/api/projects/${pid}/highlights/items`, { search: sid2, clip: wipeClip, start: 41, end: 44, text: "Board lands upside down" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(db.prepare("SELECT search_id FROM footage_highlights WHERE id = ?").get(r.data.id).search_id, sid2, "a person's pick goes in the search it was added to");
  // All: every search's picks together, each naming its search.
  r = await call("GET", `/api/projects/${pid}/highlights?search=all&pick=all&limit=1000`);
  assert.deepEqual([r.data.all, r.data.search, r.data.wanted, r.data.ranking], [true, null, null, null]);
  const everyPick = db.prepare("SELECT COUNT(*) AS n FROM footage_highlights h JOIN project_footage f ON f.id = h.footage_id WHERE h.project_id = ? AND f.status != 'removed'").get(pid).n;
  assert.equal(r.data.highlights.length, everyPick, "every search's picks");
  assert.equal(r.data.counts.total, r.data.searches.reduce((n, s) => n + s.picks, 0), "All counts what the chips add up to");
  assert.deepEqual(new Set(r.data.highlights.map((h) => h.search)), new Set([sid, sid2]), "each pick names its search");
  r = await call("GET", `/api/projects/${pid}/highlights?search=all&pick=best`);
  assert.ok(r.data.highlights.every((h) => h.pick !== "drop"), "no best across searches: everything not dropped");
  res = await app.request(`https://open-video.apps.clawnify.com/api/projects/${pid}/highlights/export?format=csv&search=all`, {}, env, ctx);
  assert.match(res.headers.get("content-disposition"), /filename="Day 1 - All highlights.csv"/);
  const notDropped = db.prepare("SELECT COUNT(*) AS n FROM footage_highlights h JOIN project_footage f ON f.id = h.footage_id WHERE h.project_id = ? AND f.status != 'removed' AND (h.pick IS NULL OR h.pick = 'keep')").get(pid).n;
  assert.equal((await res.text()).replace(/^\uFEFF/, "").trim().split("\r\n").length, notDropped + 1, "the export of All takes every search's picks");
  const shared = (await call("GET", "/api/highlights?search=upside down")).data.items;
  assert.deepEqual(shared.map((h) => h.search_title), ["Wipeouts"], "the shared page names the search that found it");
  assert.ok((await call("GET", "/api/highlights?search=wipeouts")).data.items.length >= 1, "and finds it by that name");

  // Find again with the prompt unchanged (what the pen's button sends): the
  // same search, title and prompt, with every clip read once more.
  const titleCalls = world.titlePrompts.length;
  const readsBefore = world.prompts.length;
  r = await call("POST", `/api/projects/${pid}/highlights`, { search: sid2, brief: "Wipeouts and crashes", again: true });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  assert.deepEqual([r.data.search.id, r.data.search.title, r.data.search.brief], [sid2, "Wipeouts", "Wipeouts and crashes"]);
  assert.equal(world.titlePrompts.length, titleCalls, "an unchanged prompt keeps its title");
  assert.equal(r.data.pending, (await call("GET", `/api/projects/${pid}/highlights?search=${sid2}`)).data.clips.logged, "every clip waits again");
  await deliver();
  assert.ok(world.prompts.slice(readsBefore).some((p) => p.includes("Wipeouts and crashes")), "read again against the same prompt");
  assert.equal((await call("GET", `/api/projects/${pid}/highlights?search=${sid2}`)).data.searches[1].reading, false);

  // A new prompt for one search: a new title, every clip read again for it.
  r = await call("POST", `/api/projects/${pid}/highlights`, { search: sid2, brief: "Falls into the water" });
  assert.equal(r.data.search.id, sid2);
  assert.equal(r.data.search.title, "Wipeouts", "rewritten (the stub answers the same title)");
  assert.equal(r.data.pending, (await call("GET", `/api/projects/${pid}/highlights?search=${sid2}`)).data.clips.logged, "every clip waits again");
  assert.equal((await call("POST", `/api/projects/${pid}/highlights/stop`, { search: sid2 })).status, 200);
  assert.equal(db.prepare("SELECT stopped_at IS NULL AS on_ FROM highlight_searches WHERE id = ?").get(sid).on_, 1, "stopping one leaves the other");
  res = await app.request(`https://open-video.apps.clawnify.com/api/projects/${pid}/highlights/export?format=csv&search=${sid2}`, {}, env, ctx);
  assert.match(res.headers.get("content-disposition"), /filename="Day 1 - Wipeouts.csv"/);

  // Deleting a search: its picks and reading go, the other stays.
  r = await call("DELETE", `/api/projects/${pid}/highlights/searches/${sid2}`);
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM footage_highlights WHERE search_id = ?").get(sid2).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM search_clips WHERE search_id = ?").get(sid2).n, 0);
  r = await call("GET", `/api/projects/${pid}/highlights`);
  assert.deepEqual([r.data.search.id, r.data.searches.length], [sid, 1], "the latest is the first again");
  assert.equal((await call("DELETE", `/api/projects/${pid}/highlights/searches/${sid2}`)).status, 404);
  assert.equal(db.prepare("SELECT brief FROM edit_projects WHERE id = ?").get(pid).brief, projectBrief, "no search wrote the project's brief");
  console.log("11i ok: Find more is a second search beside the first, titled knowing it; All lists and exports both; same prompt, same search; Find again rereads it as it is; a new prompt rereads one search; delete leaves the other");
}

// 10. Project deletion preserves shared Highlights; unshared media still
// cleans up in batches and retains failed deletions for retry.
const sharedAssetIds = db.prepare("SELECT DISTINCT asset_id FROM library_highlights WHERE deleted_at IS NULL").all().map(r => r.asset_id);
assert.ok(sharedAssetIds.length);
const cleanupUid = 'c'.repeat(32);
world.media.set(cleanupUid, { name: 'unshared.mp4', polls: 2, deleted: false });
db.prepare("INSERT INTO assets(id,key,name,content_type,size,duration,media_uid) VALUES ('unshared-delete','unshared-delete','unshared.mp4','video/mp4',100,60,?)").run(cleanupUid);
db.prepare("INSERT INTO project_footage(project_id,drive_file_id,name,status,asset_id) VALUES (?, '000-unshared-delete','unshared.mp4','ready','unshared-delete')").run(pid);
const stmt = db.prepare("INSERT INTO project_footage (project_id, drive_file_id, name, folder) VALUES (?, ?, ?, 'Bulk')");
for (let i = 0; i < 150; i++) stmt.run(pid, `bulk${i}`, `bulk${i}.mp4`);
world.refuseMediaDeletes = 1;
r = await call("DELETE", `/api/projects/${pid}`);
assert.equal(r.status, 202, JSON.stringify(r.data));
assert.ok(r.data.remaining > 0);
const refusedUid = world.refusedDeletes.at(-1);
const kept = db.prepare("SELECT f.id FROM project_footage f JOIN assets a ON a.id = f.asset_id WHERE a.media_uid = ?").get(refusedUid);
assert.ok(kept, "the clip whose copy the service would not delete is kept for the next call");
r = await call("DELETE", `/api/projects/${pid}`);
assert.equal(r.status, 200, JSON.stringify(r.data));
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM project_footage").get().n, 0);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM assets").get().n, sharedAssetIds.length);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM edit_projects").get().n, 0);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM footage_highlights").get().n, 0, "its highlights went with it");
assert.equal(world.media.get(refusedUid).deleted, true, "the refused copy was deleted on the next call");
const deleted = [...world.media.values()].filter((v) => v.deleted).length;
console.log(`10 ok: project deleted in two calls, ${deleted} media copies deleted, a refused one on the second`);

// 12. With the org's Google Drive connection, clips come in through it, not
// the shared link: on deliveries only (a download through it is slow). The
// calls are Google's own Drive API through the broker (`proxyRequest`); no
// Composio action is run. A file over what one answer through it carries
// (250 MB) comes by the original's shared link from then on, never by a copy
// in the connected account.
const CONN_SIZES = { conn_small_________________: 1000, conn_big___________________: 9_000_000_000, conn_high__________________: 2000 };
env.CREDENTIALS = {
  async listConnected() {
    return ["googledrive"];
  },
  async executeTool(service, action) {
    (world.connActions ??= []).push(action);
    return { data: null, error: "footage runs no action", successful: false };
  },
  // The broker as it answers since the proxy passes the provider's status and
  // a file's link through: Google Drive's base already ends in /drive/v3.
  async proxyRequest(service, orgId, req) {
    (world.proxied ??= []).push(`${req.method} ${req.endpoint}`);
    const q = Object.fromEntries((req.parameters ?? []).map((p) => [p.name, p.value]));
    // The connected Drive's own folders (`world.connTree`): one folder's
    // children, and a folder's name, type and parent.
    if (req.endpoint === "/files" && world.connTree) {
      const parent = /'([^']+)' in parents/.exec(q.q ?? "")?.[1];
      return { data: { files: world.connTree[parent]?.children ?? [] }, error: null, successful: true, status: 200 };
    }
    const node = world.connTree?.[decodeURIComponent(req.endpoint.split("/").pop())];
    if (node && q.fields?.includes("parents")) {
      return { data: { name: node.name, mimeType: "application/vnd.google-apps.folder", parents: [node.parent] }, error: null, successful: true, status: 200 };
    }
    const m = /^\/files\/([^/?]+)$/.exec(req.endpoint);
    if (service !== "googledrive" || !m) return { data: null, error: `googledrive 404: no ${req.endpoint}`, successful: false, status: 404 };
    const id = decodeURIComponent(m[1]);
    if (req.method === "DELETE") {
      world.removeTries = (world.removeTries ?? 0) + 1;
      if (world.refuseRemoves > 0) {
        world.refuseRemoves--;
        return { data: { error: { code: 403 } }, error: "googledrive 403: User rate limit exceeded", successful: false, status: 403 };
      }
      (world.removed ??= []).push(id);
      return { data: null, error: null, successful: true, status: 204 };
    }
    if (q.alt === "media" && q.Range) {
      // One piece, as the broker answers a ranged read: a link to its bytes,
      // with Drive's own status and range.
      const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(q.Range);
      (world.proxiedRanges ??= []).push(Number(a));
      return {
        data: null,
        error: null,
        successful: true,
        status: 206,
        headers: { "content-range": `bytes ${a}-${b}/${CONN_SIZES[id]}` },
        file: { url: `https://temp.r2.test/piece/${id}/${a}-${b}`, contentType: "video/mp4", size: Number(b) - Number(a) + 1, expiresAt: null },
      };
    }
    if (q.alt === "media") {
      world.connCalls = (world.connCalls ?? 0) + 1;
      const size = CONN_SIZES[id] ?? 1000;
      return { data: null, error: null, successful: true, status: 200, file: { url: `https://temp.r2.test/${id}`, contentType: "video/mp4", size, expiresAt: null } };
    }
    return { data: { name: "x.MP4", mimeType: "video/mp4", size: String(CONN_SIZES[id] ?? 1000) }, error: null, successful: true, status: 200 };
  },
};
env.CLAWNIFY_ORG_ID = "org1";
world.drive[fid("day2")] = page("Day 2", [fileEntry("conn_small_________________", "A_0001.MP4"), fileEntry("conn_big___________________", "Interview.MP4")]);
r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day2")}` });
assert.equal(r.status, 201, JSON.stringify(r.data));
const p2 = r.data.id;
const reads = async () => (await call("GET", `/api/projects/${p2}/footage?logs=0`)).data;
let f2 = await reads();
assert.equal(f2.counts.importing, 0, "a read starts no download through the connection");
assert.equal(world.connCalls ?? 0, 0);
const deliver2 = async () => {
  const body = JSON.stringify({ project_id: p2 });
  const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
  assert.equal(res.status, 200);
};
await deliver2();
f2 = await reads();
const small = f2.items.find((i) => i.name === "A_0001.MP4");
const big = f2.items.find((i) => i.name === "Interview.MP4");
assert.equal(small.status, "importing", JSON.stringify(small));
assert.ok(world.importUrls.includes("https://temp.r2.test/conn_small_________________"), "imported from the connection's link");
// Over what one answer through the connection carries: the original's shared
// link, the same delivery. It was never asked for whole through the broker
// (only its size), and no copy, permission or folder was made anywhere.
assert.equal(big.status, "importing", JSON.stringify(big));
assert.ok(world.importUrls.includes("https://drive.usercontent.google.com/download?id=conn_big___________________&export=download&confirm=t"), "imported from the original's shared link");
assert.equal(db.prepare("SELECT link_only, copy_id FROM project_footage WHERE drive_file_id = 'conn_big___________________'").get().link_only, 2);
const bigCalls = () => world.proxied.filter((c) => c.includes("conn_big"));
assert.deepEqual(bigCalls(), ["GET /files/conn_big___________________"], "only its size was asked for");
assert.deepEqual(world.connActions ?? [], [], "footage runs no Composio action");
const callsBefore = bigCalls().length;
// A copy an earlier version made for this clip is deleted once the import is
// over (Drive refuses the first try: it stays on the clip and goes on the
// next), and the connection's download isn't tried again for the file it
// couldn't take.
const leftover = "copy_left__________________";
db.prepare("UPDATE project_footage SET copy_id = ? WHERE drive_file_id = 'conn_big___________________'").run(leftover);
world.refuseRemoves = 1;
for (let i = 0; i < 6; i++) await deliver2();
assert.equal(bigCalls().length, callsBefore, "the connection isn't asked again for the file it couldn't carry");
assert.equal(db.prepare("SELECT status FROM project_footage WHERE drive_file_id = 'conn_big___________________'").get().status, "ready");
assert.deepEqual(world.removed, [leftover], "the leftover copy is deleted once the import is over");
assert.equal(world.removeTries, 2, "a refused delete keeps the copy on the clip and is tried again");
assert.equal(db.prepare("SELECT copy_id FROM project_footage WHERE drive_file_id = 'conn_big___________________'").get().copy_id, null);
assert.deepEqual(world.connActions ?? [], [], "still no Composio action");
console.log("12 ok: imports through the Drive API over the connection on deliveries; a file over 250 MB comes by its shared link, never fetched whole through the broker, no copy made; a leftover copy is deleted, after a refused delete too");

// 12b. A big file coming in by pieces, whose shared link Drive starts refusing
// part-way (past about 4 GB read, live): the pieces it refuses come through
// the connection, which still serves them, and the clip never waits.
{
  const P = 200 * 2 ** 20;
  const size = 2 * P + 3 * 2 ** 20;
  world.big[fid("big7")] = { size, refuseFrom: P };
  CONN_SIZES[fid("big7")] = size;
  world.drive[fid("day7")] = page("Day 7", [fileEntry(fid("big7"), "INTERVIEW_E.MP4")]);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day7")}` });
  const p7 = r.data.id;
  const deliver7 = async () => {
    const body = JSON.stringify({ project_id: p7 });
    const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
    assert.equal(res.status, 200, await res.text());
  };
  const row7 = () => db.prepare("SELECT status, upload_uid, asset_id, error FROM project_footage WHERE project_id = ?").get(p7);
  await deliver7(); // over 250 MB for the connection: shared link, quota page, an upload opens
  const u7 = row7().upload_uid;
  assert.ok(u7, JSON.stringify(row7()));
  world.proxiedRanges = [];
  await deliver7(); // the pieces
  assert.deepEqual(world.uploads.get(u7).patches, [0, P, 2 * P], "every piece in, in order");
  assert.deepEqual(world.proxiedRanges, [P, 2 * P], "the refused pieces came through the connection");
  assert.equal(row7().status, "importing");
  assert.ok(row7().asset_id, "and the clip is in, without waiting on Drive");
  r = await call("DELETE", `/api/projects/${p7}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("12b ok: pieces the shared link refuses part-way come through the Drive connection; the clip never waits");
}

// 12c. A file whose shared link Drive refuses entirely, even its first byte:
// its size and every piece come through the connection, and it never waits.
// 12d. The same for a file over the video host's 30 GB limit: the
// connection's size says so, and it fails at once with the reason.
{
  const P = 200 * 2 ** 20;
  const size = 2 * P + 3 * 2 ** 20;
  world.big[fid("big9")] = { size, refuseFrom: 0 };
  CONN_SIZES[fid("big9")] = size;
  world.big[fid("huge9")] = { size: 33_000_000_000, refuseFrom: 0 };
  CONN_SIZES[fid("huge9")] = 33_000_000_000;
  world.drive[fid("day9")] = page("Day 9", [fileEntry(fid("big9"), "INTERVIEW_F.MP4"), fileEntry(fid("huge9"), "STAGE_B.MP4")]);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day9")}` });
  const p9 = r.data.id;
  const deliver9 = async () => {
    const body = JSON.stringify({ project_id: p9 });
    const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
    assert.equal(res.status, 200, await res.text());
  };
  const row9 = (name) => db.prepare("SELECT status, error, upload_uid, upload_size, asset_id FROM project_footage WHERE project_id = ? AND name = ?").get(p9, name);
  await deliver9();
  const u9 = row9("INTERVIEW_F.MP4").upload_uid;
  assert.ok(u9, JSON.stringify(row9("INTERVIEW_F.MP4")));
  assert.equal(row9("INTERVIEW_F.MP4").upload_size, size, "the size came through the connection");
  assert.deepEqual([row9("STAGE_B.MP4").status, row9("STAGE_B.MP4").error], ["failed", "33.0 GB is over the video host's 30 GB limit"]);
  assert.ok(![...world.uploads.values()].some((x) => x.name === "STAGE_B.MP4"), "no upload for the file over the limit");
  world.proxiedRanges = [];
  await deliver9();
  assert.deepEqual(world.uploads.get(u9).patches, [0, P, 2 * P], "every piece in, in order");
  assert.deepEqual(world.proxiedRanges, [0, P, 2 * P], "every piece through the connection");
  assert.ok(row9("INTERVIEW_F.MP4").asset_id, "and the clip is in");
  r = await call("DELETE", `/api/projects/${p9}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("12c ok: a file whose shared link Drive refuses entirely comes in through the connection, size and pieces");
  console.log("12d ok: one over the 30 GB limit fails at once, on the connection's size");
}

// 12e. A folder picked in the connected Drive, shared with no one: read
// through the connection, the folders inside it too, and its clips come in
// only through it, small ones whole and big ones a piece at a time. Their
// shared links are never asked for, not even a byte. The org's folder limit
// holds here as in the picker.
const stepOf = (project) => async () => {
  const body = JSON.stringify({ project_id: project });
  const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
  assert.equal(res.status, 200, await res.text());
};
{
  const FOLDER = "application/vnd.google-apps.folder";
  const P = 200 * 2 ** 20;
  const size = 2 * P + 3 * 2 ** 20;
  world.connTree = {
    [fid("pick")]: {
      name: "Shoot B",
      parent: "root_folder_id",
      children: [
        { id: fid("pk_small"), name: "S_0001.MP4", mimeType: "video/mp4" },
        { id: fid("pk_big"), name: "S_0002.MP4", mimeType: "video/mp4" },
        { id: fid("pk_drone"), name: "Drone", mimeType: FOLDER },
        { id: fid("pk_doc"), name: "Shot list", mimeType: "application/vnd.google-apps.document" },
      ],
    },
    [fid("pk_drone")]: { name: "Drone", parent: fid("pick"), children: [{ id: fid("pk_dji"), name: "DJI_0001.MP4", mimeType: "video/mp4" }] },
    [fid("lim")]: { name: "Clients", parent: "root_folder_id", children: [] },
  };
  CONN_SIZES[fid("pk_small")] = 1000;
  CONN_SIZES[fid("pk_dji")] = 1000;
  CONN_SIZES[fid("pk_big")] = size;
  const linkCalls = () => world.calls.filter((c) => c.includes("drive.usercontent") && c.includes("pk_"));

  r = await call("PUT", "/api/drive/folder", { folderId: fid("lim") });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call("POST", "/api/projects", { driveFolder: fid("pick") });
  assert.equal(r.status, 403, JSON.stringify(r.data));
  assert.match(r.data.detail, /outside Clients/);
  r = await call("PUT", "/api/drive/folder", { folderId: null });
  r = await call("POST", "/api/projects", { driveFolder: "sharedWithMe" });
  assert.equal(r.status, 422, JSON.stringify(r.data));

  r = await call("POST", "/api/projects", { driveFolder: fid("pick") });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.name, "Shoot B");
  assert.deepEqual([r.data.footage.found, r.data.footage.added], [3, 3]);
  const pp = r.data.id;
  assert.equal(db.prepare("SELECT via FROM footage_sources WHERE project_id = ?").get(pp).via, "drive");
  assert.deepEqual(
    db.prepare("SELECT folder, drive_only FROM project_footage WHERE project_id = ? ORDER BY name").all(pp).map((x) => [x.folder, x.drive_only]),
    [["Shoot B/Drone", 1], ["Shoot B", 1], ["Shoot B", 1]],
  );
  const deliverP = stepOf(pp);
  const rowP = (name) => db.prepare("SELECT status, upload_uid, upload_size, asset_id FROM project_footage WHERE project_id = ? AND name = ?").get(pp, name);
  await deliverP();
  assert.ok(world.importUrls.includes(`https://temp.r2.test/${fid("pk_small")}`), "a small one whole, through the connection's link");
  assert.ok(rowP("S_0002.MP4").upload_uid, JSON.stringify(rowP("S_0002.MP4")));
  assert.equal(rowP("S_0002.MP4").upload_size, size, "a big one's size through the connection");
  world.proxiedRanges = [];
  await deliverP();
  assert.deepEqual(world.proxiedRanges, [0, P, 2 * P], "every piece through the connection");
  assert.ok(rowP("S_0002.MP4").asset_id, "and it is in");
  r = await call("GET", `/api/projects/${pp}/footage?logs=0&step=0`);
  const bigOut = r.data.items.find((x) => x.name === "S_0002.MP4");
  assert.equal(bigOut.status, "importing");
  assert.deepEqual(bigOut.received, { bytes: size, size }, "all of it received, while the video host processes it");
  assert.deepEqual(linkCalls(), [], "no shared link was asked for");
  console.log("12e ok: a folder picked in the connected Drive is read through it, subfolders too; its clips come in only through it; the org's folder limit holds");

  // 12f. Without the connection, a clip from it waits for the connection,
  // saying why, and still never touches its shared link. Once it's back, the
  // clip comes in.
  world.connTree[fid("pick")].children.push({ id: fid("pk_late"), name: "S_0003.MP4", mimeType: "video/mp4" });
  r = await call("POST", `/api/projects/${pp}/footage/sync`);
  assert.equal(r.data.added, 1, JSON.stringify(r.data));
  const creds = env.CREDENTIALS;
  delete env.CREDENTIALS;
  const fp = (await call("GET", `/api/projects/${pp}/footage?logs=0`)).data;
  assert.match(fp.imports_paused ?? "", /isn't connected/, JSON.stringify(fp.imports_paused));
  await deliverP();
  assert.equal(rowP("S_0003.MP4").status, "waiting");
  assert.deepEqual(linkCalls(), [], "still no shared link");
  env.CREDENTIALS = creds;
  await deliverP();
  assert.equal(rowP("S_0003.MP4").status, "importing", JSON.stringify(rowP("S_0003.MP4")));
  assert.deepEqual(linkCalls(), []);
  r = await call("DELETE", `/api/projects/${pp}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("12f ok: without the connection those clips wait for it, saying why; with it back they come in");

  // 12g. A folder first pasted as a link, then picked in Drive: its clips move
  // to the connection, and pasting the link again doesn't move them back.
  world.drive[fid("dual")] = page("Dual", [fileEntry(fid("du1"), "U_0001.MP4")]);
  world.connTree[fid("dual")] = { name: "Dual", parent: "root_folder_id", children: [{ id: fid("du1"), name: "U_0001.MP4", mimeType: "video/mp4" }] };
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("dual")}` });
  const pd = r.data.id;
  const du = () => [db.prepare("SELECT via FROM footage_sources WHERE project_id = ?").get(pd).via, db.prepare("SELECT drive_only FROM project_footage WHERE project_id = ?").get(pd).drive_only];
  assert.deepEqual(du(), ["link", 0]);
  r = await call("POST", `/api/projects/${pd}/footage/folders`, { folderId: fid("dual") });
  assert.deepEqual([r.status, r.data.added], [201, 0], JSON.stringify(r.data));
  assert.deepEqual(du(), ["drive", 1]);
  r = await call("POST", `/api/projects/${pd}/footage/folders`, { url: `https://drive.google.com/drive/folders/${fid("dual")}` });
  assert.deepEqual(du(), ["drive", 1]);
  r = await call("DELETE", `/api/projects/${pd}`);
  console.log("12g ok: picking a folder the project took by its link moves its clips to the connection, for good");
}

// 12h. Drive refuses one of a project's files even a byte by its shared link:
// the project's other clips keep off the links for half an hour, coming
// through the connection though their links would serve them. After that,
// the links are tried again.
{
  const P = 200 * 2 ** 20;
  const size = 2 * P + 3 * 2 ** 20;
  for (const id of ["h1", "h2", "h3"]) {
    world.big[fid(id)] = { size, ...(id === "h1" ? { refuseFrom: 0 } : {}) };
    CONN_SIZES[fid(id)] = size;
  }
  const files = (n) => page("Day 12", ["h1", "h2", "h3"].slice(0, n).map((id, i) => fileEntry(fid(id), `H_000${i + 1}.MP4`)));
  world.drive[fid("day12")] = files(1);
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day12")}` });
  const ph = r.data.id;
  const deliverH = stepOf(ph);
  const rowH = (name) => db.prepare("SELECT status, upload_uid, asset_id FROM project_footage WHERE project_id = ? AND name = ?").get(ph, name);
  const linkOf = (id) => world.calls.filter((c) => c.includes("drive.usercontent") && c.includes(fid(id)));
  await deliverH();
  const until = db.prepare("SELECT link_held_until FROM edit_projects WHERE id = ?").get(ph).link_held_until;
  assert.ok(Date.parse(until) > Date.now() + 25 * 60_000, `held until ${until}`);
  world.drive[fid("day12")] = files(2);
  r = await call("POST", `/api/projects/${ph}/footage/sync`);
  assert.equal(r.data.added, 1, JSON.stringify(r.data));
  await deliverH();
  await deliverH();
  assert.ok(rowH("H_0002.MP4").asset_id, JSON.stringify(rowH("H_0002.MP4")));
  assert.deepEqual(linkOf("h2"), [], "the second clip kept off its shared link");
  db.prepare("UPDATE edit_projects SET link_held_until = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), ph);
  world.drive[fid("day12")] = files(3);
  r = await call("POST", `/api/projects/${ph}/footage/sync`);
  await deliverH();
  assert.ok(linkOf("h3").length > 0, "once the hold is over, a new clip's link is tried again");
  r = await call("DELETE", `/api/projects/${ph}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("12h ok: a link refused even a byte holds the project's other links half an hour; those clips come through the connection");
}

// 12i. The same without a connection: the clips not yet tried wait out the
// hold like a refused clip, uncounted, rather than each being refused in turn.
{
  world.big[fid("s0")] = { size: 500 * 2 ** 20, refuseFrom: 0 };
  const names = ["A_0000.MP4", ...Array.from({ length: 10 }, (_, i) => `B_${String(i + 1).padStart(4, "0")}.MP4`)];
  world.drive[fid("day13")] = page("Day 13", names.map((name, i) => fileEntry(fid(`s${i}`), name)));
  const creds = env.CREDENTIALS;
  delete env.CREDENTIALS;
  r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day13")}` });
  const ps = r.data.id;
  await stepOf(ps)();
  const rowS = (name) => db.prepare("SELECT status, retry_at, drive_tries, error FROM project_footage WHERE project_id = ? AND name = ?").get(ps, name);
  assert.equal(rowS("A_0000.MP4").drive_tries, 1, JSON.stringify(rowS("A_0000.MP4")));
  const last = rowS("B_0010.MP4");
  assert.equal(last.status, "waiting");
  assert.equal(last.drive_tries, 0, "not counted as refused");
  assert.ok(Date.parse(last.retry_at) > Date.now() + 25 * 60_000, JSON.stringify(last));
  assert.match(last.error, /Waiting for Google Drive/);
  await stepOf(ps)();
  assert.deepEqual(world.calls.filter((c) => c.includes("drive.usercontent") && c.includes(fid("s10"))), [], "its link was never asked");
  env.CREDENTIALS = creds;
  r = await call("DELETE", `/api/projects/${ps}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("12i ok: without a connection, the clips not yet tried wait the hold out, uncounted, their links unasked");
}

// 12j. An Insta360 camera file in a folder is listed but never imported: it
// fails at once, saying to export an MP4, takes no import's room, and a retry
// fails it the same way. Nothing is asked of Drive or the video host for it.
{
  world.connTree[fid("cam")] = {
    name: "Camera",
    parent: "root_folder_id",
    children: [
      { id: fid("cam_insv"), name: "VID_0001_00_001.insv", mimeType: "video/mp4" },
      { id: fid("cam_mp4"), name: "C_0001.MP4", mimeType: "video/mp4" },
    ],
  };
  CONN_SIZES[fid("cam_insv")] = 1000;
  CONN_SIZES[fid("cam_mp4")] = 1000;
  r = await call("POST", "/api/projects", { driveFolder: fid("cam") });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.deepEqual([r.data.footage.found, r.data.footage.added], [2, 2]);
  const pc = r.data.id;
  const asked = () => (world.proxied ?? []).filter((c) => c.includes(fid("cam_insv"))).length + (world.importUrls ?? []).filter((u) => u.includes(fid("cam_insv"))).length;
  const rowC = (name) => db.prepare("SELECT status, error FROM project_footage WHERE project_id = ? AND name = ?").get(pc, name);
  await stepOf(pc)();
  assert.equal(rowC("VID_0001_00_001.insv").status, "failed");
  assert.match(rowC("VID_0001_00_001.insv").error, /^an Insta360 camera file\. Export it as an MP4/);
  assert.equal(rowC("C_0001.MP4").status, "importing", JSON.stringify(rowC("C_0001.MP4")));
  r = await call("POST", `/api/projects/${pc}/footage/retry`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await stepOf(pc)();
  assert.equal(rowC("VID_0001_00_001.insv").status, "failed", "a retry fails it the same way");
  assert.equal(asked(), 0, "nothing asked of Drive or the video host for it");
  r = await call("DELETE", `/api/projects/${pc}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  console.log("12j ok: an Insta360 camera file is listed but never imported; it fails at once, saying to export an MP4, and again on retry");
}

// 13. A source over the video host's bitrate cap goes back in line marked for
// re-encoding; the re-encode becomes a media id, and the clip is ready.
world.drive[fid("day3")] = page("Day 3", [fileEntry("conn_high__________________", "HIGH.MP4")]);
r = await call("POST", "/api/projects", { folder: `https://drive.google.com/drive/folders/${fid("day3")}` });
const p3 = r.data.id;
const deliver3 = async () => {
  const body = JSON.stringify({ project_id: p3 });
  const res = await app.request("https://open-video.apps.clawnify.com/api/footage/step", { method: "POST", headers: { "content-type": "application/json", ...(await signed(body)) }, body }, env, ctx);
  assert.equal(res.status, 200);
};
const row3 = () => db.prepare("SELECT status, transcode, transcode_job, asset_id, error FROM project_footage WHERE project_id = ?").get(p3);
const refused = () => [...world.media.values()].filter((v) => v.name === "HIGH.MP4");
for (let i = 0; i < 3 && !world.transcodes; i++) await deliver3();
assert.equal(world.transcodes, 1, "a re-encode was started");
assert.equal(row3().transcode, 1);
assert.ok(refused().every((v) => v.deleted), "the refused copy was deleted");
for (let i = 0; i < 5 && row3().status !== "ready"; i++) await deliver3();
assert.equal(row3().status, "ready", JSON.stringify(row3()));
assert.equal(row3().transcode_job, null);
console.log("13 ok: a clip over the bitrate cap is re-encoded on the way in and imports");
// 14. Review comments on a share link: off until turned on, pinned to the
// export the link plays, resolved in the editor, and refused past a rate.
r = await call("POST", "/api/projects", { name: "Sizzle" });
const pc = r.data.id;
const exp = (secs) => Number(db.prepare("INSERT INTO export_jobs (project_id, status, output_url, duration) VALUES (?, 'completed', '/api/uploads/renders/x.mp4', ?)").run(pc, secs).lastInsertRowid);
const e1 = exp(30);
r = await call("PUT", `/api/projects/${pc}/share`);
assert.equal(r.data.comments, false, "a new link takes no comments");
const tok = new URL(r.data.url).pathname.split("/")[2];
const viewer = (body) => call("POST", `/s/${tok}/comments`, body);
const page1 = await call("GET", `/s/${tok}`);
assert.ok(!page1.data.includes("comment-form"), "no form while comments are off");
r = await viewer({ v: e1, at: 3, body: "hi", author: "Ada" });
assert.equal(r.status, 403);
r = await call("PATCH", `/api/projects/${pc}/share`, { comments: true });
assert.equal(r.data.comments, true);
assert.ok((await call("GET", `/s/${tok}`)).data.includes("comment-form"));
r = await viewer({ v: e1, at: 12.5, body: "Logo is too small", author: "Ada" });
assert.equal(r.status, 201, JSON.stringify(r.data));
r = await viewer({ v: e1, at: null, body: "Love the pace", author: "Bo" });
assert.equal(r.data.comments.length, 2, "the answer lists the link's comments");
assert.equal((await viewer({ v: e1, at: 99, body: "x", author: "Bo" })).status, 400, "past the end");
assert.equal((await viewer({ v: e1, at: 1, body: "x", author: "" })).status, 400, "no name");
assert.equal((await call("POST", "/s/nope/comments", { v: e1, body: "x", author: "A" })).status, 404);
// The editor sees them, resolves one; viewers see it resolved.
r = await call("GET", `/api/projects/${pc}/comments`);
assert.equal(r.data.comments.length, 2);
assert.equal(r.data.shared_export_id, e1);
const logo = r.data.comments.find((c) => c.body === "Logo is too small");
assert.equal(logo.at, 12.5);
// "Changed since" is judged from when the export read the cut (its request),
// not when the render finished: an edit made while it rendered still counts.
db.prepare("UPDATE export_jobs SET created_at = '2026-01-01 10:00:00', updated_at = '2026-01-01 10:20:00' WHERE id = ?").run(e1);
assert.equal((await call("GET", `/api/projects/${pc}/comments`)).data.comments[0].cut_at, "2026-01-01 10:00:00");
const oversized = await app.request(`https://open-video.apps.clawnify.com/s/${tok}/comments`, { method: "POST", headers: { "content-type": "application/json", "content-length": "9000" }, body: "x".repeat(9000) }, env, ctx);
assert.equal(oversized.status, 413, "an oversized body is refused before it is read");
assert.equal((await call("PATCH", `/api/projects/${pc}/comments/${logo.id}`, { resolved: true })).status, 200);
assert.equal((await call("PATCH", `/api/projects/other/comments/${logo.id}`, { resolved: true })).status, 404, "another project's id");
r = await viewer({ v: e1, at: 1, body: "One more", author: "Ada" });
assert.equal(r.data.comments.find((c) => c.id === logo.id).resolved, true);
// The link moves to a newer export: a page still playing the old one is told to reload,
// the new export starts with no comments, and the editor keeps the old ones.
const e2 = exp(40);
await call("PUT", `/api/projects/${pc}/share`);
r = await viewer({ v: e1, at: 1, body: "late", author: "Ada" });
assert.equal(r.status, 409);
assert.ok(!(await call("GET", `/s/${tok}`)).data.includes("Logo is too small"), "old export's comments stay off the new page");
r = await viewer({ v: e2, at: 35, body: "Better", author: "Ada" });
assert.equal(r.data.comments.length, 1);
assert.equal((await call("GET", `/api/projects/${pc}/comments`)).data.comments.length, 4);
// Too many at once is refused; turning comments off keeps the ones left.
let last;
for (let i = 0; i < 20; i++) last = await viewer({ v: e2, at: 1, body: `spam ${i}`, author: "Bot" });
assert.equal(last.status, 429, JSON.stringify(last.data));
await call("PATCH", `/api/projects/${pc}/share`, { comments: false });
assert.equal((await viewer({ v: e2, body: "x", author: "A" })).status, 403);
r = await call("GET", `/api/projects/${pc}/comments`);
assert.ok(r.data.comments.length >= 4);
assert.equal((await call("DELETE", `/api/projects/${pc}/comments/${r.data.comments[0].id}`)).status, 200);
assert.equal((await call("GET", `/api/projects/${pc}/comments`)).data.comments.length, r.data.comments.length - 1);
await call("DELETE", `/api/projects/${pc}`);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM review_comments WHERE project_id = ?").get(pc).n, 0, "deleting the project deletes its comments");
console.log("14 ok: review comments off by default, on per link, pinned to an export, resolved, rate-limited, deleted with the project");
// A plain instruction receives only this cut's audible, placed soundtrack.
{
  const pid = (await call("POST", "/api/projects", { name: "Scored cut" })).data.id;
  db.prepare("INSERT INTO assets (id,key,name,content_type) VALUES ('ask-music','score.mp3','Score','audio/mpeg')").run();
  const map = {
    version: 3, downbeats: [1.5, 3.5], timebase: "source_seconds", duration: 10, bpm: 120,
    beats: [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], cues: [{ at: 1.5, kind: "pulse_enters" }],
    sections: [{ start: 0, end: 10, energy: "high" }],
    segments: [{ start: 0, end: 4, label: "intro" }, { start: 4, end: 10, label: "chorus" }],
  };
  assert.equal((await call("PUT", "/api/assets/ask-music/music-map", map)).status, 200);
  db.prepare("INSERT INTO assets (id,key,name,content_type,duration,transcript) VALUES (?,?,?,?,?,?)")
    .run("ask-talk", "talk.mp4", "Speaker", "video/mp4", 15, "WEBVTT\n\n00:00:02.500 --> 00:00:05.000\nHello\n");
  const doc = {
    version: 1, output: { width: 1280, height: 720, fps: 30 },
    main: { elements: [{ id: "picture", type: "video", src: "asset:ask-talk", trimStart: 2, duration: 12 }] },
    audio: [{ id: "music", elements: [{ id: "excerpt", type: "audio", src: "asset:ask-music", startTime: 3, trimStart: 1, duration: 6 }] }],
  };
  const path = `/api/projects/${pid}`;
  assert.equal((await call("PUT", path, { edl: doc })).status, 200);
  async function ask() {
    world.askBodies = [];
    world.askReplies = [{ content: "Done." }];
    assert.equal((await call("POST", path + "/instruct", { instruction: "Suggest a cut for the reveal" })).status, 200);
    return world.askBodies[0].messages.at(-1).content;
  }
  const prompt = await ask();
  assert.ok(prompt.includes('"sourceIn":1,"sourceOut":7'), prompt);
  assert.ok(prompt.includes('"timebase":"source_seconds","duration":10'), prompt);
  assert.ok(prompt.includes('{"start":4,"end":10,"label":"chorus"}'), prompt);
  assert.ok(prompt.includes('{"start":6,"end":9,"label":"chorus"}'), prompt);
  assert.ok(prompt.includes('"beats":[3,3.5,4,4.5,5,5.5,6,6.5,7]'), prompt);
  assert.ok(prompt.includes('"downbeats":[3.5,5.5]'), prompt);
  assert.ok(prompt.includes('"cues":[{"at":3.5,"kind":"pulse_enters"}]'), prompt);
  assert.ok(prompt.includes('"energy":[{"start":3,"end":9,"level":"high"}]'), prompt);
  assert.ok(prompt.includes('source audio at 100%'), prompt);
  assert.ok(prompt.includes('"audibleSourceTranscriptRanges":[{"clip":0,"start":0.5,"end":3}]'), prompt);
  doc.main.elements[0].sourceAudio = false;
  await call("PUT", path, { edl: doc });
  assert.ok(!(await ask()).includes("audibleSourceTranscriptRanges"));
  doc.audio[0].muted = true;
  await call("PUT", path, { edl: doc });
  assert.ok(!(await ask()).includes("Soundtrack on the output"));
  await call("DELETE", path);
  db.prepare("DELETE FROM assets WHERE id IN ('ask-music','ask-talk')").run();
}
// Ask is a conversation: a question back changes nothing, a follow-up reads
// what came before, a failed exchange is shown but not read, and starting over
// or deleting the project clears it.
{
  r = await call("POST", "/api/projects", { name: "Ask" });
  const pa = r.data.id;
  const [one, two] = (await call("GET", "/api/assets")).data.filter((a) => a.content_type.startsWith("video/")).slice(0, 2);
  assert.ok(one && two, "two library videos to edit");
  r = await call("PUT", `/api/projects/${pa}`, { name: "Ask", edl: { version: 1, output: { width: 1280, height: 720, fps: 30 },
    main: { elements: [{ id: "a", type: "video", src: `asset:${one.id}`, duration: 1 }, { id: "b", type: "video", src: `asset:${two.id}`, duration: 1 }] }, overlays: [], audio: [] } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  world.askBodies = [];
  world.askReplies = [{ tool_calls: [{ id: "q", function: { name: "ask_user", arguments: JSON.stringify({ question: "Which talk, the keynote or the panel?" }) } }] }];
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "make clips from the talk" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.asked, r.data.said, r.data.applied], [true, "Which talk, the keynote or the panel?", []]);
  assert.equal(r.data.edl.main.elements.length, 2, "a question changes nothing");
  world.askReplies = [{ tool_calls: [{ id: "d", function: { name: "delete_clip", arguments: JSON.stringify({ clip: 1 }) } }] }, { content: "Kept the keynote." }];
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "the keynote" });
  assert.equal(r.data.edl.main.elements.length, 1);
  const turns = world.askBodies[1].messages.slice(1, 3).map((m) => [m.role, m.content]);
  assert.deepEqual(turns, [["user", "make clips from the talk"], ["assistant", "Which talk, the keynote or the panel?"]], "the follow-up reads the question it answers");
  world.modelRefusal = { status: 500, body: "{}" };
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "now make it pink" });
  world.modelRefusal = null;
  assert.equal(r.status, 422);
  r = await call("GET", `/api/projects/${pa}/ask`);
  assert.deepEqual(r.data.messages.map((m) => [m.role, m.asked, m.failed]), [
    ["user", false, false], ["assistant", true, false], ["user", false, false], ["assistant", false, false], ["user", false, true], ["assistant", false, true],
  ]);
  assert.ok(r.data.messages[3].applied.length === 1, JSON.stringify(r.data.messages[3]));
  world.askBodies = [];
  world.askReplies = [{ content: "Nothing to change." }];
  await call("POST", `/api/projects/${pa}/instruct`, { instruction: "and again" });
  assert.ok(!world.askBodies[0].messages.some((m) => m.content === "now make it pink"), "a failed exchange is not read");
  assert.equal((await call("DELETE", `/api/projects/${pa}/ask`)).status, 200);
  assert.equal((await call("GET", `/api/projects/${pa}/ask`)).data.messages.length, 0, "starting over clears the conversation");
  // From an empty timeline: the request sees the library's videos and places one.
  r = await call("POST", "/api/projects", { name: "From my clips" });
  const pe = r.data.id;
  world.askBodies = [];
  world.askReplies = [{ tool_calls: [{ id: "c", function: { name: "add_clip", arguments: JSON.stringify({ video: "v1", seconds: 3 }) } }] }, { content: "Added your clip." }];
  r = await call("POST", `/api/projects/${pe}/instruct`, { instruction: "use my newest clip" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const listed = world.askBodies[0].messages.at(-1).content;
  assert.match(listed, /Videos that can be added/);
  assert.ok(world.askBodies[0].tools.some((t) => t.function.name === "add_clip"));
  assert.equal(r.data.edl.main.elements.length, 1);
  assert.equal(r.data.edl.main.elements[0].duration, 3);
  assert.equal((await call("GET", `/api/projects/${pe}`)).data.edl.main.elements.length, 1, "saved");
  await call("DELETE", `/api/projects/${pe}`);
  // A request that would watch more than a quick answer allows is proposed,
  // changes nothing, and runs in the background on a yes.
  const longCut = (n) => ({ version: 1, output: { width: 1280, height: 720, fps: 30 }, main: { elements: [
    { id: "a", type: "video", src: `asset:${one.id}`, duration: n }, { id: "b", type: "video", src: `asset:${two.id}`, duration: n }] }, overlays: [], audio: [] });
  assert.equal((await call("PUT", `/api/projects/${pa}`, { edl: longCut(150) })).status, 200);
  const watchBoth = { tool_calls: ["0", "1"].map((n) => ({ id: n, function: { name: "clean_up_clip", arguments: JSON.stringify({ clip: Number(n) }) } })) };
  const deleteSecond = { tool_calls: [{ id: "d", function: { name: "delete_clip", arguments: JSON.stringify({ clip: 1 }) } }] };
  const stepJob = async (id, headers) => {
    const body = JSON.stringify({ job_id: id });
    const res = await app.request("https://open-video.apps.clawnify.com/api/ask/step", { method: "POST", headers: { "content-type": "application/json", ...(headers ?? (await signed(body))) }, body }, env, ctx);
    return { status: res.status, data: await res.json() };
  };
  world.askReplies = [watchBoth];
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "tighten both clips" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.asked, true);
  assert.equal(r.data.job.status, "proposed");
  assert.match(r.data.said, /watch 2 clips, about 5 minutes of footage/);
  const proposed = r.data.job.id;
  assert.equal((await call("GET", `/api/projects/${pa}`)).data.edl.main.elements.length, 2, "a proposal changes nothing");
  // A newer request replaces it.
  world.askReplies = [watchBoth];
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "tighten both clips, please" });
  const job = r.data.job.id;
  assert.equal((await call("POST", `/api/projects/${pa}/ask/jobs/${proposed}/run`)).status, 409, "the replaced proposal cannot run");
  r = await call("POST", `/api/projects/${pa}/ask/jobs/${job}/run`);
  assert.equal(r.status, 202, JSON.stringify(r.data));
  assert.equal(world.lastEnqueue.target_url, "https://open-video.apps.clawnify.com/api/ask/step");
  assert.equal((await stepJob(job, { "X-Queue-Signature": "x", "X-Queue-Timestamp": "1", "X-Queue-Key-Id": "test" })).status, 401, "unsigned");
  world.askReplies = [deleteSecond, { content: "Kept the first clip." }];
  r = await stepJob(job);
  assert.equal(r.data.status, "applied", JSON.stringify(r.data));
  assert.equal((await call("GET", `/api/projects/${pa}`)).data.edl.main.elements.length, 1, "applied to the cut");
  assert.equal((await stepJob(job)).data.status, "applied", "a second delivery does nothing");
  r = await call("GET", `/api/projects/${pa}/ask`);
  assert.equal(r.data.jobs.find((j) => j.id === job).status, "applied");
  assert.deepEqual(r.data.messages.at(-1).job_id, job);
  assert.equal(r.data.messages.at(-1).text, "Kept the first clip.");
  // The cut changes while a job runs: its result is kept aside, applied only on request.
  assert.equal((await call("PUT", `/api/projects/${pa}`, { edl: longCut(150) })).status, 200);
  world.askReplies = [watchBoth];
  const kept = (await call("POST", `/api/projects/${pa}/instruct`, { instruction: "tighten both again" })).data.job.id;
  await call("POST", `/api/projects/${pa}/ask/jobs/${kept}/run`);
  assert.equal((await call("PUT", `/api/projects/${pa}`, { edl: longCut(140) })).status, 200, "a person edits meanwhile");
  world.askReplies = [deleteSecond, { content: "Kept the first clip." }];
  // The edit lands between the job reading the cut and writing it.
  world.beforeModel = async () => { await call("PUT", `/api/projects/${pa}`, { edl: longCut(130) }); };
  assert.equal((await stepJob(kept)).data.status, "stale");
  world.beforeModel = null;
  assert.equal((await call("GET", `/api/projects/${pa}`)).data.edl.main.elements[0].duration, 130, "the person's edit stays");
  r = await call("GET", `/api/projects/${pa}/ask/jobs/${kept}`);
  assert.equal(r.data.result_edl.main.elements.length, 1);
  assert.equal(r.data.base_edl.main.elements[0].duration, 140);
  r = await call("POST", `/api/projects/${pa}/ask/jobs/${kept}/apply`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await call("GET", `/api/projects/${pa}`)).data.edl.main.elements.length, 1, "applied on request");
  assert.equal((await call("POST", `/api/projects/${pa}/ask/jobs/${kept}/apply`)).status, 200, "again, over an edit that was on its way");
  assert.equal((await call("POST", `/api/projects/${pa}/ask/jobs/${proposed}/apply`)).status, 409, "a job with no result");
  // Cancelled while queued: never runs. An agent can ask for the background at once.
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "make a 60 second cut", background: true });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  assert.equal(r.data.job.status, "queued");
  assert.equal((await call("POST", `/api/projects/${pa}/ask/jobs/${r.data.job.id}/cancel`)).status, 200);
  assert.equal((await stepJob(r.data.job.id)).data.status, "cancelled", "a cancelled job never runs");
  // A long request runs a few steps per delivery and books the next: four model
  // calls at most per delivery, and what it is doing is readable while it runs.
  const trimTo = (n) => ({ tool_calls: [{ id: `t${n}`, function: { name: "trim_clip", arguments: JSON.stringify({ clip: 0, seconds: n }) } }] });
  assert.equal((await call("PUT", `/api/projects/${pa}`, { edl: longCut(150) })).status, 200);
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "tighten it in steps", background: true });
  const stepped = r.data.job.id;
  world.askReplies = [trimTo(100), trimTo(90), trimTo(80), trimTo(70), trimTo(60), { content: "Trimmed the first clip five times." }];
  const booked = world.calls.filter((u) => u.includes("queue.test")).length;
  assert.equal((await stepJob(stepped)).data.status, "running", "stops before a fifth model call");
  assert.equal(world.calls.filter((u) => u.includes("queue.test")).length, booked + 1, "and books the next delivery");
  assert.equal(world.lastEnqueue.payload.job_id, stepped);
  r = await call("GET", `/api/projects/${pa}/ask`);
  const mid = r.data.jobs.find((j) => j.id === stepped);
  assert.equal(mid.status, "running");
  assert.equal(mid.applied.length, 4, JSON.stringify(mid));
  assert.ok(mid.doing, "says what it is doing");
  assert.equal((await call("GET", `/api/projects/${pa}`)).data.edl.main.elements[0].duration, 150, "nothing reaches the cut until it is done");
  // A second delivery while one holds the job does nothing.
  db.prepare("UPDATE ask_jobs SET leased_until = datetime('now', '+5 minutes') WHERE id = ?").run(stepped);
  assert.equal((await stepJob(stepped)).data.status, "busy");
  db.prepare("UPDATE ask_jobs SET leased_until = NULL WHERE id = ?").run(stepped);
  assert.equal((await stepJob(stepped)).data.status, "applied", "the next delivery carries on and finishes");
  assert.equal((await call("GET", `/api/projects/${pa}`)).data.edl.main.elements[0].duration, 60);
  // A job whose next delivery was lost is booked again when read; one that has
  // not moved for 20 minutes is marked failed, never left "working".
  r = await call("POST", `/api/projects/${pa}/instruct`, { instruction: "lost", background: true });
  const lost = r.data.job.id;
  db.prepare("UPDATE ask_jobs SET status = 'running', step_booked_at = datetime('now', '-5 minutes') WHERE id = ?").run(lost);
  const before = world.calls.filter((u) => u.includes("queue.test")).length;
  await call("GET", `/api/projects/${pa}/ask`);
  assert.equal(world.calls.filter((u) => u.includes("queue.test")).length, before + 1, "rebooked");
  db.prepare("UPDATE ask_jobs SET updated_at = datetime('now', '-30 minutes') WHERE id = ?").run(lost);
  r = await call("GET", `/api/projects/${pa}/ask`);
  assert.equal(r.data.jobs.find((j) => j.id === lost).status, "failed");
  assert.match(r.data.messages.at(-1).text, /stopped without finishing/);
  await call("POST", `/api/projects/${pa}/instruct`, { instruction: "one more" });
  await call("DELETE", `/api/projects/${pa}`);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ask_jobs WHERE project_id = ?").get(pa).n, 0, "jobs deleted with the project");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ask_messages WHERE project_id = ?").get(pa).n, 0, "deleted with the project");
  world.askReplies = null;
  // A quick answer's change keeps the cut before it, can be put back from
  // anywhere, and is never written over an edit made while the model worked.
  {
    r = await call("POST", "/api/projects", { name: "Safe" });
    const ps = r.data.id;
    const cut2 = (n) => ({ version: 1, output: { width: 1280, height: 720, fps: 30 }, main: { elements: [
      { id: "a", type: "video", src: `asset:${one.id}`, duration: n }, { id: "b", type: "video", src: `asset:${two.id}`, duration: n }] }, overlays: [], audio: [] });
    assert.equal((await call("PUT", `/api/projects/${ps}`, { edl: cut2(2) })).status, 200);
    world.askReplies = [{ tool_calls: [{ id: "d", function: { name: "delete_clip", arguments: JSON.stringify({ clip: 1 }) } }] }, { content: "Dropped the second clip." }];
    r = await call("POST", `/api/projects/${ps}/instruct`, { instruction: "drop the second clip" });
    assert.equal(r.data.applied.length, 1, JSON.stringify(r.data));
    assert.equal(r.data.job.status, "applied");
    assert.equal(r.data.job.revertible, true);
    const quick = r.data.job.id;
    assert.equal((await call("GET", `/api/projects/${ps}`)).data.edl.main.elements.length, 1);
    r = await call("POST", `/api/projects/${ps}/ask/jobs/${quick}/revert`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await call("GET", `/api/projects/${ps}`)).data.edl.main.elements.length, 2, "put back");
    assert.equal((await call("POST", `/api/projects/${ps}/ask/jobs/${quick}/revert`)).status, 409, "once");
    // Applied again, then edited by a person: putting it back would undo their edit too.
    world.askReplies = [{ tool_calls: [{ id: "d", function: { name: "delete_clip", arguments: JSON.stringify({ clip: 1 }) } }] }, { content: "Dropped it." }];
    const again = (await call("POST", `/api/projects/${ps}/instruct`, { instruction: "drop it again" })).data.job.id;
    const edited = (await call("GET", `/api/projects/${ps}`)).data.edl;
    edited.main.elements[0].duration = 1.5;
    assert.equal((await call("PUT", `/api/projects/${ps}`, { edl: edited })).status, 200);
    assert.equal((await call("POST", `/api/projects/${ps}/ask/jobs/${again}/revert`)).status, 409, "refused over a later edit");
    // A person saves while the model is working: the answer is kept aside.
    assert.equal((await call("PUT", `/api/projects/${ps}`, { edl: cut2(2) })).status, 200);
    world.askReplies = [{ tool_calls: [{ id: "d", function: { name: "delete_clip", arguments: JSON.stringify({ clip: 1 }) } }] }, { content: "Dropped it." }];
    world.beforeModel = async () => { await call("PUT", `/api/projects/${ps}`, { edl: cut2(3) }); };
    r = await call("POST", `/api/projects/${ps}/instruct`, { instruction: "drop the second" });
    world.beforeModel = null;
    assert.equal(r.data.job.status, "stale", JSON.stringify(r.data));
    assert.deepEqual(r.data.applied, []);
    assert.equal((await call("GET", `/api/projects/${ps}`)).data.edl.main.elements[0].duration, 3, "the person's edit stays");
    await call("DELETE", `/api/projects/${ps}`);
    world.askReplies = null;
    console.log("18 ok: a quick AI change is put back from anywhere, only over itself, and never written over an edit made meanwhile");
  }
  // The client's request: clips with a hook from one long talk, made as their
  // own 9:16 projects and framed on the speaker, in the background.
  {
    const uid = "7a1c".padEnd(32, "0");
    world.media.set(uid, { polls: 5, name: "TALK.MP4" });
    const lines = Array.from({ length: 120 }, (_, i) => {
      const t = (n) => `00:${String(Math.floor(n / 60)).padStart(2, "0")}:${(n % 60).toFixed(3).padStart(6, "0")}`;
      return `${t(i * 5)} --> ${t(i * 5 + 4.5)}\nline ${i}`;
    });
    db.prepare("INSERT INTO assets (id, key, name, content_type, size, duration, media_uid, transcript, transcript_lang) VALUES ('talk', 'media/talk', 'TALK.MP4', 'video/mp4', 100, 600, ?, ?, 'en')")
      .run(uid, `WEBVTT\n\n${lines.join("\n\n")}`);
    // The transcript downloads as text with times, and a cue is corrected in
    // the kept transcript, so every caption made from it carries the fix.
    r = await app.request("/api/assets/talk/transcript/text", {}, env);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-disposition"), /attachment; filename="TALK transcript\.txt"/);
    assert.ok((await r.text()).startsWith("[0:00] line 0\n[0:05] line 1\n"), "one line per cue, with its time");
    r = await call("PUT", "/api/assets/talk/transcript/cues", { lang: "en", start: 5, text: "  TrackStock,   line 1 " });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.vtt, /00:00:05\.000 --> 00:00:09\.500\nTrackStock, line 1\n/);
    assert.match((await call("GET", "/api/assets/talk/transcript")).data.vtt, /TrackStock, line 1/, "the fix is kept");
    assert.equal((await call("PUT", "/api/assets/talk/transcript/cues", { lang: "en", start: 5, text: " " })).status, 400);
    assert.equal((await call("PUT", "/api/assets/talk/transcript/cues", { lang: "en", start: 7, text: "x" })).status, 404, "no cue starts there");
    assert.equal((await call("PUT", "/api/assets/talk/transcript/cues", { lang: "it", start: 5, text: "x" })).status, 409, "another language's transcript is not this one");
    await call("PUT", "/api/assets/talk/transcript/cues", { lang: "en", start: 5, text: "line 1" });
    r = await call("POST", "/api/projects", { name: "Interview" });
    const pi = r.data.id;
    const before = JSON.stringify((await call("GET", `/api/projects/${pi}`)).data.edl);
    world.askReplies = [
      (body) => {
        const v = /(v\d+): "TALK\.MP4"/.exec(body.messages.at(-1).content)[1];
        return { tool_calls: [{ id: "c", function: { name: "make_clips", arguments: JSON.stringify({ video: v, count: 2, brief: "LinkedIn" }) } }] };
      },
      { content: "Made two clips from the interview." },
    ];
    world.clipPicks = { clips: [
      { title: "Why we started", start: "1:40.0", end: "2:30.0", hook_start: "2:10.0", hook_end: "2:14.0", why: "a story" },
      { title: "The number", start: "6:00.0", end: "6:45.0", hook_start: "6:00.0", hook_end: "6:03.0", why: "a surprise" },
    ] };
    // Asked the way a person asks in the editor (not background): offered, then proposed.
    const pickClips = world.askReplies[0];
    world.askBodies = [];
    world.askReplies = [pickClips];
    r = await call("POST", `/api/projects/${pi}/instruct`, { instruction: "We'd need 5/6 cut downs, with a strong hook" });
    assert.ok(world.askBodies[0].tools.some((t) => t.function.name === "make_clips"), "make_clips is offered in a quick answer");
    assert.equal(r.data.job?.status, "proposed", JSON.stringify(r.data));
    assert.match(r.data.said, /new video in this project/);
    await call("POST", `/api/projects/${pi}/ask/jobs/${r.data.job.id}/cancel`);
    world.askReplies = [pickClips, { content: "Made two clips from the interview." }];
    r = await call("POST", `/api/projects/${pi}/instruct`, { instruction: "5 vertical clips with a strong hook for LinkedIn", background: true });
    assert.equal(r.status, 202, JSON.stringify(r.data));
    const cj = r.data.job.id;
    let status = "queued";
    const seen = new Set();
    for (let i = 0; i < 12 && status !== "applied"; i++) {
      status = (await stepJob(cj)).data.status;
      const now = (await call("GET", `/api/projects/${pi}/ask`)).data.jobs.find((j) => j.id === cj);
      if (now.doing) seen.add(now.doing);
    }
    assert.equal(status, "applied", [...seen].join(" | "));
    assert.ok([...seen].some((d) => d.startsWith("Framing 2 videos for 9:16")), [...seen].join(" | "));
    r = await call("GET", `/api/projects/${pi}/ask`);
    const last = r.data.messages.at(-1);
    assert.equal(last.text, "Made two clips from the interview.");
    assert.equal(last.made.length, 2, JSON.stringify(last));
    assert.match(last.made[0].name, /^1\. Why we started/);
    assert.equal(JSON.stringify((await call("GET", `/api/projects/${pi}`)).data.edl), before, "the interview's own project is unchanged");
    const clip = (await call("GET", `/api/projects/${last.made[0].id}`)).data;
    assert.deepEqual([clip.edl.output.width, clip.edl.output.height], [1080, 1920]);
    assert.equal(clip.edl.captions.enabled, true);
    assert.equal(clip.brief, "LinkedIn");
    // The hook first, then the moment, each framed on the speaker.
    assert.deepEqual(clip.edl.main.elements.map((e) => [e.trimStart, e.fit, !!e.crop]), [[129.9, "cover", true], [99.9, "cover", true]]);
    assert.equal((await call("GET", `/api/projects/${last.made[1].id}`)).data.edl.main.elements.length, 1, "a clip that opens on its hook plays it once");
    // The clips are videos of the interview's project, not projects of their own.
    assert.equal(clip.parent_id, pi);
    r = await call("GET", "/api/projects");
    assert.ok(!r.data.some((p) => last.made.some((m) => m.id === p.id)), "not in the projects list");
    assert.equal(r.data.find((p) => p.id === pi).videos, 3);
    r = await call("GET", `/api/projects/${last.made[0].id}/videos`);
    assert.equal(r.data.project, pi);
    assert.deepEqual(r.data.videos.map((v) => v.first), [true, false, false]);
    assert.deepEqual(r.data.videos[1].shapes, ["1080x1920"]);
    // A new video and a copy, then a project moved in; one with footage of its own cannot be.
    r = await call("POST", `/api/projects/${last.made[0].id}/videos`, { name: "Teaser", from: last.made[0].id });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.parent_id, pi);
    assert.equal(r.data.edl.main.elements.length, 2, "a copy of the clip");
    const loose = (await call("POST", "/api/projects", { name: "Loose" })).data.id;
    assert.equal((await call("PUT", `/api/projects/${loose}`, { parent_id: pi })).status, 200);
    assert.equal((await call("GET", `/api/projects/${pi}/videos`)).data.videos.length, 5);
    assert.equal((await call("PUT", `/api/projects/${pi}`, { parent_id: loose })).status, 422, "never into a video");
    // Deleting the project deletes its videos.
    await call("DELETE", `/api/projects/${pi}`);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM edit_projects WHERE id = ? OR parent_id = ?").get(pi, pi).n, 0);
    db.prepare("DELETE FROM assets WHERE id = 'talk'").run();
    world.askReplies = null;
    console.log("17 ok: clips with a hook from one long talk become 9:16 videos of the project, with captions, framed on the speaker, in the background; the video asked from is unchanged; videos list, copy, move in and go with the project");
  }
  console.log("16 ok: Ask asks back without changing anything, a follow-up reads the question, a failure is shown but not read, start over and project delete clear it; from an empty timeline it places a library video; long requests are proposed, run in the background on a yes, never over a change made meanwhile, and can be cancelled; a job runs a few steps per delivery, says what it is doing, is rebooked when its delivery is lost and marked failed when it stops");
}
console.log("ALL OK");

// 14. Library footage: an existing upload can be analysed by any project,
// without gaining ownership of the media, or inheriting another project's picks.
{
  const uid = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const assetId = 'library-talk';
  world.media.set(uid, { name: 'talk 1.mp4', polls: 2, deleted: false });
  db.prepare("INSERT INTO assets (id, key, name, content_type, size, duration, media_uid) VALUES (?, ?, ?, 'video/mp4', ?, ?, ?)")
    .run(assetId, `media/${uid}`, 'talk 1.mp4', 9452386420, 1506.16, uid);
  const projectA = (await call('POST', '/api/projects', { name: 'Library A' })).data.id;
  const projectB = (await call('POST', '/api/projects', { name: 'Library B' })).data.id;
  const attach = (p, a = assetId) => call('POST', `/api/projects/${p}/footage/assets`, { asset_id: a });
  // The clip, with how far the project's searches have read it (null: not yet).
  const row = (p) => db.prepare(`SELECT f.*, (SELECT MIN(sc.status) FROM search_clips sc WHERE sc.footage_id = f.id) AS highlights_status
    FROM project_footage f WHERE f.project_id = ? AND f.source_kind = 'library'`).get(p);
  const delivery = async (p) => {
    const body = JSON.stringify({ project_id: p });
    const response = await app.request('https://open-video.apps.clawnify.com/api/footage/step', { method: 'POST', headers: { 'content-type': 'application/json', ...(await signed(body)) }, body }, env, ctx);
    assert.equal(response.status, 200, await response.text());
  };
  const externalBefore = world.calls.length;
  world.failNextEnqueue = true;
  let x = await attach(projectA);
  assert.equal(x.status, 201, JSON.stringify(x));
  assert.equal(db.prepare('SELECT footage_step_at FROM edit_projects WHERE id = ?').get(projectA).footage_step_at, null, 'first queue booking failed');
  const keyBeforeRecovery = env.OPENROUTER_API_KEY;
  delete env.OPENROUTER_API_KEY;
  assert.ok((await call('GET', `/api/projects/${projectA}/highlights`)).data.next_step_at, 'reading preparation progress recovers a failed queue booking without a model key');
  env.OPENROUTER_API_KEY = keyBeforeRecovery;
  assert.equal(row(projectA).source_kind, 'library');
  assert.equal(row(projectA).drive_file_id, `asset:${assetId}`);
  assert.equal(row(projectA).status, 'ready');
  assert.equal((await attach(projectA)).data.added, false, 'duplicate attach returns the same reference');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM project_footage WHERE project_id = ?").get(projectA).n, 1);
  assert.equal((await call('GET', `/api/projects/${projectA}/highlights`)).data.clips.preparing, 1, 'logging progress is visible before highlights begin');
  assert.ok((await call('GET', '/api/assets')).data.some(a => a.id === assetId), 'reference remains in shared library');
  assert.ok((await call('GET', `/api/assets?project=${projectB}`)).data.some(a => a.id === assetId), 'available to another project');
  assert.equal((await call('DELETE', `/api/assets/${assetId}`)).status, 409, 'active reference protects permanent asset deletion');
  world.extraHighlights = 9; // Cross the eight-row batch boundary on a long upload.
  await call('POST', `/api/projects/${projectA}/highlights`, { brief: 'Best moments from this talk' });
  for (let i = 0; i < 10 && row(projectA).highlights_status !== 'done'; i++) await delivery(projectA);
  assert.equal(row(projectA).log_status, 'done');
  assert.equal(row(projectA).highlights_status, 'done');
  x = await call('GET', `/api/projects/${projectA}/highlights`);
  assert.equal(x.data.highlights.length, 11, 'all picks survive multiple D1-safe batches');
  world.extraHighlights = 0;
  const picked = x.data.highlights[0];
  await call('PATCH', `/api/projects/${projectA}/highlights/${picked.id}`, { pick: 'keep' });
  const jobsBeforeReuse = world.jobs.size;
  assert.equal((await attach(projectB)).status, 201);
  assert.equal(row(projectB).log_status, 'done', 'completed analysis reused by another project');
  assert.equal(row(projectB).highlights_status, null, 'highlight choices are not copied');
  await call('POST', `/api/projects/${projectB}/highlights`, { brief: 'Different purpose' });
  await delivery(projectB);
  assert.equal(world.jobs.size, jobsBeforeReuse, 'no repeated video analysis after completed log reuse');
  const picksB = (await call('GET', `/api/projects/${projectB}/highlights`)).data.highlights;
  assert.ok(picksB.length && picksB.every(h => h.pick === null && h.id !== picked.id));
  const csv = await call('GET', `/api/projects/${projectB}/highlights/export?format=csv`);
  assert.ok(!csv.data.includes('drive.google.com'), 'a library source never gets a fake Drive URL');
  const since = world.calls.slice(externalBefore);
  assert.ok(!since.some(c => /POST .*\/media\/(import|uploads)/.test(c) || /drive\.google|drive\.usercontent/.test(c)), 'library analysis never transfers or fetches Drive footage');
  // Unsupported and still-processing assets fail clearly without entering work.
  db.prepare("INSERT INTO assets (id, key, name, content_type) VALUES ('old', 'old.mp4', 'old.mp4', 'video/mp4')").run();
  assert.equal((await attach(projectA, 'old')).status, 422);
  assert.equal((await attach(projectA, 'missing')).status, 404);
  assert.equal((await call('POST', `/api/projects/${projectA}/footage/assets`, [])).status, 400);
  const ownerAsset = db.prepare("SELECT asset_id FROM project_footage WHERE source_kind = 'drive' AND asset_id IS NOT NULL LIMIT 1").get();
  assert.equal((await attach(projectA, ownerAsset.asset_id)).status, 404, 'cannot borrow a Drive-owned asset with different deletion rules');
  // Picker is bounded and literal-searchable, and marks attached assets.
  for (let i = 0; i < 51; i++) db.prepare("INSERT INTO assets (id,key,name,content_type,media_uid) VALUES (?,?,?,'video/mp4',?)").run(`picker${i}`, `picker/${i}`, `Picker ${i}`, uid);
  x = await call('GET', `/api/projects/${projectA}/library-videos?search=Picker`);
  assert.equal(x.data.items.length, 50); assert.equal(x.data.next_offset, 50);
  assert.equal((await call('GET', `/api/projects/${projectA}/library-videos?search=Picker&offset=50`)).data.items.length, 1);
  x = await call('GET', `/api/projects/${projectA}/library-videos?search=talk%201`);
  assert.equal(x.data.items[0].attached, true);
  assert.equal((await call('GET', `/api/projects/${projectA}/library-videos?search=%25`)).data.items.length, 0, 'percent is a literal search');
  // Detaching while a model request is in flight cannot resurrect its picks.
  const removedDuringManual = row(projectB).id;
  world.beforePersonPick = async () => { await call('DELETE', `/api/projects/${projectB}/footage/assets/${assetId}`); };
  assert.equal((await call('POST', `/api/projects/${projectB}/highlights/items`, { clip: removedDuringManual, start: 1, end: 4 })).status, 404);
  assert.equal(world.beforePersonPick, null, 'manual-pick detach interleaving ran');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM footage_highlights WHERE footage_id = ?').get(removedDuringManual).n, 0);
  await attach(projectB); await delivery(projectB);
  const removedDuringModel = row(projectB).id;
  await call('POST', `/api/projects/${projectB}/highlights`, { again: true });
  world.beforeModel = async () => {
    assert.equal((await call('DELETE', `/api/projects/${projectB}/footage/assets/${assetId}`)).status, 200);
  };
  await delivery(projectB);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM footage_highlights WHERE footage_id = ?').get(removedDuringModel).n, 0, 'late result cannot recreate deleted highlights');
  assert.equal((await attach(projectB)).status, 201);
  await delivery(projectB);
  assert.equal((await call('DELETE', `/api/projects/${projectA}`)).status, 200);
  assert.ok(db.prepare('SELECT 1 FROM assets WHERE id = ?').get(assetId));
  assert.equal(world.media.get(uid).deleted, false, 'project deletion preserves the shared media');
  assert.ok((await call('GET', `/api/projects/${projectB}/highlights`)).data.highlights.length, 'other project selections survive');
  const oldReference = row(projectB).id;
  assert.equal((await call('DELETE', `/api/projects/${projectB}/footage/assets/${assetId}`)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM footage_highlights WHERE footage_id = ?').get(oldReference).n, 0);
  assert.equal(world.media.get(uid).deleted, false, 'detaching also preserves media');
  assert.equal((await attach(projectB)).status, 201, 'can attach again after removing reference');
  assert.notEqual(row(projectB).id, oldReference, 'old analysis deliveries cannot touch the new reference');
  assert.equal((await call('DELETE', `/api/projects/${projectB}`)).status, 200);
  assert.equal((await call('DELETE', `/api/assets/${assetId}`)).status, 409, 'shared highlights retain their source after project deletion');
  for (const h of db.prepare('SELECT id FROM library_highlights WHERE asset_id = ?').all(assetId)) {
    assert.equal((await call('DELETE', `/api/highlights/${h.id}`)).status, 200);
  }
  world.beforeMediaDelete = async () => {
    const attempt = await attach((await call('POST', '/api/projects', { name: 'Deletion race' })).data.id);
    assert.equal(attempt.status, 404, 'a deletion claim refuses attachments while external cleanup waits');
  };
  assert.equal((await call('DELETE', `/api/assets/${assetId}`)).status, 200);
  assert.equal(world.beforeMediaDelete, null, 'the interleaving actually ran');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_footage WHERE asset_id = ?').get(assetId).n, 0);
  const waitingProject = (await call('POST', '/api/projects', { name: 'Drive backoff check' })).data.id;
  const tomorrow = new Date(Date.now() + 86400000).toISOString();
  db.prepare("INSERT INTO project_footage(project_id,drive_file_id,name,retry_at) VALUES (?, 'backoff-drive', 'deferred.mp4', ?)").run(waitingProject, tomorrow);
  db.prepare('UPDATE edit_projects SET footage_step_at = ? WHERE id = ?').run(tomorrow, waitingProject);
  await call('GET', `/api/projects/${waitingProject}/highlights`);
  assert.equal(db.prepare('SELECT footage_step_at FROM edit_projects WHERE id = ?').get(waitingProject).footage_step_at, tomorrow, 'Highlights polling preserves Drive retry backoff');
  console.log('14 ok: library video reused without import; isolated highlights, cached logs, bounded picker, guarded deletion and detach/re-add');
}

// 15. Shared source ranges: migration, deduplication, lifetime, portrait batches
// and deletion interleavings all go through the real routes/database triggers.
{
  const asset = 'common-source'; const uid = 'f'.repeat(32);
  world.media.set(uid, { name: 'common.mp4', polls: 2, deleted: false });
  db.prepare("INSERT INTO assets(id,key,name,content_type,size,duration,media_uid) VALUES (?,?,'common.mp4','video/mp4',100,100,?)").run(asset, asset, uid);
  const origin = (await call('POST','/api/projects',{name:'Common origin'})).data.id;
  db.prepare("INSERT INTO project_footage(id,project_id,drive_file_id,name,status,asset_id) VALUES ('common-footage',?,'common-drive','common.mp4','ready',?)").run(origin,asset);
  const make = (start,end,text) => call('POST',`/api/projects/${origin}/highlights/items`,{clip:'common-footage',start,end,text,kind:'soundbite'});
  const first = await make(10,20,'One reusable thought'); assert.equal(first.status,201);
  const second = await make(40,55,'Another thought'); assert.equal(second.status,201);
  await make(10,20,'One reusable thought');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM library_highlights WHERE asset_id = ?').get(asset).n,2,'identical source intervals are one shared object');
  let list = await call('GET','/api/highlights?search=common.mp4'); assert.equal(list.status,200);
  assert.equal(list.data.items.length,2);
  const ids = list.data.items.map(h => h.id);
  const body = {ids, request_id:crypto.randomUUID()};
  const racedRequest = crypto.randomUUID();
  world.beforePortraitInsert = async () => {
    const loser = await call('POST','/api/highlights/projects',{ids:[ids[1]],request_id:racedRequest});
    assert.equal(loser.status,409,'request claim already pins its original selection');
  };
  const winner = await call('POST','/api/highlights/projects',{ids:[ids[0]],request_id:racedRequest});
  assert.equal(winner.status,201);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM edit_projects WHERE creation_batch = ?').get(racedRequest).n,1);
  await call('DELETE',`/api/projects/${winner.data.projects[0].id}`);
  const before = db.prepare('SELECT edl FROM edit_projects WHERE id = ?').get(origin).edl;
  const created = await call('POST','/api/highlights/projects',body); assert.equal(created.status,201,JSON.stringify(created.data));
  const retry = await call('POST','/api/highlights/projects',body); assert.equal(retry.status,200);
  assert.deepEqual(retry.data.projects,created.data.projects,'retry returns the same projects');
  assert.equal((await call('POST','/api/highlights/projects',{...body,ids:[ids[0]]})).status,409,'request reuse cannot change its selection');
  for (const p of created.data.projects) {
    const edl = (await call('GET',`/api/projects/${p.id}`)).data.edl;
    assert.deepEqual([edl.output.width,edl.output.height],[1920,1080]);
    assert.deepEqual(edl.formats,[{id:'9:16',width:1080,height:1920}],'each started project carries a 9:16 version');
    assert.equal(edl.main.elements[0].framing,undefined,'nothing is framed until someone frames it');
    const h = list.data.items.find(h => h.id === p.highlight_id);
    assert.deepEqual([edl.main.elements[0].src,edl.main.elements[0].trimStart,edl.main.elements[0].duration],[`asset:${asset}`,h.src_in,h.src_out-h.src_in]);
  }
  assert.equal(db.prepare('SELECT edl FROM edit_projects WHERE id = ?').get(origin).edl,before,'original timeline unchanged');
  // Legacy upgrade: remove only the publication and migration marker, then
  // exercise the production backfill. Removed selections stay tombstoned.
  await call('DELETE',`/api/highlights/${ids[0]}`);
  db.prepare('DELETE FROM library_highlights WHERE id = ?').run(ids[1]);
  db.prepare("DELETE FROM app_settings WHERE key = 'library_highlights_v1'").run();
  list = await call('GET','/api/highlights?search=common.mp4');
  assert.equal(list.data.items.length,1,'legacy backfill restores old selections without resurrecting removals');
  assert.equal((await call('DELETE',`/api/projects/${origin}`)).status,200);
  assert.equal((await call('GET','/api/highlights?search=common.mp4')).data.items.length,1,'catalog survives its original project');
  assert.equal(world.media.get(uid).deleted,false);
  assert.equal((await call('DELETE',`/api/assets/${asset}`)).status,409);
  await call('DELETE',`/api/highlights/${ids[1]}`);
  assert.equal((await call('DELETE',`/api/assets/${asset}`)).status,409,'created timelines remain independent references');
  await call('DELETE',`/api/projects/${created.data.projects[0].id}`);
  assert.equal((await call('POST','/api/highlights/projects',{...body,ids:[created.data.projects[1].highlight_id]})).status,409,'deletion cannot change an existing request selection');
  assert.equal((await call('POST','/api/highlights/projects',body)).status,410,'retry never resurrects one deleted clip');
  await call('DELETE',`/api/projects/${created.data.projects[1].id}`);
  assert.equal((await call('POST','/api/highlights/projects',body)).status,410,'retry never resurrects a deleted batch');
  world.beforeMediaDelete = async () => {
    const result = await call('POST','/api/projects',{name:'Racing edit',edl:{version:1,output:{width:1080,height:1920,fps:30},main:{elements:[{id:'v',type:'video',src:`asset:${asset}`,duration:10}]}}});
    assert.equal(result.status,409,'EDL writer cannot attach a source claimed for deletion');
  };
  assert.equal((await call('DELETE',`/api/assets/${asset}`)).status,200);
  assert.equal(world.beforeMediaDelete,null);
  assert.equal((await call('POST','/api/highlights/projects',{ids,request_id:crypto.randomUUID()})).status,409);
  console.log('15 ok: shared catalog migration, range deduplication, two-format projects started on request, retry identity and source lifetime');
}

{
  // A video above 1080p uploads as its original: parts, then it joins the library.
  const GB = 2 ** 30;
  let r = await call("POST", "/api/assets/originals", { name: "A7_4K.MP4", size: 3 * GB, width: 1920, height: 1080 });
  assert.equal(r.status, 422, "1080p footage has no original");
  world.originalsFull = true;
  r = await call("POST", "/api/assets/originals", { name: "A7_4K.MP4", size: 3 * GB, width: 3840, height: 2160 });
  assert.equal(r.status, 409, "no room: the browser uploads it the usual way");
  world.originalsFull = false;
  r = await call("POST", "/api/assets/originals", { name: "A7_4K.MP4", size: 3 * GB, width: 3840, height: 2160 });
  assert.equal(r.status, 201);
  const { id, upload_id, parts } = r.data;
  assert.equal(parts, 48);
  r = await call("POST", `/api/assets/originals/${id}/parts`, { upload_id, part_numbers: [1, 2] });
  assert.deepEqual(Object.keys(r.data.urls), ["1", "2"]);
  assert.equal((await call("POST", "/api/assets/originals/..%2Fx/parts", { upload_id, part_numbers: [1] })).status, 400);
  const done = Array.from({ length: parts }, (_, i) => ({ part_number: i + 1, etag: `e${i + 1}` }));
  r = await call("POST", `/api/assets/originals/${id}/complete`, { upload_id, parts: done.slice(1), name: "A7_4K.MP4", size: 3 * GB });
  assert.equal(r.status, 422, "a missing part is the service's refusal, passed on");
  r = await call("POST", `/api/assets/originals/${id}/complete`, { upload_id, parts: done, name: "A7_4K.MP4", type: "video/quicktime", size: 3 * GB, duration: 61.5 });
  assert.equal(r.status, 201);
  assert.equal(r.data.name, "A7_4K.MP4");
  assert.equal(world.media.get(r.data.media_uid).original, id, "the library's video is the one made from the original");
  assert.deepEqual([r.data.content_type, r.data.size, r.data.duration], ["video/quicktime", 3 * GB, 61.5]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM media_uploads WHERE uid = ?").get(r.data.media_uid).n, 0, "nothing left waiting");
  // Giving up an upload tells the service, so its parts are not kept.
  r = await call("POST", "/api/assets/originals", { name: "B_4K.MP4", size: GB, width: 2160, height: 3840 });
  await call("DELETE", `/api/assets/originals/${r.data.id}?upload_id=${r.data.upload_id}`);
  assert.equal(world.originals.get(r.data.id).abandoned, r.data.upload_id);
  console.log("17 ok: a video above 1080p uploads as its original and joins the library");
}

// 19. Highlights from before searches: each project that asked moves into one
// search with the project's id, once, with its prompt, number, picks, calls
// and how far each clip was read. The project's brief stays.
{
  const old = storage();
  const app2 = await fresh();
  const env2 = { ...env, STORAGE: old.binding };
  delete env2.OPENROUTER_API_KEY;
  // As a build that skipped schema.sql's new tables leaves it.
  old.db.exec("DROP TABLE highlight_searches; DROP TABLE search_clips; DROP INDEX idx_footage_highlights_search; ALTER TABLE footage_highlights DROP COLUMN search_id;");
  old.db.prepare("INSERT INTO edit_projects (id, name, edl, brief, highlights_at, highlights_wanted, highlights_rank_status) VALUES ('oldp', 'Old', '{}', 'Kite trip: the best jumps', datetime('now'), 3, 'done')").run();
  old.db.prepare("INSERT INTO project_footage (id, project_id, drive_file_id, name, status, log_status, highlights_status) VALUES ('of1', 'oldp', 'd1', 'A.MP4', 'ready', 'done', 'done')").run();
  old.db.prepare("INSERT INTO project_footage (id, project_id, drive_file_id, name, status, log_status, highlights_status, skip_reason) VALUES ('of2', 'oldp', 'd2', 'B.MP4', 'ready', 'done', 'done', 'out of focus')").run();
  old.db.prepare("INSERT INTO footage_highlights (id, project_id, footage_id, kind, src_in, src_out, text, pick) VALUES ('oh1', 'oldp', 'of1', 'broll', 1, 4, 'A big jump', 'keep'), ('oh2', 'oldp', 'of1', 'broll', 6, 9, 'A fall', NULL)").run();
  const res2 = await app2.request("https://open-video.apps.clawnify.com/api/projects/oldp/highlights?skipped=1", {}, env2, ctx);
  const moved = await res2.json();
  assert.equal(res2.status, 200, JSON.stringify(moved));
  assert.deepEqual(moved.searches.map((s) => [s.id, s.title, s.brief]), [["oldp", "Kite trip the best", "Kite trip: the best jumps"]]);
  assert.deepEqual([moved.wanted, moved.clips.done, moved.clips.skipped, moved.clips.pending, moved.highlights.length], [3, 2, 1, 0, 2]);
  assert.deepEqual(moved.skipped.map((c) => c.reason), ["out of focus"]);
  assert.equal(moved.highlights.find((h) => h.id === "oh1").pick, "keep", "a person's calls move with it");
  assert.equal(old.db.prepare("SELECT brief FROM edit_projects WHERE id = 'oldp'").get().brief, "Kite trip: the best jumps");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(old.db.prepare("SELECT title FROM highlight_searches WHERE id = 'oldp'").get().title, "Kite trip the best", "the moved search gets its title, once");
  // Asking again before the move is marked done would be safe; after it, nothing moves twice.
  await app2.request("https://open-video.apps.clawnify.com/api/projects/oldp/highlights", {}, env2, ctx);
  assert.equal(old.db.prepare("SELECT COUNT(*) AS n FROM highlight_searches").get().n, 1);
  console.log("19 ok: highlights from before searches move into one search, with their calls, creating the tables when a build didn't; the project's brief stays");
}

// 20. A moment of a 360 camera's preview (.lrv), rendered from the camera
// original (.insv) beside it in the same folder: the original is found by its
// take, the render's progress is read off the service, and the result joins
// the library once, however many reads see it done.
{
  const p = storage();
  const app3 = await fresh();
  // The connected Drive: its folders come from world.connTree, and its one
  // action here puts a file Drive fetches from a link in a folder.
  const uploads = [];
  const env3 = {
    ...env,
    STORAGE: p.binding,
    CREDENTIALS: {
      ...env.CREDENTIALS,
      async executeTool(service, action, args) {
        uploads.push({ service, action, args });
        if (world.driveUploadRefusal) return { data: null, error: world.driveUploadRefusal, successful: false };
        return { data: { id: fid("render"), name: args.name, parents: [args.parent_folder_id] }, error: null, successful: true };
      },
    },
  };
  const ask = async (method, path, body) => {
    const res = await app3.request(`https://open-video.apps.clawnify.com${path}`, {
      method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
    }, env3, ctx);
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, type: res.headers.get("content-type") };
  };
  const uid = "c".repeat(32);
  p.db.prepare("INSERT INTO edit_projects (id, name, edl) VALUES ('p360', 'Kite', '{}')").run();
  p.db.prepare("INSERT INTO assets (id, key, name, content_type, media_uid) VALUES ('alrv', ?, 'LRV_20261202_170726_01_009.lrv', 'video/mp4', ?)").run(`media/${uid}`, uid);
  const row = p.db.prepare("INSERT INTO project_footage (id, project_id, drive_file_id, name, folder, status, error, asset_id) VALUES (?, 'p360', ?, ?, ?, ?, ?, ?)");
  row.run("lrv", fid("lrv"), "LRV_20261202_170726_01_009.lrv", "Day 1/Kite", "ready", null, "alrv");
  row.run("insv", fid("insv"), "VID_20261202_170726_00_009.insv", "Day 1/Kite", "failed", "an Insta360 camera file", null);
  row.run("lone", fid("lone"), "LRV_20261202_180000_01_010.lrv", "Day 1/Kite", "ready", null, null);
  row.run("elsewhere", fid("else"), "VID_20261202_180000_00_010.insv", "Day 2", "failed", "an Insta360 camera file", null);
  row.run("mp4", fid("mp4"), "B_0001.MP4", "Day 1/Kite", "ready", null, null);
  p.db.prepare("INSERT INTO footage_highlights (id, project_id, footage_id, kind, src_in, src_out, text) VALUES ('h1', 'p360', 'lrv', 'broll', 12, 20, 'A big jump')").run();

  let x = await ask("GET", "/api/projects/p360/footage/lrv/camera-original");
  assert.equal(x.status, 200, JSON.stringify(x.data));
  assert.equal(x.data.name, "VID_20261202_170726_00_009.insv", "the original of the same take, beside the preview");
  x = await ask("GET", "/api/projects/p360/footage/lone/camera-original");
  assert.deepEqual([x.status, x.data.error], [404, "no_camera_original"], "an original in another folder is not this preview's");
  x = await ask("GET", "/api/projects/p360/footage/mp4/camera-original");
  assert.deepEqual([x.status, x.data.error], [422, "not_a_preview"]);

  const good = { footage_id: "lrv", highlight_id: "h1", start: 12, end: 20, size: "720x1280", view: { yaw: -30, pitch: 10, roll: 5, fov: 80 } };
  for (const bad of [{ ...good, size: "640x480" }, { ...good, view: { ...good.view, fov: 10 } }, { ...good, end: 12.2 }, { ...good, end: 200 }]) {
    x = await ask("POST", "/api/projects/p360/renders360", bad);
    assert.equal(x.status, 400, JSON.stringify(bad));
  }
  x = await ask("POST", "/api/projects/p360/renders360", { ...good, footage_id: "mp4" });
  assert.equal(x.status, 422);

  x = await ask("POST", "/api/projects/p360/renders360", good);
  assert.equal(x.status, 201, JSON.stringify(x.data));
  assert.deepEqual([x.data.status, x.data.stage], ["running", "Waiting for a render server"]);
  const sent = [...world.v360.values()].at(-1).body;
  assert.deepEqual(sent.source, { drive: { file_id: fid("insv") } }, "rendered from the camera original in Drive");
  assert.deepEqual([sent.size, sent.clips], ["720x1280", [{ start: 12, end: 20, view: { yaw: -30, pitch: 10, roll: 5, fov: 80 } }]]);

  const list = async () => (await ask("GET", "/api/projects/p360/renders360")).data.items;
  let items = await list();
  assert.equal(items[0].stage, "Waiting for a render server");
  items = await list();
  assert.equal(items[0].stage, "Rendering clip 1 of 1", "the service's own stage is shown");
  const imports = (world.importUrls ?? []).length;
  items = await list();
  assert.equal(items[0].status, "done", JSON.stringify(items[0]));
  assert.ok(items[0].asset_id, "the render is a library video");
  assert.equal(items[0].asset_name, "VID_20261202_170726_00_009 0:12-0:20.mp4");
  assert.equal(world.importUrls.at(-1), `https://r2.test/360/${[...world.v360.keys()].at(-1)}.mp4`, "imported from the link the service gave");
  const asset = p.db.prepare("SELECT name, size, media_uid FROM assets WHERE id = ?").get(items[0].asset_id);
  assert.equal(asset.size, 4321);
  await list();
  assert.equal(world.importUrls.length, imports + 1, "a later read imports nothing more");

  // The render is a clip of the project, in its original's folder, owned by
  // the library; then it is copied to that folder in Drive by a queued
  // delivery, and looking in the folder again doesn't bring it in.
  const rid = items[0].id;
  const clipOf = () => p.db.prepare("SELECT drive_file_id, source_kind, folder, status FROM project_footage WHERE project_id = 'p360' AND asset_id = ?").all(items[0].asset_id).map((r) => ({ ...r }));
  assert.deepEqual(clipOf(), [{ drive_file_id: `asset:${items[0].asset_id}`, source_kind: "library", folder: "Day 1/Kite", status: "ready" }]);
  assert.equal(items[0].drive_status, "waiting");
  assert.equal(world.lastEnqueue.target_url ?? world.lastEnqueue.targetUrl, "https://open-video.apps.clawnify.com/api/renders360/drive");
  assert.equal(world.lastEnqueue.payload.render_id, rid);
  const deliver = async (body, headers) => {
    const res = await app3.request("https://open-video.apps.clawnify.com/api/renders360/drive", { method: "POST", headers: { "content-type": "application/json", ...headers }, body }, env3, ctx);
    return { status: res.status, data: await res.json() };
  };
  const delivery = JSON.stringify({ render_id: rid });
  assert.equal((await deliver(delivery, {})).status, 401, "only the queue delivers");
  world.connTree = { ...world.connTree, [fid("kite")]: { name: "Kite", parent: "root_folder_id", children: [] }, [fid("insv")]: { name: "VID_20261202_170726_00_009.insv", parent: fid("kite") } };

  // Drive refuses: the reason is kept, without the render's link, and Try again asks again.
  world.driveUploadRefusal = `Failed to download file from source URL https://r2.test/360/x.mp4?X-Amz-Signature=abc (ConnectTimeout)`;
  x = await deliver(delivery, await signed(delivery));
  world.driveUploadRefusal = null;
  assert.deepEqual([x.status, x.data.status], [200, "failed"]);
  items = await list();
  assert.equal(items[0].drive_status, "failed");
  assert.equal(items[0].drive_error, "Failed to download file from source URL the render's link (ConnectTimeout)");
  x = await deliver(delivery, await signed(delivery));
  assert.equal(x.data.status, "nothing to do", "a failed copy waits for a person");
  x = await ask("POST", `/api/projects/p360/renders360/${rid}/drive`);
  assert.deepEqual([x.status, x.data.drive_status], [200, "waiting"]);

  x = await deliver(delivery, await signed(delivery));
  assert.deepEqual([x.status, x.data.status], [200, "done"]);
  const sentUp = uploads.at(-1);
  assert.equal(sentUp.action, "GOOGLEDRIVE_UPLOAD_FROM_URL");
  assert.deepEqual(sentUp.args, {
    source_url: `https://r2.test/360/${[...world.v360.keys()].at(-1)}.mp4`,
    name: "VID_20261202_170726_00_009 0:12-0:20.mp4",
    mime_type: "video/mp4",
    parent_folder_id: fid("kite"),
    supports_all_drives: true,
  }, "Drive fetches the render's file into the original's folder");
  assert.equal((await deliver(delivery, await signed(delivery))).data.status, "nothing to do", "copied once");
  items = await list();
  assert.deepEqual([items[0].drive_status, items[0].drive_url], ["done", `https://drive.google.com/file/d/${fid("render")}/view`]);
  assert.deepEqual(clipOf(), [{ drive_file_id: fid("render"), source_kind: "library", folder: "Day 1/Kite", status: "ready" }], "the clip is the Drive file now");
  assert.equal((await ask("POST", `/api/projects/p360/renders360/${rid}/drive`)).data.drive_status, "done", "a copied render isn't copied again");

  world.connTree[fid("kite")].children.push({ id: fid("render"), name: "VID_20261202_170726_00_009 0:12-0:20.mp4", mimeType: "video/mp4" });
  p.db.prepare("INSERT INTO footage_sources (project_id, folder_id, name, language, via) VALUES ('p360', ?, 'Kite', 'en', 'drive')").run(fid("kite"));
  x = await ask("POST", "/api/projects/p360/footage/sync");
  assert.equal(x.status, 200, JSON.stringify(x.data));
  assert.equal(x.data.added, 0, "the folder's new file is the render already in the project");
  assert.equal(p.db.prepare("SELECT COUNT(*) AS n FROM project_footage WHERE project_id = 'p360' AND drive_file_id = ?").get(fid("render")).n, 1);

  // A render the service can't do says why; a start it refuses says why at once.
  await ask("POST", "/api/projects/p360/renders360", { ...good, start: 99, end: 105 });
  for (let i = 0; i < 3; i++) items = await list();
  assert.deepEqual([items[0].status, items[0].error], ["failed", "This isn't an Insta360 camera file this service can read."]);
  world.v360Refusal = { status: 402, body: { error: "quota_exceeded", detail: "This workspace has used its 360 minutes this month." } };
  x = await ask("POST", "/api/projects/p360/renders360", good);
  world.v360Refusal = null;
  assert.deepEqual([x.status, x.data.status, x.data.error], [201, "failed", "Couldn't start the render: This workspace has used its 360 minutes this month."]);

  // A render whose library video is being deleted, or was, is listed nowhere and named by no lookup.
  const renderAsset = p.db.prepare("SELECT asset_id FROM renders_360 WHERE id = ?").get(rid).asset_id;
  const shown = async () => [(await ask("GET", "/api/projects/p360/renders360")).data.items.some((r) => r.id === rid),
    (await ask("GET", `/api/projects/p360/renders360?ids=${rid}`)).data.items.length];
  assert.deepEqual(await shown(), [true, 1]);
  p.db.prepare("UPDATE assets SET deleting = 1 WHERE id = ?").run(renderAsset);
  assert.deepEqual(await shown(), [false, 0], "its video being deleted");
  p.db.prepare("UPDATE assets SET deleting = 0 WHERE id = ?").run(renderAsset);
  p.db.prepare("UPDATE renders_360 SET asset_id = 'deleted' WHERE id = ?").run(rid);
  assert.deepEqual(await shown(), [false, 0], "its video deleted");
  p.db.prepare("UPDATE renders_360 SET asset_id = ? WHERE id = ?").run(renderAsset, rid);
  assert.deepEqual(await shown(), [true, 1]);

  // From the editor: a timeline clip of the preview asks for its render by
  // its asset. The cut names the render; its export plays the render in the
  // clip's place, at the same moment, or says which clip isn't ready.
  const aim = { start: 11, end: 19, size: "720x1280", view: good.view };
  x = await ask("POST", "/api/projects/p360/renders360", { ...aim, asset_id: "nope" });
  assert.deepEqual([x.status, x.data.error], [404, "not_found"]);
  x = await ask("POST", "/api/projects/p360/renders360", { ...aim, asset_id: "alrv" });
  assert.equal(x.status, 201, JSON.stringify(x.data));
  assert.deepEqual([...world.v360.values()].at(-1).body.source, { drive: { file_id: fid("insv") } }, "the clip's footage, found by its asset");
  const r360 = x.data.id;
  x = await ask("GET", `/api/projects/p360/renders360?ids=${r360},${rid},nope`);
  assert.deepEqual(x.data.items.map((r) => r.id).sort(), [r360, rid].sort(), "the renders named, and no others");
  assert.deepEqual((await ask("GET", "/api/projects/p360/renders360?ids=")).data.items, []);
  p.db.prepare("INSERT INTO edit_projects (id, name, edl, parent_id) VALUES ('v360', 'Kite edit', '{}', 'p360')").run();
  const cut360 = (clip) => ({ version: 1, output: { width: 720, height: 1280, fps: 30, background: "#000000" }, main: { elements: [
    { id: "m", type: "video", src: `asset:${p.db.prepare("SELECT asset_id FROM renders_360 WHERE id = ?").get(rid).asset_id}`, duration: 2 },
    { id: "a", type: "video", src: "asset:alrv", render360: { id: r360 }, ...clip },
  ] }, overlays: [], audio: [] });
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 12, duration: 6 }) });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  const edits = world.renders ?? 0;
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.deepEqual([x.status, x.data.error, x.data.detail], [422, "render_360_not_ready", "Clip 2 is still rendering from its 360 original. Export once it's done."]);
  const queuedBefore = world.lastEnqueue;
  for (let i = 0; i < 3; i++) await ask("GET", `/api/projects/p360/renders360?ids=${r360}`);
  const made = p.db.prepare("SELECT asset_id FROM renders_360 WHERE id = ?").get(r360).asset_id;
  assert.ok(made, "the render is done");

  // A clip's render is the clip's own: in no library list, project footage or
  // picker, never read, never put in Drive. Its video comes with the render.
  const clipRender = (await ask("GET", `/api/projects/p360/renders360?ids=${r360}`)).data.items[0];
  assert.deepEqual([clipRender.for_clip, clipRender.video?.id, clipRender.video?.media_uid], [true, made, p.db.prepare("SELECT media_uid FROM assets WHERE id = ?").get(made).media_uid], "the render brings its video");
  const pickRender = (await ask("GET", `/api/projects/p360/renders360?ids=${rid}`)).data.items[0];
  assert.deepEqual([pickRender.for_clip, pickRender.video?.id], [false, renderAsset]);
  const listed = async (path) => (await ask("GET", path)).data.map((a) => a.id);
  assert.ok(!(await listed("/api/assets")).includes(made), "not in the library");
  assert.ok(!(await listed("/api/assets?project=p360")).includes(made), "nor among the project's own videos");
  assert.ok((await listed("/api/assets")).includes(renderAsset), "a pick's render is in the library");
  assert.equal(p.db.prepare("SELECT COUNT(*) AS n FROM project_footage WHERE asset_id = ?").get(made).n, 0, "not a clip of the project");
  assert.ok(!(await ask("GET", "/api/projects/p360/library-videos")).data.items.some((a) => a.id === made), "not offered to add to a project");
  x = await ask("POST", "/api/projects/p360/footage/assets", { asset_id: made });
  assert.deepEqual([x.status, x.data.error], [404, "not_found"]);
  x = await ask("POST", `/api/projects/p360/renders360/${r360}/drive`);
  assert.deepEqual([x.status, x.data.error], [422, "not_supported"]);
  assert.equal(world.lastEnqueue, queuedBefore, "nothing queued for it: no reading it, no copy to Drive");
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.equal(x.status, 201, JSON.stringify(x.data));
  assert.equal(world.renders, edits + 1, "one render asked for, once the clip's was done");
  const sentClip = world.lastEdit.edl.main.elements[1];
  assert.deepEqual([sentClip.trimStart, sentClip.duration, "render360" in sentClip], [1, 6, false], "the render, from the clip's own moment in it");
  assert.notEqual(sentClip.src, world.lastEdit.edl.main.elements[0].src, "the new render's video, not the earlier one");
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 9, duration: 6 }) });
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.deepEqual([x.status, x.data.detail], [422, "Clip 2 was trimmed past its 360 render. Render it again, then export."]);

  // The clip keeps its own aim. The one it was rendered with exports, and the
  // aim stays in the editor; aimed again since, it asks for a new render.
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 12, duration: 6, view360: good.view }) });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.equal(x.status, 201, JSON.stringify(x.data));
  assert.equal("view360" in world.lastEdit.edl.main.elements[1], false, "the aim isn't sent to the edit service");
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 12, duration: 6, view360: { ...good.view, yaw: 120 } }) });
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.deepEqual([x.status, x.data.detail], [422, "Clip 2 was aimed again since its 360 render. Render it again, then export."]);
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 12, duration: 6, view360: { ...good.view, fov: 200 } }) });
  assert.equal(x.status, 422, "an aim out of range is refused");

  // A clip that follows someone keeps its path in the cut and sends the
  // points within its moment to the service; a render held still no longer
  // fits it, and a path that isn't in time order is refused.
  // Five points a second from 10.5 s, turning through the back of the camera.
  const path = Array.from({ length: 51 }, (_, i) => {
    const yaw = 170 + i * 0.6;
    return { t: Math.round((10.5 + i * 0.2) * 10) / 10, yaw: Math.round((yaw > 180 ? yaw - 360 : yaw) * 10) / 10, pitch: -5, roll: 5 };
  });
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 12, duration: 6, view360: good.view, path360: path }) });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.deepEqual([x.status, x.data.detail], [422, "Clip 2 was aimed again since its 360 render. Render it again, then export."], "rendered held still, now following");
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 12, duration: 6, view360: good.view, path360: [path[1], path[0], ...path.slice(2)] }) });
  assert.equal(x.status, 422, "a path out of time order is refused");
  const within = path.filter((q) => q.t >= 10.5 && q.t <= 19.5);
  x = await ask("POST", "/api/projects/p360/renders360", { ...aim, asset_id: "alrv", path: within });
  assert.equal(x.status, 201, JSON.stringify(x.data));
  const followed = x.data.id;
  assert.deepEqual([...world.v360.values()].at(-1).body.clips, [{ start: 11, end: 19, view: good.view, path: within }], "the service is sent the path");
  for (let i = 0; i < 3; i++) await ask("GET", `/api/projects/p360/renders360?ids=${followed}`);
  const followedRender = (await ask("GET", `/api/projects/p360/renders360?ids=${followed}`)).data.items[0];
  assert.match(followedRender.path_key, /^\d+-[0-9a-z]+$/, "the render keeps a fingerprint of its path");
  const followedCut = (clip) => ({ ...cut360({}), main: { elements: [cut360({}).main.elements[0], { id: "a", type: "video", src: "asset:alrv", render360: { id: followed }, trimStart: 12, duration: 6, view360: good.view, ...clip }] } });
  x = await ask("PUT", "/api/projects/v360", { edl: followedCut({ path360: path }) });
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.equal(x.status, 201, `the render follows the same path: ${JSON.stringify(x.data)}`);
  assert.equal("path360" in world.lastEdit.edl.main.elements[1], false, "the path isn't sent to the edit service");
  x = await ask("PUT", "/api/projects/v360", { edl: followedCut({ path360: path.map((q) => (q.t === 15.1 ? { ...q, pitch: q.pitch - 20 } : q)) }) });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.deepEqual([x.status, x.data.detail], [422, "Clip 2 was aimed again since its 360 render. Render it again, then export."], "followed again since");
  x = await ask("PUT", "/api/projects/v360", { edl: followedCut({}) });
  assert.equal(x.status, 200, JSON.stringify(x.data));
  x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
  assert.equal(x.status, 422, "held still again since");
  for (const [bad, why] of [
    [{ ...aim, asset_id: "alrv", path: [within[0]] }, "one point"],
    [{ ...aim, asset_id: "alrv", path: [{ t: 5, yaw: 0, pitch: 0 }, ...within] }, "a point outside the moment"],
    [{ ...aim, asset_id: "alrv", path: [within[0], { ...within[1], yaw: 200 }] }, "a yaw out of range"],
    [{ ...aim, asset_id: "alrv", path: [within[0], { t: within[1].t, yaw: 0, pitch: 0 }] }, "a point without its roll"],
    [{ ...good, path: within }, "a pick, not a timeline clip"],
  ]) {
    x = await ask("POST", "/api/projects/p360/renders360", bad);
    assert.deepEqual([x.status, x.data.error], [400, "invalid_request"], why);
  }

  // The detector and its runtime come from this app's address, fetched where
  // they are published at the pinned version with nothing of the request, and
  // refused unless their bytes are the pinned ones.
  x = await ask("GET", "/api/track360/other.onnx");
  assert.deepEqual([x.status, x.data.error], [404, "not_found"]);
  assert.equal(world.trackFetches, undefined, "an unknown name fetches nothing");
  x = await ask("GET", "/api/track360/rfdetr-nano-q4-eae21ce.onnx");
  assert.deepEqual([x.status, x.data.error], [502, "unavailable"]);
  world.trackFile = new Uint8Array([1, 2, 3]);
  x = await ask("GET", "/api/track360/ort-1.31.1/ort-wasm-simd-threaded.asyncify.wasm");
  assert.deepEqual([x.status, x.data.error], [502, "mismatch"], "other bytes than the pinned ones are refused");
  assert.deepEqual(world.trackFetches.map((f) => [f.url, Object.keys(f.headers).length]), [
    ["https://huggingface.co/onnx-community/rfdetr_nano-ONNX/resolve/eae21cee0687a91bcf9fa071605c48d7705d2d91/onnx/model_q4.onnx", 0],
    ["https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.asyncify.wasm", 0],
  ]);
  world.trackFile = undefined;

  // A 360 clip that names no render, aimed or not, is named rather than
  // exported as the camera's two lenses, however long it is.
  const unrendered = (clip) => ({ ...cut360({}), main: { elements: [cut360({}).main.elements[0], { id: "a", type: "video", src: "asset:alrv", ...clip }] } });
  for (const clip of [{ trimStart: 0, duration: 1800, view360: good.view }, { trimStart: 3, duration: 5 }]) {
    x = await ask("PUT", "/api/projects/v360", { edl: unrendered(clip) });
    assert.equal(x.status, 200, JSON.stringify(x.data));
    x = await ask("POST", "/api/projects/v360/export", { quality: "draft" });
    assert.deepEqual([x.status, x.data.error], [422, "render_360_not_ready"]);
    assert.match(x.data.detail, /^Clip 2 is from a 360 camera and isn't rendered yet\./);
  }

  // Thumbnails drawn flat ask for a smaller frame from the same origin.
  x = await ask("GET", "/api/assets/alrv/still?t=16&h=360");
  assert.equal(world.stills.at(-1), `https://stream.test/${uid}/thumbnails/thumbnail.jpg?time=16s&height=360`);
  x = await ask("GET", "/api/assets/alrv/still?t=16&h=5000");
  assert.equal(world.stills.at(-1), `https://stream.test/${uid}/thumbnails/thumbnail.jpg?time=16s&height=720`, "never larger than 720");

  // The frame to aim on comes from this app's origin, larger than a thumbnail.
  x = await ask("GET", "/api/assets/alrv/still?t=16");
  assert.deepEqual([x.status, x.type], [200, "image/jpeg"]);
  assert.equal(world.stills.at(-1), `https://stream.test/${uid}/thumbnails/thumbnail.jpg?time=16s&height=720`);

  // A clip's render no saved cut names is deleted a day after the sweep first
  // finds it so, with its video; named again before that, it stays.
  const sweep = async () => {
    const held = [];
    ctx.waitUntil = (q) => held.push(q);
    await ask("GET", "/api/assets");
    ctx.waitUntil = () => {};
    await Promise.all(held);
  };
  const madeUid = p.db.prepare("SELECT media_uid FROM assets WHERE id = ?").get(made).media_uid;
  const unused = () => p.db.prepare("SELECT unused_since FROM renders_360 WHERE id = ?").get(r360)?.unused_since;
  await sweep();
  assert.ok(unused() > 0, "the cut no longer names it: marked");
  x = await ask("PUT", "/api/projects/v360", { edl: cut360({ trimStart: 12, duration: 6 }) });
  await sweep();
  assert.equal(unused(), null, "named again (an undo): kept");
  x = await ask("PUT", "/api/projects/v360", { edl: unrendered({ trimStart: 3, duration: 5 }) });
  await sweep();
  p.db.prepare("UPDATE renders_360 SET unused_since = unused_since - 23 * 3600000 WHERE id = ?").run(r360);
  await sweep();
  assert.ok(p.db.prepare("SELECT 1 FROM assets WHERE id = ?").get(made), "within the day: kept");
  p.db.prepare("UPDATE renders_360 SET unused_since = unused_since - 2 * 3600000 WHERE id = ?").run(r360);
  world.refuseMediaDeletes = 1;
  await sweep();
  assert.ok(p.db.prepare("SELECT 1 FROM renders_360 WHERE id = ?").get(r360), "the media service refused: kept for the next sweep");
  await sweep();
  assert.deepEqual([p.db.prepare("SELECT 1 FROM renders_360 WHERE id = ?").get(r360), p.db.prepare("SELECT 1 FROM assets WHERE id = ?").get(made), world.media.get(madeUid).deleted],
    [undefined, undefined, true], "a day unnamed: the render and its video are deleted");
  assert.deepEqual((await ask("GET", `/api/projects/p360/renders360?ids=${r360}`)).data.items, [], "the editor finds it gone");

  // A project's clip renders go with it; a pick's render stays in the library.
  x = await ask("POST", "/api/projects/p360/renders360", { ...aim, asset_id: "alrv" });
  const last = x.data.id;
  for (let i = 0; i < 3; i++) await ask("GET", `/api/projects/p360/renders360?ids=${last}`);
  const lastAsset = p.db.prepare("SELECT asset_id FROM renders_360 WHERE id = ?").get(last).asset_id;
  const lastUid = p.db.prepare("SELECT media_uid FROM assets WHERE id = ?").get(lastAsset).media_uid;
  x = await ask("DELETE", "/api/projects/p360");
  assert.equal(x.status, 200, JSON.stringify(x.data));
  assert.deepEqual([p.db.prepare("SELECT 1 FROM assets WHERE id = ?").get(lastAsset), world.media.get(lastUid).deleted], [undefined, true], "the clip's render is deleted with its project");
  assert.ok((await listed("/api/assets")).includes(renderAsset), "the pick's render stays in the library");
  console.log("20 ok: a 360 preview's moment renders from its camera original and joins the library and the project once; it goes in the original's Drive folder once, a refusal says why without the link, and the folder isn't read back; refusals say why; the aiming frame is served same-origin; a timeline clip renders by its asset, and exports from its render in its place, or is named until it can; its render is in no library list, footage or Drive, comes with its video, is deleted a day after no saved cut names it or with its project; a clip keeps its own aim, the editor's alone, and one never rendered or aimed again since is named; a clip that follows someone sends the points of its moment, and one followed again or held still since is named; the follow detector comes from the app's address, at its pinned bytes only; a render whose video was deleted is gone with it");
}
