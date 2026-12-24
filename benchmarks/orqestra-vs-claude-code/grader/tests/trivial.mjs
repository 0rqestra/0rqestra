// Hidden acceptance tests for task-trivial/SPEC.md: the counter's one-item case, and everything the starter did.
import { add, clear, counterText, starterChecks, withPage } from "./starter-checks.mjs";

export default [
  {
    id: "one_item_left", title: "The counter says “1 item left” when one item is left", timeoutMs: 60_000,
    run: async ({ app, assert, launchBrowser }) => {
      await clear(app);
      await add(app, "Milk");
      await add(app, "Bread", true);
      const text = await withPage(app, launchBrowser, counterText);
      assert(text === "1 item left", `The counter says "${text}".`);
    },
  },
  {
    id: "one_item_after_tick", title: "In a browser: ticking off one of two items shows “1 item left” at once", timeoutMs: 60_000,
    run: async ({ app, assert, launchBrowser }) => {
      await clear(app);
      await add(app, "Milk");
      await add(app, "Bread");
      await withPage(app, launchBrowser, async (page) => {
        const before = await counterText(page);
        await page.eval("document.querySelector('#items li .toggle').click()");
        await page.waitFor(`(document.querySelector('#count')?.textContent ?? '').trim() !== ${JSON.stringify(before)}`);
        const text = await counterText(page);
        assert(text === "1 item left", `The counter says "${text}".`);
      });
    },
  },
  ...starterChecks,
];
