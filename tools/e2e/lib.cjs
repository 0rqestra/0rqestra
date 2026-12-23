// Shared helpers for the two-user end-to-end test (see tools/e2e/README.md).
const fs = require("fs");
const path = require("path");

const DIR = process.env.E2E_DIR || "/opt/orq-e2e-run";
exports.DIR = DIR;

const readText = (file) => { try { return fs.readFileSync(file, "utf8"); } catch { return null; } };
const readJson = (file) => { const t = readText(file); return t ? JSON.parse(t) : null; };

// The run id makes this run's project, files and checklist item unique.
exports.RUN = (readText(path.join(DIR, "run-id")) || "x").trim();
// One run of a phase (a fresh value each time the phase starts), so a check never counts what an earlier run of the
// same run id left behind (a message sent in an earlier scenario run, for instance).
exports.ONCE = Date.now().toString(36);
exports.n = (name) => name.replace(/(\.[a-z]+)$/, `-${exports.RUN}$1`);

// Account details a step may use: never the email address or the password.
// state/<inst>.json is written by steps/seed.cjs: { userId, username, friends: [{ username, state }] }.
exports.state = (inst) => readJson(path.join(DIR, "state", `${inst}.json`));
exports.saveState = (name, value) => { fs.writeFileSync(path.join(DIR, "state", name), JSON.stringify(value, null, 2)); };
exports.project = () => readJson(path.join(DIR, "state", "project.json"));

// Email addresses never reach a log.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
exports.redact = (s) => String(s).replace(EMAIL, "<email>");

// Hand-offs between the two instances: files in <E2E_DIR>/sync.
exports.signal = (n) => fs.writeFileSync(path.join(DIR, "sync", n), String(Date.now()));
exports.signalValue = (n, v) => fs.writeFileSync(path.join(DIR, "sync", n), String(v));
exports.readSignal = (n) => (readText(path.join(DIR, "sync", n)) || "").trim();
exports.waitFor = async (n, ms = 120000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fs.existsSync(path.join(DIR, "sync", n))) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${n}`);
};
exports.until = async (fn, ms = 60000, step = 1000) => {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) {
    v = await fn().catch(() => null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return v;
};

// The local copy of the shared project's Cloud workspace, from the app's own link file.
exports.workspace = (inst) => {
  const links = readJson(path.join(DIR, "ud", inst, "teams", "links.json"))?.links ?? [];
  const id = exports.project()?.sharedProjectId;
  const link = links.find((l) => l.sharedProjectId === id && l.path);
  return link ? link.path : null;
};
exports.conflicts = (inst) => {
  const ws = exports.workspace(inst);
  if (!ws) return [];
  try { return fs.readdirSync(path.join(path.dirname(ws), "conflicts")); } catch { return []; }
};
exports.write = (dir, name, body) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), body); };
exports.read = (dir, name) => (dir ? readText(path.join(dir, name)) : null);
exports.list = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };

// UI helpers.
exports.openProject = async (win, name) => {
  await win.getByText(name, { exact: true }).first().click();
  await win.waitForTimeout(2500);
};
// First-run steps a newer version shows once ("Run and preview apps"): answered with Later (Continue when Docker is ready).
exports.dismissFirstRun = async (win) => {
  for (let i = 0; i < 3; i += 1) {
    const later = win.locator(".account-screen").getByRole("button", { name: /^(Later|Not now|Skip)$/ })
      .or(win.locator(".docker-welcome").getByRole("button", { name: "Continue", exact: true }));
    if (!(await later.count())) break;
    await later.first().click();
    await win.waitForTimeout(1500);
  }
};
// Opens the project and its group chat. The button shows once the app knows the project is shared; how long that
// took after the start is logged, as it is what a person waits for too.
exports.openGroupChat = async (win, name) => {
  await exports.dismissFirstRun(win);
  await exports.openProject(win, name);
  const started = Date.now();
  const button = win.getByRole("button", { name: /^Group chat/ }).first();
  await button.waitFor({ timeout: 120000 });
  console.log(`[e2e] the group chat button showed after ${Math.round((Date.now() - started) / 100) / 10} s`);
  await button.click();
  await win.waitForTimeout(1500);
};
exports.teamSay = async (win, msg) => {
  const box = win.getByPlaceholder("Message the team…").or(win.getByPlaceholder("Message the team...")).first();
  await box.fill(msg);
  await win.locator(".team-chat-form").getByRole("button", { name: "Send", exact: true }).last().click();
};
// The Live Sync connection for this run's shared project, as the old "Live Sync (test)" panel worded it:
// "Connected · Live", "Reconnecting…", ... The panel left the group chat on 16 Dec 2026 (a068bf3), so this asks
// the app itself (window.orqestra.teams.liveState(), the same source the panel used) instead of reading the screen.
const LIVE_CONNECTION = { connecting: "Connecting…", live: "Connected", reconnecting: "Reconnecting…", off: "Off" };
const LIVE_PROJECT = { joining: "Joining…", live: "Live", forbidden: "No access to this project", unavailable: "Access could not be checked; retrying" };
exports.liveStatus = async (win) => {
  const id = exports.project()?.sharedProjectId;
  const s = await win.evaluate(() => globalThis.orqestra?.teams?.liveState?.()).catch(() => null);
  if (!s || !s.connection) return null;
  const project = id ? s.projects?.[id] : null;
  const conn = LIVE_CONNECTION[s.connection] || s.connection;
  return s.connection === "live" ? `${conn} · ${LIVE_PROJECT[project] || project || "not joined"}` : conn;
};
// The Access dialog's text (people, roles, Online/Offline), closed again afterwards.
// The project's Access dialog (Environment → Access since December 2026), as one line of text. Panels that may cover
// the header (the group chat) are closed first.
exports.accessText = async (win) => {
  for (let i = 0; i < 2; i++) await win.keyboard.press("Escape");
  const close = win.getByRole("button", { name: "Close Team Bridge" }).first();
  if (await close.isVisible().catch(() => false)) await close.click().catch(() => {});
  await win.getByRole("button", { name: /^Environment/ }).first().click();
  await win.locator(".environment-access-entry").first().click();
  const dialog = win.locator("[role=dialog]").filter({ hasText: /Access to/ }).last();
  await dialog.waitFor({ timeout: 8000 });
  await win.waitForTimeout(500);
  const t = (await dialog.innerText()).replace(/\n+/g, " | ");
  await win.keyboard.press("Escape");
  return t;
};

// Areas and Share. Each instance gets its own writable folder under <HOME>/projects/own-work (listed by the app's
// own FolderChoices under ~/projects), granted with write permission and made primary so Share reads and brings files
// there instead of the Cloud mirror that workspace() returns.
exports.localProjectId = (inst) => {
  const links = readJson(path.join(DIR, "ud", inst, "teams", "links.json"))?.links ?? [];
  const link = links.find((l) => l.sharedProjectId === exports.project()?.sharedProjectId && l.localProjectId);
  return link ? link.localProjectId : null;
};
exports.ownFolder = (inst) => (exports.localProjectId(inst) ? path.join(DIR, `home-${inst}`, "projects", "own-work") : null);
exports.grantOwnFolder = async (win, inst) => {
  const localId = exports.localProjectId(inst);
  const folder = exports.ownFolder(inst);
  if (!localId || !folder) return null;
  fs.mkdirSync(folder, { recursive: true });
  await win.evaluate(async ({ id, target }) => {
    /* global window */
    const list = await window.orqestra.folders.list();
    const choice = list.find((c) => c.path === target);
    if (!choice) throw new Error(`own folder not listed by FolderChoices: ${target}`);
    await window.orqestra.access.addFolder(id, choice.id, true);
    const wv = await window.orqestra.workspace.view(id);
    const loc = (wv?.locations || []).find((l) => l.path === target);
    if (loc && !loc.primary) await window.orqestra.workspace.setPrimary(id, loc.id);
    await window.orqestra.teams.status(true);
  }, { id: localId, target: folder });
  return folder;
};
// Opens the project and its Team Bridge (the box beside the Manager); the Areas section is in the panel.
exports.openBridge = async (win, name) => {
  await exports.dismissFirstRun(win);
  for (let i = 0; i < 2; i++) await win.keyboard.press("Escape");
  await exports.openProject(win, name);
  if (!(await win.locator("aside.team-bridge-panel").count())) {
    await win.locator(".team-bridge-node").first().click({ timeout: 120000 });
  }
  await win.locator("aside.team-bridge-panel").waitFor({ timeout: 30000 });
};
// One area's row in the Areas list, by part of its name (the folders give the names: "map", "docs").
exports.areaRow = (win, part) => win.locator("section[aria-label=Areas] li.area-row").filter({ has: win.locator(".area-name", { hasText: new RegExp(part, "i") }) }).first();
