import assert from 'node:assert/strict';
import test from 'node:test';
import { API, MAX_SIZE, downloadUrl, info, list, remove, upload } from '../docs/transfer.js';

const session = { id: '0123456789abcdef01234567', partSize: 4 };
const token = 'test-session';
const url = `${API}/v1/${session.id}`;
const expires = 1800000000000;
const file = new File(['abcdefghi'], 'hello.txt');

function mockServer(t, handler) {
  const calls = [];
  const original = globalThis.XMLHttpRequest;
  t.after(() => {
    if (original) globalThis.XMLHttpRequest = original;
    else delete globalThis.XMLHttpRequest;
  });
  globalThis.XMLHttpRequest = class {
    upload = {};
    headers = {};
    status = 0;
    open(method, address) {
      this.method = method;
      this.url = address;
    }
    setRequestHeader(key, value) { this.headers[key] = value; }
    send(body) {
      this.body = this.method === 'PUT' || !body ? body : JSON.parse(body);
      calls.push(this);
      queueMicrotask(() => { if (!this.done) handler(this); });
    }
    finish(event) {
      this.done = true;
      this[event]();
      this.onloadend();
    }
    abort() { this.finish('onabort'); }
    respond(response, status = 200) {
      this.response = response;
      this.status = status;
      this.finish('onload');
    }
  };
  return calls;
}

test('chunks a 5 GB file without buffering it and completes with ordered parts', async t => {
  assert.equal(MAX_SIZE, 5 * 1024 ** 3);
  const partSize = 12 * 1024 ** 2;
  const count = Math.ceil(MAX_SIZE / partSize);
  const large = {
    name: 'archive.zip', size: MAX_SIZE,
    slice(start, end) { return { start, size: end - start }; },
  };
  let active = 0;
  let peak = 0;
  const calls = mockServer(t, req => {
    if (req.method === 'PUT') {
      const partNumber = Number(req.url.split('/').at(-1));
      assert.equal(req.headers['X-Session'], token);
      assert.equal(req.headers['Content-Type'], 'application/octet-stream');
      assert.equal(req.body.start, (partNumber - 1) * partSize);
      assert.equal(req.body.size, Math.min(partSize, MAX_SIZE - req.body.start));
      peak = Math.max(++active, peak);
      req.upload.onprogress({ loaded: req.body.size / 2 });
      const finish = () => {
        active--;
        req.respond({ partNumber, etag: `etag-${partNumber}` });
      };
      if (partNumber === 1) setImmediate(finish);
      else queueMicrotask(finish);
    } else if (req.url.endsWith('/new')) req.respond({ ...session, partSize });
    else req.respond({ expires });
  });
  const progress = [];
  const result = await upload(large, { hours: 24, token, onProgress: n => progress.push(n) });
  assert.deepEqual(result, { id: session.id, expires });
  assert.deepEqual(calls[0].body, { name: large.name, size: MAX_SIZE, hours: 24 });
  assert.equal(calls[0].headers['X-Session'], token);
  assert.equal(calls[0].url, `${API}/v1/new`);
  assert.equal(calls.length, count + 2);
  assert.equal(peak, 3);
  assert.equal(calls.at(-1).url, `${url}/complete`);
  assert.equal(calls.at(-1).headers['X-Session'], token);
  assert.deepEqual(calls.at(-1).body.parts, Array.from({ length: count }, (_, i) => ({
    partNumber: i + 1, etag: `etag-${i + 1}`,
  })));
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.slice(0, -1).every((n, i) => n >= (progress[i - 1] ?? 0) && n < 1));
});

test('rejects empty, oversized and previously cancelled transfers before making requests', async t => {
  const calls = mockServer(t, () => assert.fail('unexpected request'));
  await assert.rejects(upload({ size: 0 }), /empty/);
  await assert.rejects(upload({ size: MAX_SIZE + 1 }), /5 GB/);
  await assert.rejects(upload(file, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('rejects expired sessions without retry or cleanup', async t => {
  const calls = mockServer(t, req => req.respond({ error: 'Session expired' }, 401));
  await assert.rejects(upload(file, { token }), { message: 'Session expired', status: 401 });
  assert.equal(calls.length, 1);
});

test('retries transient failures without double counting bytes', async t => {
  t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
  let tries = 0;
  const progress = [];
  mockServer(t, req => {
    if (req.url.endsWith('/new')) req.respond({ ...session, partSize: 10 });
    else if (req.method === 'PUT') {
      req.upload.onprogress({ loaded: 4 });
      if (++tries === 1) req.finish('onerror');
      else if (tries === 2) req.respond({ error: 'Busy' }, 503);
      else req.respond({ partNumber: 1, etag: 'part-1' });
    } else req.respond({ expires });
  });
  await upload(file, { token, onProgress: n => progress.push(n) });
  assert.equal(tries, 3);
  assert.deepEqual(progress, [4 / 9, 0.99, 1]);
});

test('stops retrying and discards the upload after repeated timeouts', async t => {
  t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
  const calls = mockServer(t, req => {
    if (req.url.endsWith('/new')) req.respond({ ...session, partSize: 10 });
    else if (req.method === 'PUT') req.finish('ontimeout');
    else req.respond(null, 204);
  });
  await assert.rejects(upload(file, { token }), /timed out/);
  assert.equal(calls.filter(req => req.method === 'PUT').length, 4);
  assert.equal(calls.at(-1).method, 'DELETE');
});

test('aborting cancels concurrent requests and cleans up once with the session token', async t => {
  const controller = new AbortController();
  const calls = mockServer(t, req => {
    if (req.method === 'POST') req.respond(session);
    else if (req.method === 'PUT') controller.abort();
    else req.respond(null, 204);
  });
  await assert.rejects(upload(file, { token, signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(calls.map(req => req.method), ['POST', 'PUT', 'PUT', 'PUT', 'DELETE']);
  assert.ok(calls.every(req => req.done));
  assert.equal(calls.at(-1).headers['X-Session'], token);
});

test('lists personal files by default and requests all files only in admin mode', async t => {
  const result = { files: [{ name: file.name, size: file.size, expires, id: session.id, username: 'mara' }] };
  const calls = mockServer(t, req => req.respond(result));
  assert.deepEqual(await list(token), result);
  assert.deepEqual(await list(token, true), result);
  assert.equal(calls[0].url, `${API}/v1/files`);
  assert.equal(calls[1].url, `${API}/v1/files?all=1`);
  for (const req of calls) {
    assert.equal(req.method, 'GET');
    assert.deepEqual(req.headers, { 'X-Session': token });
  }
});

test('retrieves public metadata without authentication and sends a session for removal', async t => {
  const metadata = { name: file.name, size: file.size, expires };
  const calls = mockServer(t, req => {
    if (req.method === 'GET') req.respond(metadata);
    else req.respond(null, 204);
  });
  assert.deepEqual(await info(session.id), metadata);
  assert.equal(downloadUrl(session.id), `${url}/download`);
  await remove(session.id, token);
  assert.equal(calls[0].url, url);
  assert.deepEqual(calls[0].headers, {});
  assert.equal(calls[1].headers['X-Session'], token);
  assert.equal(calls[1].url, url);
  assert.throws(() => downloadUrl('../x'), /Invalid/);
  assert.throws(() => downloadUrl(session.id + '0'), /Invalid/);
  assert.throws(() => downloadUrl('g'.repeat(24)), /Invalid/);
});
