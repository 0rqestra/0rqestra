import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { forgetProblems, noteMainError, noteProblem, recentProblems } from "./problem-log";

afterEach(() => forgetProblems());

describe("the app's problem log", () => {
  it("keeps the newest first, counts a repeat once, and keeps at most 20", () => {
    noteProblem("The window stopped (crashed) and was reloaded", "", 1);
    noteProblem("The window stopped (crashed) and was reloaded", "", 2);
    noteProblem("The window stopped responding", "", 3);
    expect(recentProblems()).toEqual([
      { at: 3, what: "The window stopped responding", where: "", count: 1 },
      { at: 2, what: "The window stopped (crashed) and was reloaded", where: "", count: 2 },
    ]);
    for (let i = 0; i < 30; i += 1) noteProblem(`problem ${i}`, "", 10 + i);
    expect(recentProblems()).toHaveLength(20);
    expect(recentProblems()[0]?.what).toBe("problem 29");
  });

  it("ignores an empty note, and cuts a long one", () => {
    noteProblem("   ");
    expect(recentProblems()).toEqual([]);
    noteProblem("x".repeat(2000), "y".repeat(2000));
    expect(recentProblems()[0]?.what).toHaveLength(500);
    expect(recentProblems()[0]?.where).toHaveLength(600);
  });

  it("names an error in the app with its message and where it happened", () => {
    const error = new Error("Cannot read properties of undefined (reading 'id')");
    error.stack = `Error: Cannot read properties of undefined (reading 'id')\n    at load (file:///app/main.js:10:5)\n    at run (file:///app/main.js:20:3)\n    at a\n    at b`;
    noteMainError(error, 5);
    noteMainError("plain text", 6);
    expect(recentProblems()).toEqual([
      { at: 6, what: "Error in the app: plain text", where: "", count: 1 },
      {
        at: 5,
        what: "Error in the app: Cannot read properties of undefined (reading 'id')",
        where: "at load (file:///app/main.js:10:5)\nat run (file:///app/main.js:20:3)\nat a",
        count: 1,
      },
    ]);
  });

  it("reaches only the app's own window, on the desktop and on the web, and listens without handling errors", () => {
    const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8");
    const main = read("main.ts");
    const handler = main.slice(main.indexOf('ipcMain.handle("app:problems"'));
    expect(handler.slice(0, 200)).toContain("if (!isFromMainWindow(event))");
    expect(main).toContain('process.on("uncaughtExceptionMonitor", (error) => noteMainError(error));');
    expect(main).not.toMatch(/process\.on\("uncaughtException",/);
    expect(read("../preload/preload.ts")).toContain('getProblems: () => ipcRenderer.invoke("app:problems"),');
    expect(read("../../../web/src/web-main.ts")).toContain('ipcMain.handle("app:problems", () => []);');
  });
});
