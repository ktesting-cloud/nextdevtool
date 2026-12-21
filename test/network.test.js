import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { parseSource } from '../dist/analyzer/sourceFacts.js';

const source = [
  "import axios from 'axios';",
  "import ky from 'ky';",
  'import WS from "ws";',
  "const required = require('axios');",
  'export async function load(endpoint, methodName) {',
  "  await fetch('/api/posts');",
  "  await fetch('/api/posts', { method: 'POST' });",
  "  await fetch(endpoint, { method: 'PUT' });",
  '  await fetch(`/api/${endpoint}`);',
  "  await fetch(new URL('https://example.com/from-url'));",
  "  await window.fetch('https://example.com/window');",
  "  await axios.get('https://example.com/users');",
  "  await axios.post('/api/comments', { text: 'hi' });",
  "  await axios({ url: '/api/drafts', method: 'patch' });",
  '  await axios(endpoint);',
  "  await ky.get('/api/ky');",
  "  required.get('/api/required');",
  "  const socket = new WebSocket('wss://example.com/live');",
  "  const nodeSocket = new WS('wss://example.com/node');",
  "  const events = new EventSource('/api/stream');",
  '  const xhr = new XMLHttpRequest();',
  "  xhr.open('DELETE', '/api/posts/1');",
  "  navigator.sendBeacon('/api/vitals');",
  "  new XMLHttpRequest().open('GET', '/api/now');",
  '  headers();',
  '}',
  '',
].join('\n');

function lineOf(needle) {
  const index = source.indexOf(needle);
  assert.ok(index >= 0, needle);
  return source.slice(0, index).split('\n').length;
}

function findCall(calls, predicate) {
  const call = calls.find(predicate);
  assert.ok(call, `missing call ${predicate}`);
  return call;
}

test('oxc scan records outbound call sites without inventing runtime logs', () => {
  const calls = parseSource('app/load.ts', source).outboundCalls;

  const getPosts = findCall(calls, (call) => call.library === 'fetch' && call.url === '/api/posts' && call.method === 'GET');
  assert.equal(getPosts.protocol, 'rest');
  assert.equal(getPosts.line, lineOf("await fetch('/api/posts');"));

  const postPosts = findCall(calls, (call) => call.library === 'fetch' && call.url === '/api/posts' && call.method === 'POST');
  assert.equal(postPosts.line, lineOf("await fetch('/api/posts', { method: 'POST' });"));

  const dynamicPut = findCall(calls, (call) => call.library === 'fetch' && call.url === null && call.method === 'PUT');
  assert.equal(dynamicPut.line, lineOf("await fetch(endpoint, { method: 'PUT' });"));

  const template = findCall(calls, (call) => call.library === 'fetch' && call.url === null && call.method === 'GET');
  assert.equal(template.line, lineOf('await fetch(`/api/${endpoint}`);'));
  assert.equal(JSON.stringify(calls).includes('/api/${'), false);

  assert.equal(
    findCall(calls, (call) => call.url === 'https://example.com/from-url').method,
    'GET',
  );
  assert.equal(findCall(calls, (call) => call.url === 'https://example.com/window').library, 'fetch');

  const users = findCall(calls, (call) => call.url === 'https://example.com/users');
  assert.equal(users.library, 'axios');
  assert.equal(users.method, 'GET');
  assert.equal(users.protocol, 'rest');

  assert.equal(findCall(calls, (call) => call.url === '/api/comments').method, 'POST');
  assert.equal(findCall(calls, (call) => call.url === '/api/drafts').method, 'PATCH');

  const dynamicAxios = findCall(calls, (call) => call.library === 'axios' && call.url === null && call.method === null);
  assert.equal(dynamicAxios.line, lineOf('await axios(endpoint);'));

  assert.deepEqual(findCall(calls, (call) => call.url === '/api/ky'), {
    ...findCall(calls, (call) => call.url === '/api/ky'),
    library: 'ky',
    method: 'GET',
    protocol: 'rest',
  });
  assert.equal(findCall(calls, (call) => call.url === '/api/required').library, 'axios');

  const socket = findCall(calls, (call) => call.url === 'wss://example.com/live');
  assert.equal(socket.protocol, 'websocket');
  assert.equal(socket.library, 'websocket');
  assert.equal(socket.method, null);
  assert.equal(findCall(calls, (call) => call.url === 'wss://example.com/node').library, 'websocket');

  const stream = findCall(calls, (call) => call.url === '/api/stream');
  assert.equal(stream.protocol, 'sse');
  assert.equal(stream.library, 'eventsource');
  assert.equal(stream.method, null);

  assert.equal(findCall(calls, (call) => call.url === '/api/posts/1').method, 'DELETE');
  assert.equal(findCall(calls, (call) => call.url === '/api/posts/1').library, 'xhr');
  assert.equal(findCall(calls, (call) => call.url === '/api/now').method, 'GET');
  assert.equal(findCall(calls, (call) => call.url === '/api/vitals').method, 'POST');
  assert.equal(findCall(calls, (call) => call.url === '/api/vitals').library, 'beacon');

  assert.equal(calls.some((call) => call.library === 'fetch' && call.url === null && call.method === null), false);
  assert.equal(calls.length, 18);
});

test('the project snapshot labels status and timing unavailable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-network-'));
  try {
    await mkdir(path.join(root, 'app'), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'network-fixture', dependencies: { next: '16.0.1' } }));
    await writeFile(
      path.join(root, 'app', 'page.tsx'),
      ["export default async function Page() {", "  await fetch('/api/posts');", "  const socket = new WebSocket('wss://example.com/live');", '  return null;', '}', ''].join('\n'),
    );

    const snapshot = await new ProjectIndex(root).coldScan();
    assert.equal(snapshot.network.runtime, 'unavailable');
    assert.equal(snapshot.network.calls.length, 2);

    const rest = snapshot.network.calls.find((call) => call.protocol === 'rest');
    const socket = snapshot.network.calls.find((call) => call.protocol === 'websocket');
    assert.ok(rest);
    assert.ok(socket);
    assert.equal(rest.file, 'app/page.tsx');
    assert.equal(rest.url, '/api/posts');
    assert.equal(rest.method, 'GET');
    assert.equal(rest.status, 'unavailable');
    assert.equal(rest.timing, 'unavailable');
    assert.equal(socket.url, 'wss://example.com/live');
    assert.equal(socket.method, null);
    assert.equal(socket.status, 'unavailable');
    assert.equal(socket.timing, 'unavailable');
    assert.equal(typeof rest.line, 'number');
    assert.ok(rest.line > 1);
    assert.doesNotMatch(JSON.stringify(snapshot.network), /"status":\s*[0-9]/);
    assert.doesNotMatch(JSON.stringify(snapshot.network), /"timing":\s*[0-9]/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
