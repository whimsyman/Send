export const API = 'https://justloofy-send-files.playfulminnow2.chatgpt.site';
export const MAX_SIZE = 5 * 1024 ** 3;

function fileUrl(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{24}$/i.test(id)) throw new Error('Invalid file link.');
  return `${API}/v1/${id}`;
}

function request(method, url, { body, token, signal, onBytes } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const fail = (message) => reject(Object.assign(new Error(message), { status: xhr.status }));
    if (onBytes) xhr.upload.onprogress = event => onBytes(event.loaded);
    xhr.open(method, url);
    xhr.responseType = 'json';
    xhr.timeout = onBytes ? 600_000 : 30_000;
    if (token) xhr.setRequestHeader('X-Session', token);
    if (body) xhr.setRequestHeader('Content-Type', onBytes ? 'application/octet-stream' : 'application/json');
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        fail(xhr.response?.error || `Transfer failed (HTTP ${xhr.status}).`);
      } else if (!xhr.response && xhr.status !== 204) {
        fail('The server sent an unexpected response. Please try again.');
      } else {
        resolve(xhr.response);
      }
    };
    xhr.onerror = () => fail('Connection lost. Check your internet and try again.');
    xhr.ontimeout = () => fail('The request timed out. Please try again.');
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    xhr.send(onBytes ? body : JSON.stringify(body));
  });
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

// Only replay requests whose effects are idempotent. A second /new would reserve a second file.
async function retry(operation, signal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const transient = [0, 408, 429].includes(error.status) || error.status >= 500;
      if (!transient || attempt >= 3 || signal.aborted) throw error;
      await wait(500 * 2 ** attempt + Math.random() * 250, signal);
    }
  }
}

export const info = id => request('GET', fileUrl(id));
export const list = (token, admin = false) => request('GET', `${API}/v1/files${admin ? '?all=1' : ''}`, { token });
export const remove = (id, token) => request('DELETE', fileUrl(id), { token });
export const downloadUrl = id => `${fileUrl(id)}/download`;

export async function upload(file, { hours, token, signal, onProgress = () => {} } = {}) {
  if (!file.size) throw new Error('Choose a file that isn’t empty.');
  if (file.size > MAX_SIZE) throw new Error('Choose a file up to 5 GB.');
  const { id, partSize } = await request('POST', `${API}/v1/new`, {
    token, signal, body: { name: file.name, size: file.size, hours },
  });
  const url = fileUrl(id);
  const controller = new AbortController();
  const stop = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', stop, { once: true });
  const options = { signal: controller.signal, token };

  try {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(partSize) || partSize < 1) throw new Error('Invalid upload size.');
    const parts = new Array(Math.ceil(file.size / partSize));
    let next = 0;
    let sent = 0;
    async function worker() {
      while (next < parts.length) {
        const index = next++;
        const start = index * partSize;
        const body = file.slice(start, Math.min(start + partSize, file.size));
        let counted = 0;
        function onBytes(loaded) {
          // A retry starts at byte zero. Count each byte once and reserve 100% for confirmation.
          if (loaded <= counted || options.signal.aborted) return;
          sent += loaded - counted;
          counted = loaded;
          onProgress(Math.min(0.99, sent / file.size));
        }
        parts[index] = await retry(() => request('PUT', `${url}/part/${index + 1}`, {
          ...options, body, onBytes,
        }), options.signal);
        onBytes(body.size);
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, parts.length) }, worker));
    const { expires } = await retry(() => request('POST', `${url}/complete`, {
      ...options, body: { parts },
    }), options.signal);
    onProgress(1);
    return { id, expires };
  } catch (error) {
    controller.abort();
    void remove(id, token).catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
