// Share, both users (run.sh share, after run.sh areas): A shares the map area with a note, a file with a space in its name and a
// secret-looking file (which must be held back); B sees what changed without doing anything, brings the files into the folder
// (a file B changed too is a conflict and keeps B's version), then pauses incoming: A's next Share waits until B catches up.
// No AI is used: every file is written by this script and every button is pressed by it, as a person would.
const path = require("path");
const L = require("../lib.cjs");

const MAP = "map";
const BODY_SPACE = "karta med mellanslag åäö\n";
module.exports = async ({ inst, win, shot, log, check, signal, waitFor, until }) => {
  const { name } = L.project();
  const note = `Karta klar för test ${L.RUN}`;
  await win.waitForTimeout(5000);
  const own = await L.grantOwnFolder(win, inst);
  log("own folder granted", Boolean(own));
  if (!own) throw new Error("no local folder for the shared project");
  const dialog = () => win.getByRole("dialog", { name: /^(Share|Bring) / });
  const shareButton = (d) => d.getByRole("button", { name: /^Share( the rest| anyway)?:? \d+ files?$/ });

  if (inst === "a") {
    await L.openBridge(win, name);
    const map = await until(async () => { const r = L.areaRow(win, MAP); return (await r.count()) ? r : null; }, 90000, 2000);
    check("A: the areas from the areas phase are there", Boolean(map), null);
    if (!map) throw new Error("no areas: run the areas phase first");
    // A secret-looking file, a name with a space and letters outside English, and an ordinary file.
    L.write(path.join(own, MAP), "Karta ett.txt", BODY_SPACE);
    L.write(path.join(own, MAP), "tiles.txt", "A:s version\n");
    L.write(path.join(own, MAP), ".env", "SECRET=inte-en-riktig-nyckel\n");
    signal("share-files");
    const share = map.getByRole("button", { name: "Share", exact: true });
    const usable = (await share.getAttribute("aria-disabled")) !== "true";
    check("A: the Share button is on for the area", usable, usable ? null : await map.locator(".area-purpose").allInnerTexts());
    if (!usable) throw new Error("Share is off");

    // 1. Share with a note.
    await share.click();
    await win.getByRole("menuitem", { name: "Share with a note…" }).click();
    const d = dialog();
    await until(async () => /to share/.test(await d.innerText()), 120000, 2000);
    const plan = await d.innerText();
    await shot("share-plan");
    check("A: the plan names the file with a space and holds back the secret-looking file", /Karta ett\.txt/.test(plan) && /\.env/.test(plan) && /Not shared/.test(plan), plan.replace(/\n+/g, " | ").slice(0, 300));
    await d.getByLabel(/^Note for your teammates/).fill(note);
    await shareButton(d).click();
    const done = await until(async () => { const t = await d.innerText(); return /Shared \d+ files?\./.test(t) ? t : null; }, 180000, 2000);
    check("A: the files are shared", Boolean(done), done ? done.replace(/\n+/g, " | ").slice(0, 200) : await d.innerText());
    await d.getByRole("button", { name: "Close" }).click().catch(() => {});
    signal("shared-1");

    // 2. After B paused incoming: one more Share, without a note.
    await waitFor("b-paused", 360000);
    L.write(path.join(own, MAP), "senare.txt", "kommer efter pausen\n");
    await L.areaRow(win, MAP).getByRole("button", { name: "Share", exact: true }).click();
    await win.getByRole("menuitem", { name: /^Share .* now$/ }).click();
    const d2 = dialog();
    await until(async () => /to share/.test(await d2.innerText()), 120000, 2000);
    await shareButton(d2).click();
    const done2 = await until(async () => /Shared \d+ files?\./.test(await d2.innerText()), 180000, 2000);
    check("A: a second Share goes out while B has paused", Boolean(done2), null);
    await d2.getByRole("button", { name: "Close" }).click().catch(() => {});
    signal("shared-2");
    await waitFor("share-b-done", 360000).catch(() => {});
    await shot("share-end");
  } else {
    // B has changed a file A shares too, so it will be a conflict.
    L.write(path.join(own, MAP), "tiles.txt", "B:s version\n");
    await waitFor("shared-1", 600000);
    await L.openBridge(win, name);
    const feed = win.locator("section[aria-label='What changed']");
    const seen = await until(async () => { const t = await feed.innerText().catch(() => ""); return t.includes(note) ? t : null; }, 180000, 3000);
    check("B sees what changed, with A's note, without doing anything", Boolean(seen), seen ? seen.replace(/\n+/g, " | ").slice(0, 300) : null);
    check("B: the list does not name the held-back secret-looking file", Boolean(seen) && !/\.env/.test(seen), null);
    await shot("share-feed");

    // Bring the files into the folder: new files come in, the conflict keeps B's version unless B chooses otherwise.
    await L.areaRow(win, MAP).getByRole("button", { name: "Bring into my folder" }).click();
    const d = dialog();
    const conflict = d.locator("li.is-conflict").first();
    const listed = await until(async () => (await conflict.count()) === 1, 120000, 2000);
    check("B: a file B changed too is shown as a conflict", Boolean(listed), (await d.innerText()).replace(/\n+/g, " | ").slice(0, 300));
    const keepsMine = listed ? await conflict.getByLabel(/Keep mine/).isChecked() : false;
    check("B: the conflict keeps B's version by default", keepsMine, null);
    await shot("share-bring");
    await d.getByRole("button", { name: /^Bring \d+ files? into my folder$/ }).click();
    const result = await until(async () => { const t = await d.innerText(); return /Brought \d+ files?/.test(t) ? t : null; }, 120000, 2000);
    await d.getByRole("button", { name: "Close" }).click().catch(() => {});
    const dir = path.join(own, MAP);
    check("B: the file with a space came into B's folder", Boolean(result) && L.read(dir, "Karta ett.txt") === BODY_SPACE, result ? "brought" : null);
    check("B: B's own version of the conflicting file is kept", L.read(dir, "tiles.txt") === "B:s version\n", L.read(dir, "tiles.txt"));
    check("B: the held-back secret-looking file never arrived", L.read(dir, ".env") === null, null);

    // Pause incoming: A's next Share is held back until B catches up.
    const pause = win.getByRole("group", { name: "Pause incoming" });
    await pause.getByRole("button", { name: "Pause incoming" }).click();
    await pause.getByRole("button", { name: "Catch up" }).waitFor({ timeout: 30000 });
    signal("b-paused");
    await waitFor("shared-2", 600000);
    const waiting = await until(async () => { const t = await pause.innerText(); return /1 change waiting/.test(t) ? t : null; }, 180000, 3000);
    check("B: the paused window counts the Share that is waiting", Boolean(waiting), waiting ? waiting.replace(/\n+/g, " | ") : await pause.innerText());
    const inFeed = /senare\.txt/.test(await feed.innerText().catch(() => ""));
    const inOwn = L.read(dir, "senare.txt") !== null;
    const inMirror = L.read(path.join(L.workspace("b") || "", MAP), "senare.txt") !== null;
    check("B: the waiting Share is not in What changed while paused", !inFeed && !inOwn, { inFeed, inOwn, inMirror });
    await pause.getByRole("button", { name: "Catch up" }).click();
    const caught = await until(async () => /senare\.txt/.test(await feed.innerText().catch(() => "")), 90000, 2000);
    check("B: Catch up shows the Share that was held back", Boolean(caught), null);
    await shot("share-b-end");
    signal("share-b-done");
  }
};
