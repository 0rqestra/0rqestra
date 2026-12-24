// Hidden acceptance tests for task-medium/SPEC.md: filters and clearing ticked-off items, in the API and on the page,
// and everything the starter did. Lists are compared without their order, which the spec leaves open. The counter is
// checked at 2, never at 1: the starter says "1 items left", and changing that is the trivial task, not this one.
import { add, clear, counterText, starterChecks, withPage } from "./starter-checks.mjs";

const texts = (r) => (Array.isArray(r.json) ? r.json.map((i) => i.text).sort() : r.text.slice(0, 120));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const SHOWN = "JSON.stringify([...document.querySelectorAll('#items li .text')].map((s) => s.textContent).sort())";
const PRESSED = "JSON.stringify(['all', 'active', 'done'].map((f) => document.querySelector('#show-' + f)?.getAttribute('aria-pressed') ?? null))";

async function click(page, selector) {
  try { await page.waitFor(`document.querySelector(${JSON.stringify(selector)})`, 5_000); } catch { throw new Error(`The page has no ${selector}.`); }
  await page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
}
// Waits until the page shows what is wanted, and says what it shows when it does not.
async function expectPage(page, expression, want, what) {
  try { await page.waitFor(`${expression} === ${JSON.stringify(JSON.stringify(want))}`, 8_000); } catch {
    throw new Error(`${what}: the page shows ${await page.eval(expression)}, expected ${JSON.stringify(want)}.`);
  }
}

export default [
  {
    id: "api_status", title: "GET /api/items with status=active, done and all, and without a status as before",
    run: async ({ app, assert }) => {
      await clear(app);
      await add(app, "Milk"); await add(app, "Bread", true); await add(app, "Eggs");
      const got = {};
      for (const s of ["active", "done", "all", ""]) got[s || "none"] = texts(await app.api("GET", s ? `/api/items?status=${s}` : "/api/items"));
      assert(same(got, { active: ["Eggs", "Milk"], done: ["Bread"], all: ["Bread", "Eggs", "Milk"], none: ["Bread", "Eggs", "Milk"] }), `Got ${JSON.stringify(got)}.`);
    },
  },
  {
    id: "api_status_invalid", title: "Any other status is 400 with a JSON error",
    run: async ({ app, assert }) => {
      for (const s of ["bogus", "1"]) {
        const r = await app.api("GET", `/api/items?status=${s}`);
        assert(r.status === 400 && typeof r.json?.error === "string", `status=${s}: ${r.status} ${r.text.slice(0, 120)}`);
      }
    },
  },
  {
    id: "api_clear_done", title: "POST /api/items/clear-done removes the ticked-off items, and that is saved",
    run: async ({ app, assert, restart }) => {
      await clear(app);
      await add(app, "Milk", true); await add(app, "Bread"); await add(app, "Eggs", true);
      const first = await app.api("POST", "/api/items/clear-done");
      assert(first.status === 200 && first.json?.removed === 2, `First: ${first.status} ${first.text.slice(0, 120)}`);
      const again = await app.api("POST", "/api/items/clear-done");
      assert(again.status === 200 && again.json?.removed === 0, `Again: ${again.status} ${again.text.slice(0, 120)}`);
      assert(await restart(), "The app did not start again.");
      const left = texts(await app.api("GET", "/api/items"));
      assert(same(left, ["Bread"]), `After a restart: ${JSON.stringify(left)}.`);
    },
  },
  {
    id: "browser_filters", title: "In a browser: All, Active and Done show the right items and which one is chosen", timeoutMs: 60_000,
    run: async ({ app, launchBrowser }) => {
      await clear(app);
      await add(app, "Milk"); await add(app, "Bread", true); await add(app, "Eggs");
      await withPage(app, launchBrowser, async (page) => {
        await expectPage(page, PRESSED, ["true", "false", "false"], "At first");
        await expectPage(page, SHOWN, ["Bread", "Eggs", "Milk"], "At first");
        for (const [button, items, pressed] of [["active", ["Eggs", "Milk"], ["false", "true", "false"]], ["done", ["Bread"], ["false", "false", "true"]], ["all", ["Bread", "Eggs", "Milk"], ["true", "false", "false"]]]) {
          await click(page, `#show-${button}`);
          await expectPage(page, SHOWN, items, `After #show-${button}`);
          await expectPage(page, PRESSED, pressed, `After #show-${button}`);
        }
      });
    },
  },
  {
    id: "browser_filter_kept", title: "In a browser: the chosen filter is kept after a reload", timeoutMs: 60_000,
    run: async ({ app, launchBrowser }) => {
      await clear(app);
      await add(app, "Milk"); await add(app, "Bread", true);
      await withPage(app, launchBrowser, async (page) => {
        await click(page, "#show-done");
        await expectPage(page, SHOWN, ["Bread"], "After #show-done");
        await page.eval("window.__beforeReload = true");
        await page.goto(app.base + "/");
        await page.waitFor("!window.__beforeReload && (document.querySelector('#count')?.textContent ?? '').trim()");
        await expectPage(page, SHOWN, ["Bread"], "After a reload");
        await expectPage(page, PRESSED, ["false", "false", "true"], "After a reload");
      });
    },
  },
  {
    id: "browser_clear_done", title: "In a browser: #clear-done removes the ticked-off items without a reload", timeoutMs: 60_000,
    run: async ({ app, assert, launchBrowser }) => {
      await clear(app);
      await add(app, "Milk", true); await add(app, "Bread"); await add(app, "Eggs", true);
      await withPage(app, launchBrowser, async (page) => {
        await page.eval("window.__sameDocument = true");
        await click(page, "#clear-done");
        await expectPage(page, SHOWN, ["Bread"], "After #clear-done");
        assert(await page.eval("window.__sameDocument === true"), "The page was reloaded.");
      });
      const left = texts(await app.api("GET", "/api/items"));
      assert(same(left, ["Bread"]), `The server has ${JSON.stringify(left)}.`);
    },
  },
  {
    id: "counter_with_filter", title: "The counter counts every item left, whichever filter is chosen", timeoutMs: 60_000,
    run: async ({ app, assert, launchBrowser }) => {
      await clear(app);
      await add(app, "Milk"); await add(app, "Bread", true); await add(app, "Eggs");
      await withPage(app, launchBrowser, async (page) => {
        await click(page, "#show-done");
        await expectPage(page, SHOWN, ["Bread"], "After #show-done");
        try { await page.waitFor("(document.querySelector('#count')?.textContent ?? '').trim() === '2 items left'", 3_000); } catch { /* read below */ }
        const text = await counterText(page);
        assert(text === "2 items left", `With #show-done chosen, the counter says "${text}".`);
      });
    },
  },
  ...starterChecks,
];
