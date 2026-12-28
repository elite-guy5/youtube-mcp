import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { request as httpRequest, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { AppAccess } from '../src/auth/app-access.js';
import { startHttpServer } from '../src/server/http-app.js';
import { allTools } from '../src/tool-configs.js';

const A = 'UC' + 'a'.repeat(22);
const VERIFIER = 'v'.repeat(50);
const CALLBACK = 'http://127.0.0.1:5999/callback';
let dir: string;
let file: string;
let server: Server;
let url: URL;
let saved: string[];
let signIn: (open: (url: string) => void, returnTo: string) => Promise<any>;
const channels = {
  list: async () => saved,
  getClient: async () => ({ getChannelInfo: async () => ({ snippet: { title: 'My <b>channel</b>' } }) }),
  authorize: (open: any, returnTo: any) => signIn(open, returnTo),
  revoke: async (id: string) => { saved = saved.filter(item => item !== id); }
} as any;

const start = async () => ({ server, url } = await startHttpServer({ port: 0, channels, apps: new AppAccess(file) }));
const stop = () => { server.closeAllConnections(); server.close(); };
before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'app-access-')); file = path.join(dir, 'token-apps.json'); });
beforeEach(async () => { await rm(file, { force: true }); saved = [A]; signIn = async () => assert.fail(); await start(); });
afterEach(stop);
after(() => rm(dir, { recursive: true, force: true }));

const send = (to: string, init: RequestInit = {}) => fetch(new URL(to, url), { redirect: 'manual', ...init });
const post = (to: string, form: Record<string, string> = {}) => send(to, { method: 'POST', body: new URLSearchParams(form) });
const register = (redirect = CALLBACK, name = 'Test app') => send('/register', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
});

/** Presses the app's sign-in button: returns the app's ID and the approval page's address. */
async function begin(name?: string) {
  const { client_id } = await (await register(CALLBACK, name)).json();
  const challenge = createHash('sha256').update(VERIFIER).digest('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id, code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: CALLBACK, state: 'STATE' });
  return { client_id, page: (await send(`/authorize?${query}`)).headers.get('location')! };
}
const exchange = (client_id: string, code: string, verifier = VERIFIER) =>
  post('/token', { grant_type: 'authorization_code', client_id, code, code_verifier: verifier, redirect_uri: CALLBACK });
async function connect() {
  const { client_id, page } = await begin();
  const back = new URL((await post(`${page}/allow`)).headers.get('location')!);
  assert.equal(back.searchParams.get('state'), 'STATE');
  return { client_id, ...await (await exchange(client_id, back.searchParams.get('code')!)).json() };
}
async function toolCount(token: string) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const { tools } = await client.listTools();
  await client.close();
  return tools.length;
}

test('without a sign-in the server refuses and says where to sign in', async () => {
  const refused = await send('/mcp', { method: 'POST' });
  assert.equal(refused.status, 401);
  const metadata = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate')!)![1];
  assert.deepEqual((await (await fetch(metadata)).json()).authorization_servers, [new URL('/', url).href]);
});

test('an approved app gets every tool, and stays signed in after a restart', async () => {
  const { client_id, access_token, refresh_token } = await connect();
  assert.equal(await toolCount(access_token), allTools.length);
  stop();
  await start();
  assert.equal(await toolCount(access_token), allTools.length);
  for (let i = 0; i < 2; i++) { // sessions that share one refresh token do not sign each other out
    const renewed = await (await post('/token', { grant_type: 'refresh_token', client_id, refresh_token })).json();
    assert.equal(await toolCount(renewed.access_token), allTools.length);
  }
});

test('saved sign-ins are private and hold no usable token', async () => {
  const { access_token, refresh_token } = await connect();
  const content = await readFile(file, 'utf8');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(!content.includes(access_token) && !content.includes(refresh_token));
  assert.equal((await send('/mcp', { method: 'POST', headers: { Authorization: `Bearer ${refresh_token}` } })).status, 401);
});

test('signing an app out ends all of its tokens', async () => {
  const { client_id, access_token, refresh_token } = await connect();
  assert.equal((await post('/revoke', { client_id, token: refresh_token })).status, 200);
  assert.equal((await send('/mcp', { method: 'POST', headers: { Authorization: `Bearer ${access_token}` } })).status, 401);
});

test('a sign-in code works once, for its own app, with the right verifier', async () => {
  const { client_id, page } = await begin();
  const other = await begin();
  const first = (await post(`${page}/allow`)).headers.get('location')!;
  assert.equal((await post(`${page}/allow`)).headers.get('location'), first); // a double click
  const code = new URL(first).searchParams.get('code')!;
  assert.equal((await exchange(other.client_id, code)).status, 400);
  assert.equal((await exchange(client_id, code, 'w'.repeat(50))).status, 400);
  assert.equal((await exchange(client_id, code)).status, 200);
  assert.equal((await exchange(client_id, code)).status, 400);
});

test('web pages cannot use the server or collect a sign-in', async () => {
  assert.equal((await register('https://evil.example/callback')).status, 400);
  assert.equal((await register('http://127.0.0.1.evil.example/callback')).status, 400);
  assert.equal((await send('/mcp', { method: 'POST', headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await post('/connect/guess/allow')).status, 404);
  const status = await new Promise(resolve => httpRequest(url, { method: 'POST', headers: { Host: 'evil.example' } }, res => resolve(res.statusCode)).end());
  assert.equal(status, 403);
});

test('the page names the app and channels as text, and cannot be framed', async () => {
  const { page } = await begin('<script>x</script>');
  const res = await send(page);
  const html = await res.text();
  assert.doesNotMatch(html, /<script|<b>/);
  assert.match(html, /My &#60;b&#62;channel/);
  assert.match(res.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
});

test('with no channel yet, the page signs in at Google first and then allows the app', async () => {
  saved = [];
  const { page } = await begin();
  assert.doesNotMatch(await (await send(page)).text(), /\/allow"/);
  assert.equal((await post(`${page}/allow`)).headers.get('location'), page);
  let returnTo = '';
  let finish = () => {};
  signIn = (open, back) => { returnTo = back; open('https://accounts.google.com/x'); return new Promise<void>(resolve => { finish = resolve; }); };
  assert.equal((await post(`${page}/channel`)).headers.get('location'), 'https://accounts.google.com/x');
  await send(page); // going back meanwhile does not hang
  const returned = send(returnTo);
  saved = [A];
  finish();
  assert.match(await (await returned).text(), /\/allow"/);
});

test('the channels page lists, adds, and disconnects channels', async () => {
  const own = (to: string) => send(to, { method: 'POST', headers: { Origin: url.origin } });
  const html = await (await send('/')).text();
  assert.match(html, /My &#60;b&#62;channel/);
  assert.match(html, /Connect another channel/);
  signIn = async (open, back) => { assert.equal(back, new URL('/?returned', url).href); open('https://accounts.google.com/x'); };
  assert.equal((await own('/channels')).headers.get('location'), 'https://accounts.google.com/x');
  assert.equal((await own(`/channels/${A}/disconnect`)).status, 303);
  assert.match(await (await send('/?returned')).text(), /None yet/);
});

test('other sites cannot change channels through the channels page', async () => {
  for (const Origin of ['https://evil.example', 'http://127.0.0.1:3000', 'null', undefined]) {
    const headers: Record<string, string> = Origin ? { Origin } : {};
    assert.equal((await send(`/channels/${A}/disconnect`, { method: 'POST', headers })).status, 403);
    assert.equal((await send('/channels', { method: 'POST', headers })).status, 403);
  }
  assert.deepEqual(saved, [A]);
});

test('a failed Google sign-in shows why, and cancelling tells the app', async () => {
  const { page } = await begin();
  signIn = async () => { throw new Error('credentials were not found'); };
  const back = (await post(`${page}/channel`)).headers.get('location')!;
  assert.match(await (await send(back)).text(), /credentials were not found/);
  assert.match((await post(`${page}/deny`)).headers.get('location')!, /error=access_denied&state=STATE/);
});
