/* global document, window, innerWidth, innerHeight -- used inside page.evaluate callbacks, which run in the page */
// A real 3D game in the preview of the built desktop app: pointer lock, mouse look, WASD/Shift/Space, fullscreen,
// Escape and that the game never restarts. Run as a normal user (Electron refuses root) on a screen, e.g.
//   E2E_ELECTRON=node_modules/electron/dist/electron E2E_APP=apps/desktop GAME_DIR=/tmp/game-e2e \
//     xvfb-run -a node tools/e2e/game-preview.cjs
// The app runs without an account (local project). --enable-unsafe-swiftshader gives WebGL without a GPU.
const { _electron } = require('playwright');
const fs = require('fs');
const path = require('path');
const S = path.resolve(process.env.GAME_DIR || '/tmp/game-e2e');
const APP = path.resolve(process.env.E2E_APP || 'apps/desktop');
const ELECTRON = path.resolve(process.env.E2E_ELECTRON || 'node_modules/electron/dist/electron');
const GAME = path.join(__dirname, 'fixtures', 'cube-run', 'index.html');
const results = [];
const check = (name, ok, detail = '') => { results.push([name, ok]); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`); };
const launch = () => {
  const env = { ...process.env, HOME: path.join(S, 'home') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  fs.mkdirSync(env.HOME, { recursive: true });
  return _electron.launch({ executablePath: ELECTRON, args: ['--enable-unsafe-swiftshader', APP, `--user-data-dir=${path.join(S, 'ud')}`], env });
};
const toLocalProject = async (win) => {
  await win.waitForTimeout(5000);
  const cont = win.getByRole('button', { name: 'Continue without an account' });
  if (await cont.count()) await cont.click();
  await win.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) {
    const l = win.locator('.account-screen').getByRole('button', { name: /^(Later|Not now|Skip)$/ })
      .or(win.locator('.docker-welcome').getByRole('button', { name: 'Continue', exact: true }));
    if (!(await l.count())) break;
    await l.first().click();
    await win.waitForTimeout(1200);
  }
};

const putGame = () => {
  const projects = path.join(S, 'ud', 'projects');
  for (const id of fs.readdirSync(projects).filter((d) => d !== 'general')) {
    fs.mkdirSync(path.join(projects, id, 'workspace', 'cube-run'), { recursive: true });
    fs.copyFileSync(GAME, path.join(projects, id, 'workspace', 'cube-run', 'index.html'));
  }
};

(async () => {
  // First start: the app creates "My first project"; the game is then put in its folder, as a team would write it.
  {
    const app = await launch();
    const first = await app.firstWindow();
    await toLocalProject(first);
    await first.getByText('My first project', { exact: true }).first().click(); // creates its folder
    await first.waitForTimeout(4000); // local storage is written to disk
    await app.close();
    putGame();
  }
  const app = await launch();
  const win = await app.firstWindow();
  await toLocalProject(win);
  await win.getByText('My first project', { exact: true }).first().click();
  await win.waitForTimeout(4000);
  await win.getByText('Cube Run 3D', { exact: true }).first().click();
  await win.waitForTimeout(800);
  if (!(await win.locator('iframe.preview-frame').count())) await win.getByText('Cube Run 3D', { exact: true }).first().dblclick();
  const iframe = win.locator('iframe.preview-frame');
  await iframe.waitFor({ timeout: 20000 });
  await win.waitForTimeout(2500);
  const frame = win.frames().find((f) => /^http:\/\/p[0-9a-f]{32}\.localhost:/.test(f.url()));
  check('the game is shown in the preview frame', Boolean(frame), frame?.url());
  const g = () => frame.evaluate(() => ({ ...window.__game, keys: undefined }));
  const sandbox = await iframe.getAttribute('sandbox');
  check('the frame stays sandboxed, now with pointer lock', /allow-pointer-lock/.test(sandbox) && !/allow-top-navigation|allow-popups/.test(sandbox), sandbox);
  const start = await g();
  check('the game renders (WebGL frames)', start.frames > 10, `frames ${start.frames}`);
  await win.screenshot({ path: path.join(S, 'g1-preview.png') });

  // 1. In the normal view: a click captures the mouse, the mouse turns the camera, WASD/Shift/Space move.
  const box = await iframe.boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await win.mouse.click(cx, cy);
  await win.waitForTimeout(600);
  let s = await g();
  check('a click in the game captures the mouse (pointer lock)', s.locked === true);
  const yaw0 = s.yaw, pitch0 = s.pitch;
  for (let i = 1; i <= 10; i++) await win.mouse.move(cx + i * 12, cy + i * 4);
  await win.waitForTimeout(300);
  s = await g();
  check('mouse movement turns the camera', s.mouseMoves > 0 && s.yaw !== yaw0 && s.pitch !== pitch0, `moves ${s.mouseMoves} yaw ${yaw0.toFixed(2)}→${s.yaw.toFixed(2)} pitch ${pitch0.toFixed(2)}→${s.pitch.toFixed(2)}`);
  const parentFocus = await win.evaluate(() => document.activeElement?.tagName);
  check('the keyboard goes to the game, not the app', parentFocus === 'IFRAME', `active element ${parentFocus}`);
  const p0 = { x: s.x, z: s.z };
  await win.keyboard.down('KeyW'); await win.waitForTimeout(700); await win.keyboard.up('KeyW');
  s = await g();
  const walked = Math.hypot(s.x - p0.x, s.z - p0.z);
  check('W walks forward', walked > 1, `moved ${walked.toFixed(2)}`);
  const p1 = { x: s.x, z: s.z };
  await win.keyboard.down('ShiftLeft'); await win.keyboard.down('KeyW'); await win.waitForTimeout(150);
  const running = (await g()).running;
  await win.waitForTimeout(550); await win.keyboard.up('KeyW'); await win.keyboard.up('ShiftLeft');
  s = await g();
  const ran = Math.hypot(s.x - p1.x, s.z - p1.z);
  check('Shift runs (faster than walking)', running && ran > walked * 1.5, `walk ${walked.toFixed(2)} run ${ran.toFixed(2)}`);
  for (const k of ['KeyA', 'KeyD', 'KeyS']) { await win.keyboard.down(k); await win.waitForTimeout(200); await win.keyboard.up(k); }
  const j0 = s.jumps;
  await win.keyboard.press('Space');
  await win.waitForTimeout(150);
  s = await g();
  check('Space jumps', s.jumps === j0 + 1 && s.y > 1.6, `jumps ${s.jumps} y ${s.y.toFixed(2)}`);
  const composer = await win.locator('.composer textarea').first().inputValue().catch(() => '(none)');
  const dialogs = await win.locator('[role=dialog]').count();
  check('the keys did not reach the app (chat box empty, no dialog opened)', (composer === '' || composer === '(none)') && dialogs === 0, `chat "${composer}", dialogs ${dialogs}`);
  await win.screenshot({ path: path.join(S, 'g2-playing.png') });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(500);
  s = await g();
  check('Escape releases the mouse', s.locked === false);

  // 2. Fullscreen: the same frame fills the screen, the game keeps running.
  const before = await g();
  await win.getByRole('button', { name: 'Fullscreen preview' }).click();
  await win.waitForTimeout(1200);
  const full = await win.evaluate(() => {
    const panel = document.querySelector('.preview-panel');
    const r = document.querySelector('iframe.preview-frame').getBoundingClientRect();
    const hit = (sel) => { const el = document.querySelector(sel); if (!el) return 'none'; const b = el.getBoundingClientRect(); const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return at?.closest('.preview-panel') ? 'covered' : 'visible'; };
    return { cls: panel.className, fs: document.fullscreenElement === panel, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight,
      chat: hit('.composer textarea'), nav: hit('.navigation'), tree: hit('.tree-panel:not(.preview-panel)') };
  });
  check('fullscreen fills the window with the game', /preview-fullscreen/.test(full.cls) && full.w >= full.vw - 2 && full.h >= full.vh - 2, `frame ${full.w}x${full.h} window ${full.vw}x${full.vh}, element fullscreen ${full.fs}`);
  check('chat, sidebar and team tree are out of reach', full.chat !== 'visible' && full.nav !== 'visible' && full.tree !== 'visible', `chat ${full.chat} nav ${full.nav} tree ${full.tree}`);
  let after = await g();
  check('the game did not restart when entering fullscreen', after.startedAt === before.startedAt && after.frames > before.frames && Math.abs(after.x - before.x) < 0.001, `startedAt same ${after.startedAt === before.startedAt}, frames ${before.frames}→${after.frames}`);
  await win.screenshot({ path: path.join(S, 'g3-fullscreen.png') });
  const fb = await win.locator('iframe.preview-frame').boundingBox();
  await win.mouse.click(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await win.waitForTimeout(600);
  s = await g();
  check('in fullscreen a click captures the mouse', s.locked === true);
  const yaw1 = s.yaw;
  for (let i = 1; i <= 8; i++) await win.mouse.move(fb.x + fb.width / 2 - i * 15, fb.y + fb.height / 2);
  await win.keyboard.down('KeyD'); await win.waitForTimeout(400); await win.keyboard.up('KeyD');
  await win.waitForTimeout(200);
  const s2 = await g();
  check('in fullscreen the mouse and keys still steer', s2.yaw !== yaw1 && Math.hypot(s2.x - s.x, s2.z - s.z) > 0.5, `yaw ${yaw1.toFixed(2)}→${s2.yaw.toFixed(2)}`);
  await win.screenshot({ path: path.join(S, 'g4-fullscreen-playing.png') });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(600);
  s = await g();
  const still = await win.evaluate(() => /preview-fullscreen/.test(document.querySelector('.preview-panel').className));
  check('first Escape releases the mouse and stays in fullscreen', s.locked === false && still);
  const bar = await win.locator('.preview-game-bar').innerText().catch(() => '');
  check('the fullscreen bar offers a way out', /Exit fullscreen/.test(bar), bar.replace(/\n/g, ' '));
  await win.screenshot({ path: path.join(S, 'g5-released.png') });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(800);
  const left = await win.evaluate(() => ({ full: /preview-fullscreen/.test(document.querySelector('.preview-panel')?.className || ''), fs: Boolean(document.fullscreenElement) }));
  check('second Escape leaves fullscreen', !left.full && !left.fs, JSON.stringify(left));
  after = await g();
  check('the game kept running through it all (no restart)', after.startedAt === start.startedAt && after.frames > s2.frames, `startedAt same ${after.startedAt === start.startedAt}, frames ${after.frames}`);
  await win.screenshot({ path: path.join(S, 'g6-back.png') });

  // 3. The button way out, and the app's own Escape stays out of fullscreen.
  await win.getByRole('button', { name: 'Fullscreen preview' }).click();
  await win.waitForTimeout(800);
  await win.getByRole('button', { name: 'Exit fullscreen' }).click();
  await win.waitForTimeout(600);
  const viaButton = await win.evaluate(() => !/preview-fullscreen/.test(document.querySelector('.preview-panel')?.className || '') && Boolean(document.querySelector('iframe.preview-frame')));
  const last = await g();
  check('Exit fullscreen button leaves, preview still open and running', viaButton && last.startedAt === start.startedAt);

  const passed = results.filter(([, ok]) => ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  await app.close();
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
