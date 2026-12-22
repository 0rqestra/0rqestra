// Signs the Dev hosting worker's own account in and prints ONLY its access token to standard output, for capture in a variable (never into a log or a file):
//   ORQ_WORKER_JWT=$(set -a; . /etc/orqestra/worker-dev.env; set +a; node tools/hosting-worker-token.mjs) ORQ_STORAGE_URL=https://<project>.supabase.co node tools/hosting-storage-check.mjs ...
// It reads ORQ_WORKER_EMAIL, ORQ_WORKER_PASSWORD, ORQ_SUPABASE_URL and ORQ_SUPABASE_PUBLISHABLE_KEY (the publishable key) from the environment, which is how the worker itself gets them.
// Nothing but the token is ever written to standard output, and errors say what failed, never a value.
const { ORQ_WORKER_EMAIL: email, ORQ_WORKER_PASSWORD: password, ORQ_SUPABASE_URL: url, ORQ_SUPABASE_PUBLISHABLE_KEY: key } = process.env;
if (!email || !password || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url || '') || !key) {
  console.error('Set ORQ_WORKER_EMAIL, ORQ_WORKER_PASSWORD, ORQ_SUPABASE_URL (https://<project>.supabase.co) and ORQ_SUPABASE_PUBLISHABLE_KEY.');
  process.exit(2);
}
const res = await fetch(`${url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: key }, body: JSON.stringify({ email, password }) });
const body = await res.json().catch(() => ({}));
if (!res.ok || typeof body.access_token !== 'string') {
  console.error(`Sign-in failed (HTTP ${res.status}).`);
  process.exit(1);
}
const claims = JSON.parse(Buffer.from(body.access_token.split('.')[1] ?? '', 'base64url').toString() || '{}');
// A token without the worker role means the access token hook is off: say so instead of letting the check fail in a confusing way.
if (claims.role !== 'hosting_worker' || typeof claims.worker_id !== 'string') {
  console.error('The token has no worker role: the access token hook (public.hosting_access_token_hook) is not turned on for this project, or this account is not registered.');
  process.exit(3);
}
process.stdout.write(body.access_token);
