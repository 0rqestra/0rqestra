import { describe, expect, it } from "vitest";
import { entriesFor, parseShare } from "./share-entries";

const row = (o: Record<string, unknown> = {}) => ({ id: "1", area_key: "characters", user_id: "u", user_name: "Edwin", note: "added hat", files: ["characters/hero.png"], removed_count: 1, held_count: 2, transport: "cloud", verified: false, task_keys: [], created_at: "2026-12-20T10:00:00Z", ...o });

describe("the what-changed list", () => {
  it("reads a row into who, when, area, note and file names, and keeps nothing else", () => {
    expect(parseShare(row())).toEqual({ id: "1", areaKey: "characters", userId: "u", name: "Edwin", note: "added hat", files: ["characters/hero.png"], removed: 1, held: 2, unnamed: 0, transport: "cloud", ref: null, commit: null, verified: false, taskKeys: [], at: "2026-12-20T10:00:00Z" });
    expect(parseShare(row({ transport: "github", ref: "0rqestra/share/characters/edwin", commit: "abc1234" }))).toMatchObject({ transport: "github", ref: "0rqestra/share/characters/edwin", commit: "abc1234" });
    expect(parseShare({ id: 5 })).toBeNull();
    expect(parseShare(row({ user_name: "" }))!.name).toBe("A teammate");
  });

  it("shows only relative project paths (spaces are fine), so a row with an absolute or local path never shows it", () => {
    const hostile = ["ok/hat.png", "C:\\Users\\me\\x.png", "/home/me/y.png", "../z.png", "~/q.png", "a".repeat(301)];
    expect(parseShare(row({ files: hostile }))!.files).toEqual(["ok/hat.png"]);
    expect(parseShare(row({ files: ["Sprite Sheet.png", "Chapter 1/Intro (draft).docx", "åäö/hatt.png", "a:b.png", "a\\b.png"] }))!.files).toEqual(["Sprite Sheet.png", "Chapter 1/Intro (draft).docx", "åäö/hatt.png"]);
  });

  it("lists the newest first, for one area or all", () => {
    const list = [parseShare(row({ id: "a", created_at: "2026-12-20T09:00:00Z" }))!, parseShare(row({ id: "b", created_at: "2026-12-20T11:00:00Z" }))!, parseShare(row({ id: "c", area_key: "map", created_at: "2026-12-20T10:00:00Z" }))!];
    expect(entriesFor(list).map((s) => s.id)).toEqual(["b", "c", "a"]);
    expect(entriesFor(list, "characters").map((s) => s.id)).toEqual(["b", "a"]);
    expect(entriesFor(undefined)).toEqual([]);
  });
});
