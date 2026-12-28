import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { inspect } from 'node:util';
import { ChannelAccess } from '../src/auth/channel-access.js';
import { SCOPES, signIn } from '../src/auth/sign-in.js';
import { allTools } from '../src/tool-configs.js';

const A = 'UC' + 'a'.repeat(22);
const B = 'UC' + 'b'.repeat(22);
let dir: string;
let tokenUri: string;
let requests: URLSearchParams[] = [];
let answer: { status: number; body: object };
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(new URLSearchParams(body));
  res.statusCode = answer.status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(answer.body));
});
const keys = () => ({ client_id: 'id', client_secret: 'CLIENT-SECRET', token_uri: tokenUri, redirect_uris: ['http://localhost'] }) as any;

before(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  tokenUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`;
});
beforeEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = await mkdtemp(path.join(tmpdir(), 'channel-access-'));
  await writeFile(path.join(dir, 'credentials.json'), JSON.stringify({ installed: keys() }));
  requests = [];
  answer = { status: 200, body: { access_token: 'access', expires_in: 3600, refresh_token: 'refresh', scope: SCOPES.join(' ') } };
});
after(async () => { server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); });

test('one channel is the default; several need an ID; none names the tool', async () => {
  const access = new ChannelAccess(dir);
  await assert.rejects(access.getClient(), /authorize_channel/);
  await access.save(A, 'token-a');
  assert.equal(await access.resolve(), A);
  await access.save(B, 'token-b');
  assert.deepEqual(await access.list(), [A, B]);
  await assert.rejects(access.getClient(), new RegExp(`channelId is required: ${A}, ${B}`));
  assert.equal(await access.resolve(B), B);
});

test('each channel uses its own sign-in, refreshed once and cached', async () => {
  const access = new ChannelAccess(dir);
  await access.save(A, 'token-a');
  await access.save(B, 'token-b');
  const a = await access.getClient(A);
  const b = await access.getClient(B);
  assert.notEqual(a, b);
  assert.equal(await access.getClient(A), a);
  assert.deepEqual(requests.map(r => r.get('refresh_token')), ['token-a', 'token-b']);
});

test('signing in again or removing a channel takes effect without a restart', async () => {
  const access = new ChannelAccess(dir);
  await access.save(A, 'old');
  const first = await access.getClient(A);
  await access.save(A, 'new');
  assert.notEqual(await access.getClient(A), first);
  assert.equal(requests.at(-1)?.get('refresh_token'), 'new');
  await unlink(path.join(dir, `token-${A}.json`));
  await assert.rejects(access.getClient(A), /not authorized/);
});

test('sign-ins are private files; older token files and bad IDs are ignored', async () => {
  const access = new ChannelAccess(dir);
  for (const old of ['token.json', 'token-comments.json', `token-uploads-${A}.json`]) await writeFile(path.join(dir, old), '{}');
  assert.deepEqual(await access.list(), []);
  await access.save(A, 'x');
  assert.equal((await stat(path.join(dir, `token-${A}.json`))).mode & 0o777, 0o600);
  await assert.rejects(access.getClient('../../x'), /Invalid channel ID/);
});

test('a rejected sign-in names the tool and leaks no secret', async () => {
  const access = new ChannelAccess(dir);
  await access.save(A, 'SECRET-REFRESH-TOKEN');
  answer = { status: 400, body: { error: 'invalid_grant' } };
  const error = await access.getClient(A).then(() => assert.fail(), e => e);
  assert.match(error.message, /authorize_channel/);
  assert.doesNotMatch(inspect(error, { depth: null }), /SECRET/);
});

/** Plays the browser: follows the sign-in URL straight back to the local server. */
async function approve(url: string, change: (q: URLSearchParams) => void = () => {}) {
  const sent = new URL(url).searchParams;
  const back = new URL(sent.get('redirect_uri')!);
  back.searchParams.set('code', 'CODE');
  back.searchParams.set('state', sent.get('state')!);
  change(back.searchParams);
  return (await fetch(back)).status;
}

test('sign-in asks for everything once and exchanges the code', async () => {
  let sent: URLSearchParams | undefined;
  const client = await signIn(keys(), { isDesktop: true, open: url => { sent = new URL(url).searchParams; void approve(url); } });
  assert.equal(client.credentials.refresh_token, 'refresh');
  assert.equal(sent?.get('scope'), SCOPES.join(' '));
  assert.match(sent!.get('prompt')!, /select_account/);
  assert.equal(sent?.get('access_type'), 'offline');
  assert.equal(requests[0].get('code'), 'CODE');
  assert.equal(requests[0].get('redirect_uri'), sent?.get('redirect_uri'));
  assert.ok(requests[0].get('code_verifier'));
});

test('sign-in ignores a forged response and still accepts the real one', async () => {
  let forged: number | undefined;
  await signIn(keys(), { isDesktop: true, open: async url => {
    forged = await approve(url, q => q.set('state', 'wrong'));
    await approve(url);
  } });
  assert.equal(forged, 400);
  assert.equal(requests.length, 1);
});

test('sign-in fails when cancelled, only partly approved, or timed out', async () => {
  await assert.rejects(signIn(keys(), { isDesktop: true, open: url => void approve(url, q => q.delete('code')) }), /cancelled/);
  answer.body = { ...answer.body, scope: SCOPES[0] };
  await assert.rejects(signIn(keys(), { isDesktop: true, open: url => void approve(url) }), /Not every YouTube permission/);
  await assert.rejects(signIn(keys(), { isDesktop: true, timeoutMs: 20, open: () => {} }), /timed out/);
  await assert.rejects(signIn({ ...keys(), redirect_uris: ['https://example.com/cb'] }, { isDesktop: false, open: () => {} }), /redirect URI/);
});

test('sign-in can send the browser back to a page', async () => {
  let landed: string | null = null;
  await signIn(keys(), { isDesktop: true, returnTo: 'http://127.0.0.1:9/connect', open: async url => {
    const sent = new URL(url).searchParams;
    landed = (await fetch(`${sent.get('redirect_uri')}/?code=CODE&state=${sent.get('state')}`, { redirect: 'manual' })).headers.get('location');
  } });
  assert.equal(landed, 'http://127.0.0.1:9/connect');
});

test('a stopped sign-in ends at once, and a newer one replaces one still waiting', async () => {
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(signIn(keys(), { isDesktop: true, open: () => assert.fail(), signal: stopped.signal }), /stopped/);
  const access = new ChannelAccess(dir);
  let opened = () => {};
  const waiting = new Promise<void>(resolve => { opened = resolve; });
  const first = assert.rejects(access.authorize(opened), /stopped/);
  await waiting;
  await assert.rejects(access.authorize(url => void approve(url, q => q.delete('code'))), /cancelled/);
  await first;
});

test('authorize_channel reports the channel, or why the sign-in failed', async () => {
  const tool = allTools.find(t => t.name === 'authorize_channel')!;
  const run = (authorize: () => Promise<{ id: string; title: string }>) =>
    tool.handler({}, { channels: { list: async () => [], revoke: async () => {}, authorize }, getYouTubeClient: async () => assert.fail() });
  assert.match((await run(async () => ({ id: A, title: 'My channel' }))).content[0].text, new RegExp(`My channel \\(${A}\\)`));
  const failed = await run(async () => { throw new Error('Sign-in was cancelled.'); });
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /cancelled/);
});

test('a sign-in still waiting gives the link and a job to check', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const PATH = process.env.PATH;
  process.env.PATH = ''; // so no browser really opens
  t.after(() => { process.env.PATH = PATH; });
  const tool = (name: string) => allTools.find(item => item.name === name)!;
  let finish: (channel: { id: string; title: string }) => void = () => {};
  const authorize = (open: (url: string) => void) => {
    open('https://accounts.google.com/link');
    return new Promise<{ id: string; title: string }>(resolve => { finish = resolve; });
  };
  const context = { channels: { list: async () => [], revoke: async () => {}, authorize }, getYouTubeClient: async () => assert.fail() };
  const call = tool('authorize_channel').handler({}, context);
  t.mock.timers.tick(30_000);
  const waiting = JSON.parse((await call).content[0].text);
  assert.match(waiting.message, /accounts\.google\.com\/link/);
  finish({ id: A, title: 'My channel' });
  await new Promise(setImmediate);
  assert.match((await tool('check_job_status').handler({ job_key: waiting.job_key }, context)).content[0].text, /Authorized My channel/);
});

test('analytics tools take an optional channelId and sign in as that channel', async () => {
  const seen: any[] = [];
  const context = {
    channels: { list: async () => [A, B], revoke: async () => {}, authorize: async () => assert.fail('no sign-in expected') },
    getYouTubeClient: async (id?: string) => { seen.push(id); throw new Error('stop'); }
  };
  const run = (name: string, args: object) => {
    const tool = allTools.find(t => t.name === name)!;
    return tool.handler(tool.schema.parse(args), context);
  };
  await run('get_channel_info', { channelId: B });
  await run('get_channel_info', {});
  await run('get_public_channel_videos', { channel: A });
  assert.deepEqual(seen, [B, undefined, A]);
});
