import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { quit: vi.fn() } }));
import { reportWork } from "../../desktop/src/main/quit-guard";
import { guardLeaving, type LeavingPage } from "./leave-guard";

function page() {
  let listener: ((event: { preventDefault(): void; returnValue: unknown }) => void) | null = null;
  const target: LeavingPage & { leave(): { asked: boolean; returnValue: unknown } } = {
    addEventListener: (_type, handler) => { listener = handler; },
    leave: () => {
      const event = { asked: false, returnValue: undefined as unknown, preventDefault() { this.asked = true; } };
      listener!(event);
      return { asked: event.asked, returnValue: event.returnValue };
    },
  };
  return target;
}

describe("closing the web app's tab while work is going on", () => {
  it("asks only while a team or a reply works in this tab", () => {
    let text: string | null = null;
    const tab = page();
    guardLeaving(tab, () => text);
    expect(tab.leave()).toEqual({ asked: false, returnValue: undefined });
    text = "A team is working.";
    expect(tab.leave()).toEqual({ asked: true, returnValue: "" });
  });

  it("does not ask when the app reloads itself", () => {
    const tab = page();
    guardLeaving(tab, () => "A reply is being written.");
    tab.__orqestraLeaving = true;
    expect(tab.leave().asked).toBe(false);
  });

  it("counts the same work as the desktop app's question before it quits", () => {
    const tab = page();
    guardLeaving(tab);
    expect(tab.leave().asked).toBe(false);
    const stop = reportWork(() => ({ replies: 1 }));
    expect(tab.leave().asked).toBe(true);
    stop();
    expect(tab.leave().asked).toBe(false);
  });

  it("is wired in the web app, and the app's own reloads say so first", () => {
    // Windows checks the files out with CRLF line endings.
    const read = (file: string) => readFileSync(path.join(__dirname, file), "utf8").replace(/\r\n/g, "\n");
    expect(read("web-main.ts")).toContain("guardLeaving(globalThis as unknown as LeavingPage);");
    const ui = read("../../desktop/src/ui/App.jsx");
    expect(ui).toContain("function reloadOnPurpose(){window.__orqestraLeaving=true;window.location.reload();}");
    expect(ui).toContain("if(bound==='swap'){saveBlocked=true;reloadOnPurpose();return;}");
    expect(ui).toContain("if(reload){saveBlocked=true;reloadOnPurpose();return;}");
    expect(ui).toContain("autoFocus onClick={reloadOnPurpose}>Use here</button>");
    expect(ui).not.toMatch(/saveBlocked=true;window\.location\.reload\(\)/);
  });
});
