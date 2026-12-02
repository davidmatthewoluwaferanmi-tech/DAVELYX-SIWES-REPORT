// Private file storage. Files are only ever streamed back through the API after an ownership
// check; nothing is publicly readable.
//  - local:    .local/files on this machine (development, tests)
//  - supabase: a PRIVATE Supabase Storage bucket, accessed with the service key (server only)
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const SAFE_KEY = /^[a-z0-9][a-z0-9/_-]{10,200}\.[a-z0-9]{2,5}$/;
function checkKey(key) {
  if (!SAFE_KEY.test(key) || key.includes('..')) throw new Error(`Unsafe storage key: ${key}`);
}

export function localStorageDriver(root) {
  const base = resolve(root);
  const path = (key) => { checkKey(key); return join(base, key); };
  return {
    async put(key, buffer) { const p = path(key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, buffer); },
    async get(key) { return readFile(path(key)); },
    async remove(key) { await rm(path(key), { force: true }); },
  };
}

export function supabaseStorageDriver({ url, serviceKey, bucket, fetchImpl = fetch }) {
  if (!url || !serviceKey) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for Supabase storage');
  const headers = { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey };
  const objectUrl = (key) => { checkKey(key); return `${url}/storage/v1/object/${bucket}/${key}`; };
  return {
    async put(key, buffer, mime = 'application/octet-stream') {
      const res = await fetchImpl(objectUrl(key), { method: 'POST', headers: { ...headers, 'Content-Type': mime, 'x-upsert': 'false' }, body: buffer });
      if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
    },
    async get(key) {
      const res = await fetchImpl(objectUrl(key), { headers });
      if (!res.ok) throw new Error(`Storage download failed (${res.status})`);
      return Buffer.from(await res.arrayBuffer());
    },
    async remove(key) {
      const res = await fetchImpl(`${url}/storage/v1/object/${bucket}`, { method: 'DELETE', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [key] }) });
      if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed (${res.status})`);
    },
  };
}
