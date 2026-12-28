import assert from 'node:assert/strict';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { google } from 'googleapis';
import { createUploadAuthManager } from '../src/auth/auth-manager.js';
import { allTools } from '../src/tool-configs.js';
import { errorResult, jobKey, JobTracker, textResult } from '../src/utils/jobs.js';
import { buildStatusUpdate, buildUploadResource, parseTags, selectUploads } from '../src/utils/transformers/uploads.js';
import { resumableUpload } from '../src/youtube/resumable-upload.js';
import { YouTubeClient } from '../src/youtube/youtube-client.js';

const CHANNEL = 'UC' + 'a'.repeat(22);
const OTHER = 'UC' + 'b'.repeat(22);
const FUTURE = '2099-01-01T10:00:00+05:30';
let dir: string;
const file = (name: string) => path.join(dir, name);

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'upload-tools-'));
  await writeFile(file('video.mp4'), 'VIDEO-BYTES');
  await writeFile(file('subs.srt'), 'SUBTITLE-BYTES');
  await writeFile(file('thumb.png'), 'THUMB-BYTES');
  await writeFile(file('big.png'), Buffer.alloc(2 * 1024 * 1024 + 1));
});
after(() => rm(dir, { recursive: true, force: true }));

async function readBody(data: any): Promise<any> {
  if (data && typeof data === 'object' && Symbol.asyncIterator in data) {
    const chunks: Buffer[] = [];
    for await (const chunk of data) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString();
  }
  if (Buffer.isBuffer(data)) return data.toString();
  return typeof data === 'string' && data.startsWith('{') ? JSON.parse(data) : data;
}

type Options = { channel?: string; status?: any; fail?: string[]; pages?: any[][]; noUploads?: boolean };
function fake(options: Options = {}) {
  const calls: { resource: string; method: string; params: any; body: any }[] = [];
  const auth = new google.auth.OAuth2();
  auth.request = (async ({ url, method = 'GET', params = {}, data }: any) => {
    const resource = new URL(url).pathname.replace(/^.*\/youtube\/v3\//, '');
    const body = await readBody(data);
    calls.push({ resource, method, params, body });
    if (options.fail?.includes(resource) && method !== 'GET') throw new Error(`${resource} broke`);
    if (resource === 'channels') {
      return { data: { items: [{
        id: options.channel ?? CHANNEL, snippet: { title: 'My Channel' }, statistics: {},
        contentDetails: { relatedPlaylists: { uploads: 'UU1' } }
      }] } };
    }
    if (resource === 'videos' && method === 'GET') return { data: { items: options.status ? [{ status: options.status }] : [] } };
    if (resource === 'videos' && method === 'POST') return { data: {}, headers: new Headers({ location: 'https://x.test/upload/youtube/v3/session' }) };
    if (resource === 'session') return { status: 200, data: { id: 'new1' }, headers: new Headers() };
    if (resource === 'playlistItems' && method === 'GET') {
      if (options.noUploads) throw Object.assign(new Error('playlist not found'), { code: 404 });
      const page = Number(params.pageToken ?? 0);
      const pages = options.pages ?? [[]];
      return { data: { items: pages[page], nextPageToken: page + 1 < pages.length ? String(page + 1) : undefined } };
    }
    return { data: {} };
  }) as any;
  const client = new YouTubeClient(auth);
  const run = (name: string, args: any) => {
    const tool = allTools.find(t => t.name === name);
    assert.ok(tool, `${name} is registered`);
    return tool.handler(tool.schema.parse(args), {
      authManager: null, clearYouTubeClientCache: () => {},
      getYouTubeClient: async () => { throw new Error('the analytics credential must not be used'); },
      getUploadClient: async () => client, listUploadChannels: async () => [CHANNEL]
    });
  };
  return { calls, run, writes: () => calls.filter(c => c.method !== 'GET') };
}
const current = { privacyStatus: 'unlisted', license: 'youtube', embeddable: true, publicStatsViewable: true, selfDeclaredMadeForKids: false, containsSyntheticMedia: true };
const target = { channel_id: CHANNEL, video_id: 'v1' };
const upload = () => ({ file_path: file('video.mp4'), channel_id: CHANNEL, title: 'T', description: 'D', tags: 'a, ,b ', category_id: '22' });
const schemaOf = (name: string) => allTools.find(t => t.name === name)!.schema;

test('tool names are unique', () => {
  assert.equal(new Set(allTools.map(t => t.name)).size, allTools.length);
});

test('tags are trimmed and empty ones dropped', () => {
  assert.deepEqual(parseTags(' a, ,b b ,'), ['a', 'b b']);
  assert.equal(schemaOf('upload_video').safeParse({ ...upload(), tags: ' , ' }).success, false);
});

test('status update keeps unspecified fields and omits an unset disclosure', () => {
  assert.deepEqual(buildStatusUpdate(current, { privacyStatus: 'private' }), {
    privacyStatus: 'private', license: 'youtube', embeddable: true, publicStatsViewable: true, selfDeclaredMadeForKids: false
  });
  assert.equal(buildStatusUpdate(current, { containsSyntheticMedia: false }).containsSyntheticMedia, false);
  assert.equal(buildStatusUpdate(current, { madeForKids: true }).selfDeclaredMadeForKids, true);
});

test('publish time forces private and is dropped at any other visibility', () => {
  const scheduled = buildStatusUpdate(current, { publishAt: FUTURE });
  assert.equal(scheduled.privacyStatus, 'private');
  assert.equal(scheduled.publishAt, FUTURE);
  assert.equal('publishAt' in buildStatusUpdate({ ...current, privacyStatus: 'private', publishAt: FUTURE }, { privacyStatus: 'public' }), false);
  assert.equal(buildStatusUpdate({ ...current, privacyStatus: 'private', publishAt: FUTURE }, { madeForKids: true }).publishAt, FUTURE);
  assert.throws(() => buildStatusUpdate({ ...current, privacyStatus: 'public' }, { publishAt: FUTURE }), /already public/);
  assert.throws(() => buildStatusUpdate(current, { publishAt: FUTURE, privacyStatus: 'public' }), /requires privacy_status private/);
});

test('upload metadata: a scheduled video is private; optional fields are omitted', () => {
  const base = { title: 'T', description: 'D', tags: ['a'], categoryId: '22', privacyStatus: 'public' as const, madeForKids: false };
  assert.deepEqual(buildUploadResource(base), {
    snippet: { title: 'T', description: 'D', tags: ['a'], categoryId: '22' },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false }
  });
  const full = buildUploadResource({ ...base, language: 'en', publishAt: FUTURE, containsSyntheticMedia: false });
  assert.deepEqual(full.status, { privacyStatus: 'private', selfDeclaredMadeForKids: false, publishAt: FUTURE, containsSyntheticMedia: false });
  assert.equal(full.snippet?.defaultAudioLanguage, 'en');
});

test('upload_video sends metadata then the file bytes, private by default', async () => {
  const api = fake();
  const result = await api.run('upload_video', upload());
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.equal(JSON.parse(result.content[0].text).id, 'new1');
  const [session, bytes] = api.writes();
  assert.deepEqual(session.body.status, { privacyStatus: 'private', selfDeclaredMadeForKids: false });
  assert.deepEqual(session.body.snippet.tags, ['a', 'b']);
  assert.equal(bytes.body, 'VIDEO-BYTES');
  assert.equal(api.writes().length, 2);
});

test('a failed upload is reported and not started again', async () => {
  const api = fake({ fail: ['videos'] });
  const result = await api.run('upload_video', upload());
  assert.equal(result.isError, true);
  assert.equal(api.writes().length, 1);
});

test('nothing is written for the wrong channel or a missing file', async () => {
  const wrong = fake({ channel: OTHER });
  assert.equal((await wrong.run('upload_video', upload())).isError, true);
  assert.equal((await wrong.run('update_video', { ...target, playlist_id: 'p' })).isError, true);
  assert.equal((await wrong.run('list_videos', { channel_id: CHANNEL })).isError, true);
  assert.equal(wrong.writes().length, 0);
  const missing = fake();
  assert.match((await missing.run('upload_video', { ...upload(), file_path: file('nope.mp4') })).content[0].text, /not found/);
  assert.equal(missing.calls.length, 0);
});

test('update_video sends every requested change', async () => {
  const api = fake({ status: current });
  const result = await api.run('update_video', {
    ...target, playlist_id: 'p1', subtitle_path: file('subs.srt'), subtitle_language: 'es',
    thumbnail_path: file('thumb.png'), privacy_status: 'public', made_for_kids: false
  });
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.deepEqual(JSON.parse(result.content[0].text).results, {
    playlist: 'success', subtitles: 'success', thumbnail: 'success', privacy_status: 'success', made_for_kids: 'success'
  });
  const [playlist, captions, thumbnail, status] = api.writes();
  assert.deepEqual(playlist.body.snippet, { playlistId: 'p1', resourceId: { kind: 'youtube#video', videoId: 'v1' } });
  assert.match(captions.body, /"language":"es"/);
  assert.match(captions.body, /SUBTITLE-BYTES/);
  assert.equal(thumbnail.params.videoId, 'v1');
  assert.equal(thumbnail.body, 'THUMB-BYTES');
  assert.equal(status.method, 'PUT');
  assert.equal(status.body.id, 'v1');
  assert.equal(status.body.status.privacyStatus, 'public');
});

test('update_video reports partial failure, and is an error only when everything failed', async () => {
  const partial = await fake({ fail: ['thumbnails/set'] }).run('update_video', { ...target, playlist_id: 'p', thumbnail_path: file('thumb.png') });
  assert.equal(partial.isError, undefined);
  assert.deepEqual(JSON.parse(partial.content[0].text).results, { playlist: 'success', thumbnail: 'failed' });
  assert.match(partial.content[0].text, /thumbnails\/set broke/);
  const total = fake({ fail: ['playlistItems'] });
  assert.equal((await total.run('update_video', { ...target, playlist_id: 'p' })).isError, true);
  assert.equal(total.writes().length, 1);
});

test('update_video checks everything before the first write', async () => {
  for (const [options, args] of [
    [{ status: { ...current, privacyStatus: 'public' } }, { playlist_id: 'p', publish_at: FUTURE }],
    [{}, { playlist_id: 'p', privacy_status: 'private' }],
    [{}, { playlist_id: 'p', thumbnail_path: file('big.png') }],
    [{}, { playlist_id: 'p', subtitle_path: dir }],
    [{}, {}]
  ] as [Options, any][]) {
    const api = fake(options);
    assert.equal((await api.run('update_video', { ...target, ...args })).isError, true);
    assert.equal(api.writes().length, 0);
  }
  for (const bad of [{ publish_at: 'tomorrow' }, { publish_at: '2020-01-01T00:00:00Z' }, { privacy_status: 'everyone' }, { channel_id: '../x' }]) {
    assert.equal(schemaOf('update_video').safeParse({ ...target, ...bad }).success, false);
  }
});

const item = (id: string, date: string, privacyStatus: string, title = id) =>
  ({ contentDetails: { videoId: id, videoPublishedAt: date }, snippet: { title, description: '' }, status: { privacyStatus } });

test('list_videos pages, filters, sorts, and refreshes after a change', async () => {
  const api = fake({ status: current, pages: [
    [item('a', '2026-01-01', 'public', 'Go Dawgs'), item('b', '2026-01-03', 'private')],
    [item('c', '2026-01-02', 'public')]
  ] });
  const list = async (args = {}) => JSON.parse((await api.run('list_videos', { channel_id: CHANNEL, ...args })).content[0].text);
  const pageReads = () => api.calls.filter(c => c.resource === 'playlistItems').length;
  assert.deepEqual((await list()).videos.map((v: any) => v.id), ['b', 'c', 'a']);
  assert.deepEqual((await list({ direction: 'asc', privacy_status: 'public' })).videos.map((v: any) => v.id), ['a', 'c']);
  assert.equal((await list({ query: 'dawgs' })).total_matched, 1);
  assert.deepEqual((await list({ max: 1, offset: 1 })).videos.map((v: any) => v.id), ['c']);
  assert.equal(pageReads(), 2, 'served from cache');
  await api.run('update_video', { ...target, privacy_status: 'private' });
  await list();
  assert.equal(pageReads(), 4, 'fetched again after a change');
});

test('a channel with no uploads lists nothing', async () => {
  const result = await fake({ noUploads: true }).run('list_videos', { channel_id: CHANNEL });
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.equal(JSON.parse(result.content[0].text).total_matched, 0);
});

test('equal dates sort by ID in both directions', () => {
  const videos = ['a', 'b'].map(id => ({ id, title: '', description: '', published_at: 'x', privacy_status: 'public', thumbnail_url: '' }));
  assert.deepEqual(selectUploads(videos, { direction: 'desc', max: 5, offset: 0 }).videos.map(v => v.id), ['b', 'a']);
});

test('channels lists authorized channels by name', async () => {
  assert.deepEqual(JSON.parse((await fake().run('channels', {})).content[0].text), [{ id: CHANNEL, title: 'My Channel' }]);
});

test('missing upload authorization names the command and opens no browser', async () => {
  await assert.rejects(createUploadAuthManager(OTHER).getAuthClient(), new RegExp(`authorize:uploads -- ${OTHER}`));
  assert.throws(() => createUploadAuthManager('../../x'), /Invalid channel ID/);
});

test('jobs: early return, no duplicate run, and the late result is kept', async () => {
  const tracker = new JobTracker();
  const options = { key: jobKey({ b: '2', a: '1' }), earlyReturnMs: 5, hardTimeoutMs: 5000 };
  assert.equal(options.key, jobKey({ a: '1', b: '2' }));
  let runs = 0;
  let finish = (_: any) => {};
  const work = () => { runs++; return new Promise<any>(resolve => { finish = resolve; }); };
  assert.equal(JSON.parse((await tracker.run(options, work)).content[0].text).job_key, options.key);
  assert.match((await tracker.run(options, work)).content[0].text, /running/);
  assert.equal(runs, 1);
  finish(textResult('done'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(tracker.get(options.key), { status: 'done', result: textResult('done') });
});

test('jobs: a late failure is stored, and the hard timeout aborts the work', async () => {
  const tracker = new JobTracker();
  const first = await tracker.run({ key: 'k', earlyReturnMs: 1, hardTimeoutMs: 20 }, signal =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))));
  assert.match(first.content[0].text, /running/);
  await new Promise(resolve => setTimeout(resolve, 60));
  const job = tracker.get('k');
  assert.ok(job?.status === 'done' && job.result.isError);
  assert.match(job.result.content[0].text, /time limit/);
  assert.deepEqual(await tracker.run({ key: 'x', earlyReturnMs: 1000, hardTimeoutMs: 1000 }, async () => { throw new Error('no'); }), errorResult('Error: no'));
});

test('check_job_status rejects an unknown key', async () => {
  assert.equal((await fake().run('check_job_status', { job_key: 'nope' })).isError, true);
});

// Real HTTP, so the client's handling of 308, headers, and dropped connections is exercised.
async function uploadTo(respond: (chunk: number, req: IncomingMessage, body: Buffer, stored: Buffer) =>
  { status?: number; drop?: boolean; store?: Buffer; data?: any }, signal?: AbortSignal) {
  let stored = Buffer.alloc(0);
  let sessions = 0;
  let puts = 0;
  const ranges: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === 'POST') {
      sessions++;
      res.setHeader('Location', `http://127.0.0.1:${(server.address() as AddressInfo).port}/session`);
      res.end('{}');
      return;
    }
    ranges.push(String(req.headers['content-range']));
    const action = respond(puts++, req, Buffer.concat(chunks), stored);
    if (action.store) stored = Buffer.concat([stored, action.store]);
    if (action.drop) { req.socket.destroy(); return; }
    res.statusCode = action.status ?? (stored.length === 11 ? 200 : 308);
    if (res.statusCode === 308 && stored.length > 0) res.setHeader('Range', `bytes=0-${stored.length - 1}`);
    res.setHeader('Content-Type', 'application/json');
    res.end(res.statusCode === 200 ? '{"id":"done"}' : '');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: 'test', expiry_date: Date.now() + 3_600_000 });
  const handle = await open(file('video.mp4'));
  try {
    const result = await resumableUpload({
      auth, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/start`, metadata: {}, file: handle,
      chunkBytes: 4, retryDelayMs: 1, signal
    }).then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
    return { ...result, stored: stored.toString(), ranges, sessions };
  } finally {
    await handle.close();
    server.closeAllConnections();
    server.close();
  }
}

test('resumable upload sends the file in chunks', async () => {
  const r = await uploadTo((_, __, body) => ({ store: body }));
  assert.equal(r.error, undefined);
  assert.equal(r.value.id, 'done');
  assert.equal(r.stored, 'VIDEO-BYTES');
  assert.deepEqual(r.ranges, ['bytes 0-3/11', 'bytes 4-7/11', 'bytes 8-10/11']);
});

test('resumable upload continues from what YouTube stored after a dropped connection', async () => {
  const r = await uploadTo((n, _, body) => n === 1 ? { store: body.subarray(0, 2), drop: true } : { store: body });
  assert.equal(r.error, undefined);
  assert.equal(r.stored, 'VIDEO-BYTES');
  assert.equal(r.sessions, 1);
  assert.equal(r.ranges[2], 'bytes */11');
  assert.equal(r.ranges[3], 'bytes 6-9/11');
});

test('a lost final response is recovered without uploading again', async () => {
  const r = await uploadTo((n, _, body) => ({ store: body, drop: n === 2 }));
  assert.equal(r.value?.id, 'done');
  assert.equal(r.sessions, 1);
  assert.equal(r.stored, 'VIDEO-BYTES');
});

test('resumable upload gives up on repeated errors, at once on a refusal, and when aborted', async () => {
  const flaky = await uploadTo(() => ({ status: 503 }));
  assert.ok(flaky.error);
  assert.equal(flaky.ranges.length, 5);
  const refused = await uploadTo(() => ({ status: 403 }));
  assert.ok(refused.error);
  assert.equal(refused.ranges.length, 1);
  const controller = new AbortController();
  const aborted = await uploadTo((_, __, body) => { controller.abort(); return { store: body }; }, controller.signal);
  assert.ok(aborted.error);
  assert.equal(aborted.ranges.length, 1);
});

test('subtitle and thumbnail bytes survive the real googleapis and HTTP stack', async () => {
  const seen: { url: string; body: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ url: String(req.url), body: Buffer.concat(chunks).toString() });
    res.setHeader('Content-Type', 'application/json');
    res.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: 'test', expiry_date: Date.now() + 3_600_000 });
  const request = auth.request.bind(auth);
  auth.request = ((options: any) => {
    const url = new URL(options.url);
    return request({ ...options, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${url.pathname}` });
  }) as any;
  try {
    const client = new YouTubeClient(auth);
    await client.addSubtitles('v1', file('subs.srt'), 'en');
    await client.setThumbnail('v1', file('thumb.png'));
  } finally {
    server.closeAllConnections();
    server.close();
  }
  assert.equal(seen.length, 2);
  assert.match(seen[0].url, /captions.*uploadType=multipart/);
  assert.match(seen[0].body, /"videoId":"v1"[\s\S]*SUBTITLE-BYTES/);
  assert.match(seen[1].url, /thumbnails\/set.*uploadType=media/);
  assert.equal(seen[1].body, 'THUMB-BYTES');
});
