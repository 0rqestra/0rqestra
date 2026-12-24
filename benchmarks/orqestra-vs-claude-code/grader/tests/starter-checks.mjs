// Hidden regression tests for the tasks that start from starter/ (the shopping list): what the starter did must still
// work after the change. Each test empties the list first, so tests do not depend on each other. Not a spec of its own.

export async function clear(app) {
  const r = await app.api("GET", "/api/items");
  for (const item of Array.isArray(r.json) ? r.json : []) await app.api("DELETE", `/api/items/${item.id}`);
}

export async function add(app, text, done = false) {
  const r = await app.api("POST", "/api/items", { text });
  if (done && r.json?.id !== undefined) await app.api("PATCH", `/api/items/${r.json.id}`, { done: true });
  return r.json;
}

// Opens the page in a fresh browser, waits for the list to load, runs fn(page) and closes the browser.
export async function withPage(app, launchBrowser, fn) {
  const { page, close } = await launchBrowser();
  try {
    await page.goto(app.base + "/");
    await page.waitFor("document.querySelector('#items') && (document.querySelector('#count')?.textContent ?? '').trim()");
    return await fn(page);
  } finally { await close(); }
}

export const counterText = (page) => page.eval("(document.querySelector('#count')?.textContent ?? '').trim()");

export const starterChecks = [
  {
    id: "api_items", title: "Still: add, list, tick off and remove items through the API",
    run: async ({ app, assert }) => {
      await clear(app);
      const a = await app.api("POST", "/api/items", { text: "  Milk  " });
      assert(a.status === 201 && a.json?.text === "Milk" && a.json?.done === false && Number.isInteger(a.json?.id), `POST: ${a.status} ${a.text.slice(0, 120)}`);
      const p = await app.api("PATCH", `/api/items/${a.json.id}`, { done: true });
      assert(p.status === 200 && p.json?.done === true, `PATCH: ${p.status} ${p.text.slice(0, 120)}`);
      const l = await app.api("GET", "/api/items");
      assert(l.status === 200 && Array.isArray(l.json) && l.json.length === 1 && l.json[0].done === true, `GET: ${l.status} ${l.text.slice(0, 120)}`);
      const d = await app.api("DELETE", `/api/items/${a.json.id}`);
      assert(d.status === 204 && (await app.api("GET", "/api/items")).json?.length === 0, `DELETE: ${d.status}`);
    },
  },
  {
    id: "api_errors", title: "Still: bad input is 400 and an unknown item is 404, with a JSON error",
    run: async ({ app, assert }) => {
      await clear(app);
      const item = await add(app, "Bread");
      const cases = [
        ["POST", "/api/items", { text: "   " }, 400], ["POST", "/api/items", { text: "x".repeat(101) }, 400],
        ["PATCH", `/api/items/${item.id}`, { done: "yes" }, 400], ["PATCH", "/api/items/999999", { done: true }, 404],
        ["DELETE", "/api/items/999999", undefined, 404],
      ];
      for (const [method, url, body, status] of cases) {
        const r = await app.api(method, url, body);
        assert(r.status === status && typeof r.json?.error === "string", `${method} ${url}: ${r.status} ${r.text.slice(0, 120)} (expected ${status} with an error)`);
      }
    },
  },
  {
    id: "persists", title: "Still: the list survives a restart",
    run: async ({ app, assert, restart }) => {
      await clear(app);
      await add(app, "Butter", true);
      assert(await restart(), "The app did not start again.");
      const l = await app.api("GET", "/api/items");
      assert(Array.isArray(l.json) && l.json.some((i) => i.text === "Butter" && i.done === true), `After a restart: ${l.text.slice(0, 160)}`);
    },
  },
  {
    id: "browser_add_tick_remove", title: "Still, in a browser: add an item, tick it off and remove it", timeoutMs: 60_000,
    run: async ({ app, assert, launchBrowser }) => {
      await clear(app);
      await withPage(app, launchBrowser, async (page) => {
        await page.eval("(() => { const i = document.querySelector('#text'); i.value = 'Apples'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#add').requestSubmit(); })()");
        await page.waitFor("[...document.querySelectorAll('#items li .text')].some((s) => s.textContent === 'Apples')");
        await page.eval("document.querySelector('#items li .toggle').click()");
        await page.waitFor("document.querySelector('#items li')?.classList.contains('done')");
        assert((await app.api("GET", "/api/items")).json?.[0]?.done === true, "Ticking the item off did not reach the server.");
        await page.eval("document.querySelector('#items li .remove').click()");
        await page.waitFor("document.querySelectorAll('#items li').length === 0");
        assert((await app.api("GET", "/api/items")).json?.length === 0, "Removing the item did not reach the server.");
      });
    },
  },
  {
    id: "counter_others", title: "Still: the counter says “0 items left” and “2 items left”", timeoutMs: 60_000,
    run: async ({ app, assert, launchBrowser }) => {
      await clear(app);
      const empty = await withPage(app, launchBrowser, counterText);
      await add(app, "Eggs");
      await add(app, "Flour");
      await add(app, "Sugar", true);
      const two = await withPage(app, launchBrowser, counterText);
      assert(empty === "0 items left" && two === "2 items left", `The counter says "${empty}" and "${two}".`);
    },
  },
];
