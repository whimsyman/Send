import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import worker from '../backend/index.js';

const alice = 'a'.repeat(64);
const bob = 'b'.repeat(64);
const admin = 'c'.repeat(64);
const accounts = new Map([
  [alice, { username: 'alice', admin: false }],
  [bob, { username: 'bob', admin: false }],
  [admin, { username: 'carol', admin: true }],
]);
const originalFetch = globalThis.fetch;
let lookups = 0;
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://ktxtutnhtgagjdiuooed.supabase.co/functions/v1/send-accounts');
  assert.equal(options.method, 'POST');
  const { action, token } = JSON.parse(options.body);
  assert.equal(action, 'me');
  lookups++;
  const account = accounts.get(token);
  return account
    ? Response.json(account)
    : Response.json({ error: 'Please sign in.' }, { status: 401 });
};
after(() => { globalThis.fetch = originalFetch; });

// Exercise the real Worker with Fetch requests and an isolated R2 stand-in.
class Bucket {
  objects = new Map();
  uploads = new Map();
  serial = 0;

  async list({ prefix, limit }) {
    const matches = [...this.objects.values()].filter(obj => obj.key.startsWith(prefix));
    return { objects: matches.slice(0, limit), truncated: matches.length > limit };
  }
  async head(key) { return this.objects.get(key) ?? null; }
  async get(key, { range } = {}) {
    const obj = this.objects.get(key);
    if (!obj) return null;
    const body = range ? obj.bytes.subarray(range.offset, range.offset + range.length) : obj.bytes;
    return { ...obj, body, json: async () => JSON.parse(obj.bytes.toString()) };
  }
  async put(key, data, { customMetadata, onlyIf } = {}) {
    if (onlyIf && onlyIf.etagMatches !== this.objects.get(key)?.etag) return null;
    const bytes = Buffer.from(data);
    const obj = { key, bytes, size: bytes.length, customMetadata, etag: String(++this.serial) };
    this.objects.set(key, obj);
    return obj;
  }
  async delete(keys) {
    for (const key of [keys].flat()) this.objects.delete(key);
  }
  async createMultipartUpload(key) {
    const uploadId = String(++this.serial);
    const parts = new Map();
    const upload = {
      key, uploadId,
      uploadPart: async (partNumber, body) => {
        const bytes = Buffer.from(await new Response(body).arrayBuffer());
        const etag = String(++this.serial);
        parts.set(partNumber, { bytes, etag });
        return { partNumber, etag };
      },
      complete: async ordered => {
        const chunks = ordered.map(({ partNumber, etag }) => {
          const part = parts.get(partNumber);
          assert.equal(part.etag, etag);
          return part.bytes;
        });
        this.uploads.delete(uploadId);
        return this.put(key, Buffer.concat(chunks));
      },
      abort: async () => { this.uploads.delete(uploadId); },
    };
    this.uploads.set(uploadId, upload);
    return upload;
  }
  resumeMultipartUpload(key, id) {
    const upload = this.uploads.get(id);
    if (!upload || upload.key !== key) throw new Error('NoSuchUpload');
    return upload;
  }
}

const origin = 'https://send.justloofy.dev';
const sample = { name: 'café #1.txt', size: 5, hours: 1 };

function setup() {
  const bucket = new Bucket();
  const env = { BUCKET: bucket };
  async function call(method, path, { data, token, headers = {}, status = 200 } = {}) {
    headers = new Headers({ origin, ...headers });
    if (token) headers.set('x-session', token);
    let body;
    if (data !== undefined) {
      const binary = method === 'PUT';
      body = binary ? data : JSON.stringify(data);
      headers.set('content-type', binary ? 'application/octet-stream' : 'application/json');
      headers.set('content-length', Buffer.byteLength(body));
    }
    const request = new Request('https://storage.test/v1/' + path, { method, headers, body });
    const pending = [];
    const response = await worker.fetch(request, env, { waitUntil: p => pending.push(p) });
    await Promise.all(pending);
    assert.ok([status].flat().includes(response.status),
      `${method} ${path} expected ${status}, got ${response.status}`);
    return response;
  }
  const begin = async (overrides, token = alice) => (await call('POST', 'new', {
    token, data: { ...sample, ...overrides },
  })).json();
  const finish = async ({ id }, token = alice) => {
    const part = await (await call('PUT', id + '/part/1', { token, data: 'hello' })).json();
    return (await call('POST', id + '/complete', { token, data: { parts: [part] } })).json();
  };
  return { bucket, call, begin, finish };
}

test('requires a valid sender session and answers browser preflight', async () => {
  const { call, begin, bucket } = setup();
  const preflight = await call('OPTIONS', 'new', { status: 204 });
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-session/i);
  await call('GET', 'files', { token: alice, headers: { origin: 'https://untrusted.test' }, status: 403 });
  for (const token of [undefined, 'd'.repeat(64)]) {
    await call('POST', 'new', { token, data: sample, status: 401 });
    await call('GET', 'files', { token, status: 401 });
  }
  assert.equal(bucket.uploads.size, 0);
  const result = await begin();
  assert.match(result.id, /^[a-f0-9]{24}$/);
  assert.deepEqual(Object.keys(result).sort(), ['id', 'partSize']);
  assert.equal(bucket.uploads.size, 1);
});

test('validates names, lifetimes and file sizes before reserving storage', async () => {
  const { call, begin, bucket } = setup();
  const badNames = ['', '  ', '..', 'a/b', 'a\\b', 'a\nb', 'x\u202ey', 'é'.repeat(128)];
  const max = 5 * 1024 ** 3;
  for (const fields of [...badNames.map(name => ({ name })), { hours: -1 },
    { size: 0 }, { size: 1.5 }, { size: max + 1 }]) {
    await call('POST', 'new', { token: alice, data: { ...sample, ...fields }, status: 400 });
  }
  assert.equal(bucket.objects.size, 0);
  assert.equal(bucket.uploads.size, 0);
  const { partSize } = await begin({ size: max });
  assert.ok(partSize > 0 && Math.ceil(max / partSize) <= 999);
});

test('protects unfinished files and checks parts without account lookups', async () => {
  const { begin, call, bucket } = setup();
  const { id } = await begin();
  await call('GET', id, { status: 404 });
  await call('GET', id + '/download', { status: 404 });
  const beforeParts = lookups;
  await call('PUT', id + '/part/1', { data: 'hello', status: 401 });
  await call('PUT', id + '/part/1', { data: 'hello', token: bob, status: 403 });
  await call('PUT', id + '/part/1', { data: 'too long', token: alice, status: 400 });
  await call('PUT', id + '/part/2', { data: '!', token: alice, status: 400 });
  await call('PUT', id + '/part/1', { data: 'hello', token: alice });
  assert.equal(lookups, beforeParts);
  await call('POST', id + '/complete', { token: bob, status: 403 });
  await call('DELETE', id, { token: bob, status: 403 });
  await call('POST', id + '/complete', { data: { parts: [] }, token: alice, status: 400 });
  await call('DELETE', id, { token: alice });
  assert.equal(bucket.uploads.size, 0);
  assert.equal(bucket.objects.size, 0);
});

test('combines out-of-order uploads, tolerates completion retries and honors byte ranges', async () => {
  const { call, begin, bucket } = setup();
  // The server advertises its actual part size on reservation.
  const probe = await begin();
  await call('DELETE', probe.id, { token: alice });
  const size = probe.partSize + 3;
  const { id } = await begin({ size });
  const last = await (await call('PUT', id + '/part/2', { data: 'end', token: alice })).json();
  const first = await (await call('PUT', id + '/part/1', { data: Buffer.alloc(size - 3, 65), token: alice })).json();
  await call('POST', id + '/complete', { data: { parts: [last, first] }, token: alice, status: 400 });
  const args = { data: { parts: [first, last] }, token: alice };
  const { expires } = await (await call('POST', id + '/complete', args)).json();
  assert.deepEqual(await (await call('POST', id + '/complete', args)).json(), { expires });
  assert.deepEqual(await (await call('GET', id)).json(), { name: sample.name, size, expires });
  assert.equal(bucket.uploads.size, 0);
  const url = id + '/download';
  const head = await call('HEAD', url);
  assert.equal(head.headers.get('content-length'), String(size));
  assert.equal(head.body, null);
  assert.match(head.headers.get('content-disposition'), /attachment;.*caf%C3%A9%20%231\.txt/);
  for (const [range, expected] of [['bytes=-3', 'end'], ['bytes=' + (size - 4) + '-', 'Aend'],
    ['bytes=0-2', 'AAA'], ['bytes=' + (size - 1) + '-' + size, 'd']]) {
    const res = await call('GET', url, { headers: { range }, status: 206 });
    assert.equal(res.headers.get('content-length'), String(expected.length));
    assert.equal(await res.text(), expected);
  }
  for (const range of ['bytes=9-0', 'bytes=' + size + '-', 'bytes=-0', 'bytes=1-2,3-4']) {
    const res = await call('GET', url, { headers: { range }, status: 416 });
    assert.equal(res.headers.get('content-range'), 'bytes */' + size);
  }
});

test('pending uploads count toward capacity until the sender cancels them', async () => {
  const { call, begin } = setup();
  const reservations = [];
  for (let i = 0; i < 5; i++) reservations.push(await begin({ size: 5 * 1024 ** 3 }));
  await call('POST', 'new', { token: alice, data: sample, status: 503 });
  await call('DELETE', reservations[0].id, { token: alice });
  await begin();
});

test('public downloads work until the sender revokes the file', async () => {
  const { call, begin, finish, bucket } = setup();
  const session = await begin();
  await finish(session);
  const path = session.id + '/download';
  const download = await call('GET', path);
  assert.equal(await download.text(), 'hello');
  assert.match(download.headers.get('cache-control'), /no-store/);
  await call('DELETE', session.id, { status: 401 });
  await call('DELETE', session.id, { token: bob, status: 403 });
  await call('DELETE', session.id, { token: alice });
  await call('GET', path, { status: 404 });
  assert.equal(bucket.objects.size, 0);
});

test('lists only personal files by default and allows explicit admin management', async () => {
  const { call, begin, finish } = setup();
  const files = [];
  for (const token of [alice, bob, admin]) {
    const { username } = accounts.get(token);
    const name = username + '.txt';
    const { id } = await begin({ name }, token);
    const { expires } = await finish({ id }, token);
    const own = { name, id, username, size: sample.size, expires };
    files.push(own);
    assert.deepEqual(await (await call('GET', 'files', { token })).json(), { files: [own] });
  }
  const denied = await call('GET', 'files?all=1', { token: alice, status: [403, 200] });
  if (denied.ok) assert.deepEqual(await denied.json(), { files: [files[0]] });
  const all = await (await call('GET', 'files?all=1', { token: admin })).json();
  assert.deepEqual(all.files.sort((a, b) => a.username.localeCompare(b.username)), files);
  await call('DELETE', files[0].id, { token: admin });
  await call('GET', files[0].id + '/download', { status: 404 });
  assert.deepEqual(await (await call('GET', 'files', { token: alice })).json(), { files: [] });
});

test('links expire immediately, and cleanup removes expired and abandoned uploads only', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const hour = 3_600_000;
  const { begin, finish, call, bucket } = setup();
  const expired = await begin();
  const valid = await begin({ hours: 72 });
  await begin(); // Abandoned before completion.
  now += 12345;
  assert.equal((await finish(expired)).expires, now + hour);
  await finish(valid);
  now += hour;
  await call('GET', expired.id, { status: 410 });
  await call('GET', expired.id + '/download', { status: 410 });
  assert.deepEqual(await (await call('POST', 'cleanup')).json(), { removed: 1 });
  assert.equal(bucket.uploads.size, 1);
  now += 24 * hour;
  assert.deepEqual(await (await call('POST', 'cleanup')).json(), { removed: 1 });
  assert.equal(bucket.uploads.size, 0);
  assert.equal(await (await call('GET', valid.id + '/download')).text(), 'hello');
});
