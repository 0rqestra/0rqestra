import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Store } from "../src/store.ts";

test("keeps the list across a restart and never reuses an id", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "list-")), "list.json");
  const store = new Store(file);
  const milk = store.add("Milk");
  const bread = store.add("Bread");
  assert.equal(store.setDone(milk.id, true)?.done, true);
  assert.equal(store.remove(bread.id), true);
  assert.equal(store.remove(bread.id), false);
  const again = new Store(file);
  assert.deepEqual(again.list().map((i) => [i.text, i.done]), [["Milk", true]]);
  assert.equal(again.add("Eggs").id, 3);
});
