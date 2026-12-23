// A check of Supabase Storage's HTTP API as the hosting worker, for when a worker identity exists (docs/hosting-dev-worker-registrering.md). Read-only: it only reads.
//   ORQ_STORAGE_URL=https://<project>.supabase.co ORQ_WORKER_JWT=<the worker's access token> node tools/hosting-storage-check.mjs <held-project-id> <sha256-of-its-file> <other-project-id> <sha256>
// Expected while the worker holds a deploy of the first project: its file is readable (200), the other project's is not, and the worker cannot list or write.
// The token is read from the environment and never printed.
const [held, heldSha, other, otherSha] = process.argv.slice(2);
const base = (process.env.ORQ_STORAGE_URL || '').replace(/\/+$/, '');
const jwt = process.env.ORQ_WORKER_JWT || '';
const SHA = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base) || !jwt || !UUID.test(held || '') || !SHA.test(heldSha || '') || !UUID.test(other || '') || !SHA.test(otherSha || '')) {
  console.error('Usage: ORQ_STORAGE_URL and ORQ_WORKER_JWT in the environment, then <held-project-id> <sha256> <other-project-id> <sha256>.');
  process.exit(2);
}
const headers = { authorization: `Bearer ${jwt}`, apikey: jwt };
const status = async (url, init = {}) => (await fetch(url, { ...init, headers: { ...headers, ...(init.headers || {}) } })).status;
// A URL of its own every time: Supabase's edge cache keeps an answer for the same URL and token, so a repeat would show the cache and not the policy.
const object = (project, sha) => `${base}/storage/v1/object/workspaces/${project}/blobs/${sha}?fresh=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const results = {
  'reads the held project\'s content': [await status(object(held, heldSha)), (s) => s === 200],
  'cannot read another project\'s content': [await status(object(other, otherSha)), (s) => s >= 400],
  'cannot write': [await status(object(held, 'f'.repeat(64)), { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: 'x' }), (s) => s >= 400],
  'cannot delete': [await status(object(held, heldSha), { method: 'DELETE' }), (s) => s >= 400],
};
let bad = 0;
for (const [name, [s, ok]] of Object.entries(results)) {
  const pass = ok(s);
  if (!pass) bad += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  (HTTP ${s})`);
}
process.exit(bad ? 1 : 0);
