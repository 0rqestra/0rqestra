import { describe, expect, it } from "vitest";
import { applyAppName, type NamedApp, type PinnedPath } from "./app-name";

// Like Electron: a path that was never set follows the app's name; one that was set stays.
function fakeApp(initialName: string) {
  let name = initialName;
  const set = new Map<PinnedPath, string>();
  const calls: string[] = [];
  const app: NamedApp = {
    getName: () => name,
    setName: (next) => {
      calls.push(`setName ${next}`);
      name = next;
    },
    getPath: (key) => set.get(key) ?? `/AppSupport/${name}`,
    setPath: (key, dir) => {
      calls.push(`setPath ${key}`);
      set.set(key, dir);
    },
  };
  return { app, calls };
}

describe("applyAppName", () => {
  it("renames the app and keeps both data folders where they were", () => {
    const { app } = fakeApp("@0rqestra/desktop");
    applyAppName(app, "Orqestra Dev");
    expect(app.getName()).toBe("Orqestra Dev");
    expect(app.getPath("userData")).toBe("/AppSupport/@0rqestra/desktop");
    expect(app.getPath("sessionData")).toBe("/AppSupport/@0rqestra/desktop");
  });

  it("keeps a folder that was already chosen, such as a test run's own", () => {
    const { app } = fakeApp("@0rqestra/desktop-commercial");
    app.setPath("userData", "/tmp/smoke-run");
    applyAppName(app, "Orqestra");
    expect(app.getPath("userData")).toBe("/tmp/smoke-run");
    expect(app.getPath("sessionData")).toBe("/AppSupport/@0rqestra/desktop-commercial");
  });

  it("does nothing when the name is already right or empty", () => {
    const same = fakeApp("Orqestra");
    applyAppName(same.app, "Orqestra");
    expect(same.calls).toEqual([]);
    const empty = fakeApp("@0rqestra/desktop");
    applyAppName(empty.app, "");
    expect(empty.calls).toEqual([]);
  });
});
