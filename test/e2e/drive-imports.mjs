// Real Hono routes, SQLite, connection SDK, range/tus transport and signature
// verification. Only the external Drive/media/queue HTTP boundary is simulated.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { cameraFile, pictureRuns, stamps } from '../camera-file.mjs';
const app = (await import('./.server.mjs')).default;
const db = new DatabaseSync(':memory:');
db.exec(readFileSync('schema.sql', 'utf8'));
const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', key.publicKey);
const uid = 'a'.repeat(32), fileId = 'private_file_123456', total = 201 * 1024 * 1024;
let offset = 0, actions = 0, ready = false, queued = [], patches = [], calls = [];
// A camera's file served byte for byte; each upload of it, by uid, with what reached it.
let camera = null, camN = 0;
const cams = new Map();
// Media the app deleted, the next `refuseDeletes` refused; objects it deleted from its own storage.
const mediaDeleted = [], r2Deleted = [];
let refuseDeletes = 0;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const zero = new Uint8Array(1024 * 1024);
const bytes = n => new ReadableStream({ pull(c) { if (!n) return c.close(); const k = Math.min(n, zero.length); c.enqueue(zero.subarray(0, k)); n -= k; } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  calls.push([url.hostname, url.pathname, init.method ?? 'GET']);
  if (url.pathname === '/.well-known/jwks.json') return json({ keys: [{ ...jwk, kid: 'test' }] });
  if (url.hostname === 'queue.test') { queued.push(JSON.parse(init.body)); return json({ id: String(queued.length), status: 'pending', run_at: 'now' }); }
  if (url.hostname === 'svc.test' && init.method === 'DELETE' && url.pathname.startsWith('/media/')) {
    if (refuseDeletes > 0) { refuseDeletes--; return json({ error: 'busy', detail: 'try later' }, 503); }
    mediaDeleted.push(url.pathname.slice(7)); return new Response(null, { status: 204 });
  }
  if (url.hostname === 'svc.test' && url.pathname === '/media/uploads' && camera) {
    const id = 'c'.repeat(30) + String(++camN).padStart(2, '0');
    cams.set(id, { size: JSON.parse(init.body).size, offset: 0, data: [] });
    return json({ id, upload_url: 'https://upload.test/cam/' + id, expires_at: new Date(Date.now()+6*3600000).toISOString() });
  }
  const cam = url.hostname === 'svc.test' ? cams.get(url.pathname.slice(7)) : url.hostname === 'upload.test' ? cams.get(url.pathname.slice(5)) : null;
  if (cam && url.hostname === 'svc.test') { const done = cam.offset === cam.size; return json({ id: url.pathname.slice(7), ready: done, state: done ? 'ready' : 'pendingupload', duration: 8, width: 2880, height: 1440, error: null }); }
  if (cam) {
    if (init.method === 'HEAD') return new Response(null, { headers: { 'Upload-Offset': String(cam.offset), 'Upload-Length': String(cam.size) } });
    assert.equal(Number(new Headers(init.headers).get('Upload-Offset')), cam.offset);
    for await (const b of init.body) { cam.data.push(Uint8Array.from(b)); cam.offset += b.length; }
    return new Response(null, { status:204, headers:{ 'Upload-Offset':String(cam.offset) } });
  }
  if (url.hostname === 'svc.test' && url.pathname === '/media/uploads') return json({ id: uid, upload_url: 'https://upload.test/tus', expires_at: new Date(Date.now()+6*3600000).toISOString() });
  if (url.hostname === 'svc.test' && url.pathname === '/media/' + uid) return json({ id: uid, ready, state: ready ? 'ready' : 'pendingupload', duration: 1506, width: 1920, height: 1080, error: null });
  if (url.hostname === 'piece.test') {
    const [a,b] = url.pathname.slice(1).split('-').map(Number);
    return new Response(camera ? camera.slice(a, b+1) : bytes(b-a+1), { headers: { 'Content-Type':'video/mp4' } });
  }
  if (url.hostname === 'upload.test' && init.method === 'HEAD') return new Response(null, { headers: { 'Upload-Offset': String(offset), 'Upload-Length': String(total) } });
  if (url.hostname === 'upload.test' && init.method === 'PATCH') {
    assert.equal(Number(new Headers(init.headers).get('Upload-Offset')), offset);
    let received = 0; for await (const b of init.body) received += b.length;
    patches.push(received); offset += received; ready = offset === total;
    return new Response(null, { status:204, headers:{ 'Upload-Offset':String(offset) } });
  }
  throw new Error('Unexpected fetch: ' + url.hostname + url.pathname);
};
let driveName = 'Private talk.mp4';
const env = {
  CLAWNIFY_ORG_ID:'org', CLAWNIFY_TOKEN:'test', CLAWNIFY_QUEUE_URL:'https://queue.test/queue', SERVICES_URL:'https://svc.test', UPLOADS:{ delete: async k => { r2Deleted.push(k); } },
  STORAGE:{ async query(sql, params=[]) {
    const st = db.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql)) return { rows: st.all(...params) };
    const r = st.run(...params); return { rows:[], meta:{ changes:Number(r.changes), last_row_id:Number(r.lastInsertRowid) } };
  } },
  CREDENTIALS:{
    getToken:async()=>null, listConnected:async()=>['googledrive'], listConnections:async()=>[{ service:'googledrive', account:'acct', isDefault:true }],
    executeTool:async()=>{ actions++; throw new Error('Whole-file action must never run'); },
    proxyRequest:async(service,org,req,opts)=>{
      assert.equal(service,'googledrive'); assert.equal(org,'org');
      const p = n => req.parameters?.find(p=>p.name===n)?.value;
      if (p('alt') === 'media') {
        assert.equal(opts.account,'acct');
        const [,a,b] = /^bytes=(\d+)-(\d+)$/.exec(p('Range'));
        return { successful:true, data:null, status:206, headers:{ 'content-range':`bytes ${a}-${b}/${camera?.length ?? total}` }, file:{ url:`https://piece.test/${a}-${b}`, contentType:'video/mp4', size:Number(b)-Number(a)+1, expiresAt:null } };
      }
      return { successful:true, status:200, data:{ name:driveName, mimeType:'video/mp4', size:String(camera?.length ?? total), version:'16', capabilities:{canDownload:true}, videoMediaMetadata:{durationMillis:'1506000'}, parents:['outside_folder'] } };
    },
  },
};
const request = async(path, method='GET', body, headers={}) => {
  const waits=[];
  const res=await app.fetch(new Request('https://video.apps.clawnify.com'+path, { method, headers:{'Content-Type':'application/json',...headers}, ...(body===undefined?{}:{body:JSON.stringify(body)}) }),env,{ waitUntil:p=>waits.push(p) });
  await Promise.all(waits); return {status:res.status,body:await res.json()};
};
const callback = async id => {
  const body={import_id:id}; const ts=String(Math.floor(Date.now()/1000));
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'}, key.privateKey,new TextEncoder().encode(ts+'.'+JSON.stringify(body)));
  db.prepare('UPDATE drive_imports SET next_step_at=0 WHERE id=?').run(id);
  return request('/api/drive/imports/step','POST',body,{'X-Queue-Signature':Buffer.from(sig).toString('base64'),'X-Queue-Timestamp':ts,'X-Queue-Key-Id':'test'});
};
assert.equal((await request('/api/drive/imports/step','POST',{import_id:'anything'})).status,401);
const start=await request('/api/drive/import','POST',{fileId}); assert.equal(start.status,202);
const id=start.body.import.id; assert.equal(start.body.import.state,'queued');
assert.equal((await request('/api/drive/import','POST',{fileId})).body.import.id,id);
assert.equal((await callback(id)).status,200); assert.equal(offset,200*1024*1024);
assert.equal((await request('/api/assets/media','POST',{uid})).status,409);
assert.equal((await request('/api/assets/uploads/'+uid,'DELETE')).status,409);
db.prepare("UPDATE media_uploads SET created_at='2020-01-01 00:00:00'").run();
ready=true;
assert.deepEqual((await request('/api/assets')).body,[]); // browser sweep must not promote an unfinished import
ready=false;
assert.equal((await callback(id)).status,200); assert.equal(offset,total);
assert.equal((await request('/api/drive/imports/'+id)).body.state,'processing');
assert.equal((await callback(id)).status,200);
assert.equal((await request('/api/drive/imports/'+id)).body.state,'ready');
assert.equal((await callback(id)).status,200);
const library=(await request('/api/assets')).body; assert.equal(library.length,1); assert.equal(library[0].size,total); assert.equal(library[0].duration,1506);
assert.deepEqual(patches,[200*1024*1024,1024*1024]); assert.equal(actions,0);
assert.ok(!JSON.stringify((await request('/api/drive/imports')).body).includes('upload.test'));
assert.equal(db.prepare('SELECT count(*) n FROM media_uploads').get().n,0);
// Insta360 previews whose picture runs behind their sound.
const late = cameraFile({ frames: 200, stampsMs: stamps(205, 10), soundS: 7.8, footage: 3_000_000 });
/** The upload `uid` holds the corrected file: the footage as it is in Drive, then the new index. */
const corrected = (uid) => {
  const { size, data } = cams.get(uid);
  const got = Buffer.concat(data);
  assert.ok(size < late.bytes.length, 'the corrected file, without the trailer');
  assert.equal(got.length, size);
  assert.ok(got.subarray(0, late.keep).equals(Buffer.from(late.bytes.subarray(0, late.keep))), 'the footage as it is in Drive');
  const index = got.subarray(late.keep);
  assert.equal(index.readUInt32BE(0), index.length); assert.equal(index.subarray(4, 8).toString(), 'moov');
  assert.deepEqual(pictureRuns(index), [[4, 100], [10, 50], [186, 100]]);
};
const settle = async (jobId) => {
  for (let i = 0; i < 6 && (await request('/api/drive/imports/'+jobId)).body.state !== 'ready'; i++) assert.equal((await callback(jobId)).status,200);
  assert.equal((await request('/api/drive/imports/'+jobId)).body.state,'ready');
};

// One imported now comes into the library with its index put right.
camera = late.bytes; driveName = 'LRV_20261202_170726_01_011.lrv';
const lrv = (await request('/api/drive/import','POST',{fileId:'private_lrv_123456'})).body.import.id;
await settle(lrv);
const lrvAsset = (await request('/api/assets')).body.find(a => a.name === driveName);
corrected(lrvAsset.media_uid);
assert.equal(lrvAsset.duration, 8, "the media service's length, not Drive's of the file as the camera wrote it");

// One imported before that is put right in place: its file comes in again from
// Drive under the same library video, which keeps its id, so timelines still
// find it. What was made from the old file goes; the old file is deleted, by
// the library's sweep when the media service refuses at first.
driveName = 'LRV_20261202_170726_01_012.lrv';
db.prepare(`INSERT INTO assets (id, key, name, content_type, size, media_uid, proxy_key, service_key, service_key_expires_at, transcript)
  VALUES ('old_lrv', 'media/old_uid', ?, 'video/mp4', 1, 'old_uid', 'proxies/old.mp4', 'staged/old', '2099-01-01', 'kept')`).run(driveName);
db.prepare("INSERT INTO project_footage (project_id, drive_file_id, name, status, asset_id) VALUES ('p1', 'private_lrv_old_12', ?, 'ready', 'old_lrv')").run(driveName);
const libraryBefore = (await request('/api/assets')).body.length;
refuseDeletes = 1;
const again = await request('/api/assets/old_lrv/reimport','POST');
assert.equal(again.status, 202, JSON.stringify(again.body));
assert.equal((await request('/api/assets/old_lrv/reimport','POST')).body.import.id, again.body.import.id, 'asked twice, one import');
await settle(again.body.import.id);
const swapped = db.prepare("SELECT * FROM assets WHERE id = 'old_lrv'").get();
assert.notEqual(swapped.media_uid, 'old_uid');
assert.equal(swapped.key, 'media/' + swapped.media_uid);
corrected(swapped.media_uid);
assert.equal(swapped.duration, 8, "the media service's length of the new file");
assert.deepEqual([swapped.proxy_key, swapped.service_key, swapped.service_key_expires_at, swapped.transcript], [null, null, null, 'kept'], 'made again from the new file, its transcript kept');
assert.ok(r2Deleted.includes('proxies/old.mp4'), 'the old analysis copy is deleted');
assert.equal((await request('/api/drive/imports/'+again.body.import.id)).body.asset_id, 'old_lrv');
assert.ok(!mediaDeleted.includes('old_uid'), 'the media service refused the old file at first');
assert.equal((await request('/api/assets')).body.length, libraryBefore, 'no new library video');
assert.ok(mediaDeleted.includes('old_uid'), "then the library's sweep deleted it");
assert.equal(db.prepare('SELECT replaced_uid FROM drive_imports WHERE id = ?').get(again.body.import.id).replaced_uid, null);
assert.ok(!mediaDeleted.includes(swapped.media_uid), 'and never the new one');

// Deleted from the library while its file comes in again: the new file is
// deleted, never put in its place, and no library video appears.
driveName = 'LRV_20261202_170726_01_013.lrv';
db.prepare("INSERT INTO assets (id, key, name, content_type, size, media_uid) VALUES ('gone_lrv', 'media/gone_uid', ?, 'video/mp4', 1, 'gone_uid')").run(driveName);
db.prepare("INSERT INTO project_footage (project_id, drive_file_id, name, status, asset_id) VALUES ('p1', 'private_lrv_old_13', ?, 'ready', 'gone_lrv')").run(driveName);
const doomed = (await request('/api/assets/gone_lrv/reimport','POST')).body.import.id;
assert.equal((await callback(doomed)).status, 200);
const doomedUid = db.prepare('SELECT upload_uid FROM drive_imports WHERE id = ?').get(doomed).upload_uid;
db.prepare("DELETE FROM assets WHERE id = 'gone_lrv'").run();
for (let i = 0; i < 4; i++) await callback(doomed);
const gone = (await request('/api/drive/imports/'+doomed)).body;
assert.deepEqual([gone.state, gone.error?.code], ['failed', 'video_removed']);
assert.ok(mediaDeleted.includes(doomedUid), 'its new file is deleted');
assert.ok(!db.prepare('SELECT 1 FROM assets WHERE media_uid = ?').get(doomedUid), 'and is no library video');

// A video that didn't come from Drive has nothing to import again.
db.prepare("INSERT INTO assets (id, key, name, content_type, size, media_uid) VALUES ('uploaded', 'media/up_uid', 'Upload.mp4', 'video/mp4', 1, 'up_uid')").run();
const none = await request('/api/assets/uploaded/reimport','POST');
assert.deepEqual([none.status, none.body.error], [422, 'not_from_drive']);
camera = null;
// An Insta360 camera file is refused before any import starts, saying what to do.
driveName = 'VID_0001_00_001.insv';
const cam = await request('/api/drive/import','POST',{fileId}); assert.equal(cam.status,422); assert.equal(cam.body.error,'camera_original'); assert.match(cam.body.detail,/^an Insta360 camera file/);
driveName = 'Private talk.mp4';
db.prepare('INSERT INTO app_settings(key,value) VALUES (?,?)').run('drive_folder',JSON.stringify({id:'limited_folder_123',name:'Only this folder'}));
assert.equal((await request('/api/drive/import','POST',{fileId})).status,403);
console.log('Drive import integration passed: signed callbacks, private ranges, two real streamed pieces, duplicate delivery, folder guard, sweep exclusion, one complete library asset, a camera preview with its index put right, and one put right in place.');
