// Both users keep the shared project open and do nothing for SOAK_MS (default 5 minutes). With an observer
// (traffic-observer.mjs) this measures what an idle shared project costs: writes, broadcasts and requests.
// A writes one small file at the start, so both copies have a new workspace version to settle on.
const fs = require("node:fs");
const path = require("node:path");
const L = require("../lib.cjs");

module.exports = async ({ win, text, check, signal, until, inst }) => {
  const { name } = L.project();
  await win.waitForTimeout(5000);
  // First-run steps a newer version shows once ("Run and preview apps"): answered with Later.
  for (let i = 0; i < 3; i += 1) {
    const later = win.locator(".account-screen").getByRole("button", { name: /^(Later|Not now|Skip)$/ })
      .or(win.locator('.account-screen[aria-labelledby="docker-step-title"]').getByRole("button", { name: "Continue" }));
    if (!(await later.count())) break;
    await later.first().click();
    await win.waitForTimeout(1500);
  }
  await L.openGroupChat(win, name);
  const live = await until(async () => { const s = await L.liveStatus(text); return s && /Connected/.test(s) ? s : null; }, 60000, 2000);
  check(`${inst}: Live Sync connected`, Boolean(live), live);
  const ws = L.workspace(inst);
  if (inst === "a" && ws) fs.writeFileSync(path.join(ws, `soak-${L.RUN}.txt`), `soak ${new Date().toISOString()}\n`);
  signal(`${inst}-soak`);
  await win.waitForTimeout(Number(process.env.SOAK_MS || 300000));
  const after = await L.liveStatus(text);
  check(`${inst}: still connected after the idle period`, Boolean(after && /Connected/.test(after)), after);
};
