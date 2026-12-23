// Areas, both users (run.sh areas): the owner (A) lets the app suggest areas from the folders (rules only, no model), approves them,
// focuses one and asks for help in it; B sees the areas and the "needs help" mark without doing anything.
// "Focus here" only tells A's own Manager what to focus on and is not sent to anyone, so what B sees is the "needs help" mark.
const path = require("path");
const L = require("../lib.cjs");

module.exports = async ({ inst, win, shot, log, check, signal, waitFor, until }) => {
  const { name } = L.project();
  const help = `Hjälp med kartan ${L.RUN}`;
  await win.waitForTimeout(5000);
  if (inst === "a") {
    // Two top-level folders in the linked Cloud mirror (link.path, which AreaProposer scans) are enough for the rules to see a split.
    const ws = await until(async () => L.workspace("a"), 60000, 1000);
    log("workspace mirror found", Boolean(ws));
    if (!ws) throw new Error("A has no linked workspace mirror for the shared project");
    L.write(path.join(ws, "map"), "tiles.txt", "kartor\n");
    L.write(path.join(ws, "docs"), "readme.txt", "dokument\n");
    await L.openBridge(win, name);
    const section = win.locator("section[aria-label=Areas]");
    const suggest = section.getByRole("button", { name: /^Suggest (a new split|areas)$/ }).first();
    check("A: the owner is offered Suggest areas", Boolean(await suggest.waitFor({ timeout: 60000 }).then(() => true, () => false)), null);
    await suggest.click();
    const group = win.getByRole("group", { name: "Suggest areas" });
    await group.getByRole("button", { name: "Suggest areas", exact: true }).click();
    const names = win.locator("input[aria-label^='Name of the area']");
    const found = await until(async () => (await names.count()) >= 2 && /Suggested from your folders/.test(await group.innerText()), 60000, 1500);
    check("A: areas are suggested from the folders, by rules and without a model", Boolean(found), await names.count());
    await shot("areas-suggested");
    await group.getByRole("button", { name: "Approve and save" }).click();
    const rows = await until(async () => { const r = await section.locator("li.area-row .area-name").allInnerTexts(); return r.length >= 2 && !(await win.locator("input[aria-label^='Name of the area']").count()) ? r : null; }, 60000, 1500);
    check("A: the approved areas are listed", Boolean(rows), rows);
    signal("areas-approved");

    // Focus here: local to A's computer.
    const map = L.areaRow(win, "map");
    await map.getByRole("button", { name: "Focus here" }).click();
    const focused = await until(async () => (await map.getByRole("button", { name: "Focused here" }).count()) === 1, 30000, 1000);
    check("A: Focus here marks the area as focused on this computer", Boolean(focused), null);

    // A asks for help in the area: a mark every member sees.
    await map.getByRole("button", { name: "Notes", exact: true }).click();
    const editor = map.locator(".area-editor");
    await editor.getByLabel("Needs help").check();
    await editor.getByLabel("What help is needed").fill(help);
    await editor.getByRole("button", { name: "Save notes" }).click();
    const mark = await until(async () => { const t = await map.innerText(); return t.includes(`Needs help: ${help}`) ? t : null; }, 60000, 1500);
    check("A: Needs help with a reason shows on the area", Boolean(mark), mark ? "shown" : await map.innerText());
    signal("areas-help");
    await waitFor("areas-b-done", 240000).catch(() => {});
    await shot("areas-end");
  } else {
    await waitFor("areas-approved", 240000);
    await L.openBridge(win, name);
    const section = win.locator("section[aria-label=Areas]");
    const rows = await until(async () => { const r = await section.locator("li.area-row .area-name").allInnerTexts(); return r.length >= 2 ? r : null; }, 120000, 2000);
    check("B sees the areas A approved", Boolean(rows), rows);
    const map = L.areaRow(win, "map");
    const state = await map.innerText().catch(() => "");
    check("B: the area is Free and not focused (Focus here is only on A's computer)", /Free/.test(state) && (await map.getByRole("button", { name: "Focused here" }).count()) === 0, state.replace(/\n+/g, " | "));
    check("B: only the owner can change the split", (await section.getByRole("button", { name: /^Suggest/ }).count()) === 0, null);
    await waitFor("areas-help", 240000);
    const mark = await until(async () => { const t = await L.areaRow(win, "map").innerText(); return t.includes(`Needs help: ${help}`) ? t : null; }, 120000, 3000);
    check("B sees A's Needs help mark on the area without doing anything", Boolean(mark), mark ? "shown" : await L.areaRow(win, "map").innerText());
    await shot("areas-b");
    signal("areas-b-done");
  }
};
