const { chromium } = require('playwright');
const out = '/tmp/claude-0/s/228049122453/scratchpad/look/shots/';
let log0;
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const url = 'http://127.0.0.1:8765/index.html?s=list';
  const who = () => page.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return 'BODY'; const row = e.closest('li.area-row'); const n = row?.querySelector('.area-name')?.textContent; return `${e.tagName.toLowerCase()}${e.getAttribute('role') ? '[role=' + e.getAttribute('role') + ']' : ''} "${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 40)}"${n ? ' in ' + n : ''}${e.closest('[role=dialog]') ? ' (in dialog)' : ''}`; });
  const log = []; log0 = log;
  const say = async (label) => log.push(label + ' -> ' + await who());
  await page.goto(url); await page.waitForSelector('section[aria-label=Areas]');
  // 1. tab order through the first two rows
  for (let i = 0; i < 16; i++) { await page.keyboard.press('Tab'); await say('Tab ' + (i + 1)); }
  // 2. menu on Map
  await page.goto(url); await page.waitForSelector('section[aria-label=Areas]');
  const share = page.locator('li.area-row', { hasText: 'Map' }).first().getByRole('button', { name: 'Share', exact: true });
  await share.focus(); await say('focus Share(Map)');
  await page.keyboard.press('Enter'); await say('Enter');
  log.push('menu open: ' + await page.locator('[role=menu]').count() + ', aria-expanded=' + await share.getAttribute('aria-expanded'));
  await page.screenshot({ path: out + '16-menu-keyboard-focus.png', clip: { x: 0, y: 140, width: 900, height: 200 } });
  await page.keyboard.press('ArrowDown'); await say('ArrowDown');
  await page.keyboard.press('Escape'); await say('Esc');
  log.push('menu open after Esc: ' + await page.locator('[role=menu]').count());
  // reopen, Tab out of the menu
  await share.focus(); await page.keyboard.press('Space'); await say('Space on button');
  await page.keyboard.press('Tab'); await say('Tab (item 1 -> )'); await page.keyboard.press('Tab'); await say('Tab again');
  log.push('menu still open after Tab out: ' + await page.locator('[role=menu]').count());
  // click elsewhere
  await page.mouse.click(10, 10); log.push('menu open after click outside: ' + await page.locator('[role=menu]').count());
  // 3. dialog: open, Tab trap, Esc, focus return
  await page.goto(url); await page.waitForSelector('section[aria-label=Areas]');
  await share.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.waitForSelector('[role=dialog] .share-files'); await say('dialog opened by Enter on item 1');
  for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); await say('dialog Tab ' + (i + 1)); }
  await page.keyboard.press('Escape'); await say('Esc closes dialog'); log.push('dialog count: ' + await page.locator('[role=dialog]').count());
  // 4. apply dialog
  const bring = page.locator('li.area-row', { hasText: 'Map' }).first().getByRole('button', { name: 'Bring into my folder' });
  await bring.focus(); await page.keyboard.press('Enter'); await page.waitForSelector('.apply-files'); await say('apply dialog opened');
  await page.keyboard.press('Escape'); await say('Esc closes apply dialog');
  // 5. disabled button
  await page.goto('http://127.0.0.1:8765/index.html?s=reasons'); await page.waitForSelector('section[aria-label=Areas]');
  const dis = page.locator('button[aria-disabled=true]').first(); await dis.focus(); await say('focus disabled Share');
  log.push('disabled: aria-describedby=' + await dis.getAttribute('aria-describedby') + ' text=' + await page.locator('#' + await dis.getAttribute('aria-describedby')).first().textContent());
  const st = await page.evaluate(() => { const b = document.querySelector('button[aria-disabled=true]'); const o = document.querySelector('li.area-row button'); const cs = getComputedStyle(b); const co = getComputedStyle(o); return { disabledOpacity: cs.opacity, normalOpacity: co.opacity, cursor: cs.cursor, color: cs.color, normalColor: co.color }; });
  log.push('aria-disabled look: ' + JSON.stringify(st));
  await page.keyboard.press('Enter'); log.push('Enter on disabled: dialog count ' + await page.locator('[role=dialog]').count());
  // 6. grayscale: meaning without colour
  await page.goto(url); await page.waitForSelector('section[aria-label=Areas]'); await page.addStyleTag({ content: 'html{filter:grayscale(1)}' });
  await page.screenshot({ path: out + '17-grayscale-list.png', clip: { x: 0, y: 60, width: 900, height: 480 } });
  // 7. tab stops that are not controls
  const stops = await page.evaluate(() => [...document.querySelectorAll('[tabindex="0"]')].map((e) => e.tagName + '.' + e.className).slice(0, 3).concat(['total=' + document.querySelectorAll('[tabindex="0"]').length]));
  log.push('tabindex=0 non-button elements: ' + stops.join(' | '));
  console.log(log.join('\n'));
  await browser.close();
})().catch((e) => { console.log((log0||[]).join('\n')); console.error(String(e).slice(0,300)); process.exit(1); });
