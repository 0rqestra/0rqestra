// Read-only uptime check of the public endpoints: the website, the web app and both Live servers.
//   node tools/uptime/check.mjs            checks TARGETS, prints a table, exits 1 when one is down
// Only GET requests to public addresses; no account, key or token is used or needed.
import fs from "node:fs";

export const TARGETS = [
  { name: "Website", url: "https://orqestra.se/", expect: { status: [200], text: "Orqestra" } },
  // The web app sends a signed-out visitor to sign in: a redirect is healthy.
  { name: "Web app", url: "https://app.orqestra.se/", expect: { status: [200, 301, 302, 303, 307, 308] } },
  { name: "Live server (dev)", url: "https://201-79-3-175.sslip.io/healthz", expect: { status: [200], json: { ok: true, environment: "dev" } } },
  // Staging is behind Cloudflare Access: a visitor without a sign-in must be sent to the Access login. That shows
  // Cloudflare answers and, as important, that staging is still not open to everyone. Its own server is not reached.
  { name: "Staging (protected)", url: "https://staging.orqestra.se/", expect: { status: [302, 303], location: /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\// } },
  { name: "Live server (commercial)", url: "https://commercial.201-79-3-175.sslip.io/healthz", expect: { status: [200], json: { ok: true, environment: "commercial" } } },
];

// One target: up to `attempts` tries, so a single dropped connection is not an outage.
export async function checkTarget(target, { fetchImpl = fetch, attempts = 2, timeoutMs = 15000, pauseMs = 3000 } = {}) {
  let problem = "";
  for (let i = 0; i < attempts; i++) {
    if (i) await new Promise((r) => setTimeout(r, pauseMs));
    const started = Date.now();
    try {
      const res = await fetchImpl(target.url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "orqestra-uptime-check" } });
      const body = await res.text();
      const ms = Date.now() - started;
      problem = verdict(target.expect, res.status, body, res.headers.get("location") || "");
      if (!problem) return { name: target.name, url: target.url, ok: true, status: res.status, ms, problem: "" };
    } catch (error) {
      problem = error?.name === "TimeoutError" ? `no answer within ${timeoutMs / 1000} s` : `request failed (${error?.cause?.code ?? error?.name ?? "error"})`;
    }
  }
  return { name: target.name, url: target.url, ok: false, status: null, ms: null, problem };
}

export function verdict(expect, status, body, location = "") {
  if (!expect.status.includes(status)) return expect.location ? `HTTP ${status}: not sent to the sign-in page, so it may be open to everyone` : `HTTP ${status}`;
  if (expect.location && !expect.location.test(location)) return `sent to ${location.split("?")[0] || "nowhere"} instead of the sign-in page`;
  if (expect.text && !body.includes(expect.text)) return `the page does not contain "${expect.text}"`;
  if (expect.json) {
    let data;
    try { data = JSON.parse(body); } catch { return "the answer is not JSON"; }
    for (const [key, value] of Object.entries(expect.json)) if (data?.[key] !== value) return `${key} is ${JSON.stringify(data?.[key])}, expected ${JSON.stringify(value)}`;
  }
  return "";
}

export function report(results) {
  const down = results.filter((r) => !r.ok);
  return [`## Uptime: ${down.length ? `${down.length} down` : "all up"}`, "", "| Service | Result | Detail |", "|---|---|---|",
    ...results.map((r) => `| ${r.name} | ${r.ok ? "Up" : "Down"} | ${r.ok ? `HTTP ${r.status}, ${r.ms} ms` : r.problem} |`), ""].join("\n");
}

if (process.argv[1]?.endsWith("check.mjs")) {
  const results = await Promise.all(TARGETS.map((t) => checkTarget(t)));
  const md = report(results);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
  for (const r of results.filter((x) => !x.ok)) console.log(`::error title=${r.name} is down::${r.url}: ${r.problem}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
