import { describe, expect, it } from "vitest";
import { downloadPageUrl, isUnderBase, ManifestError, parseManifest, parseUpdateConfig, platformKey } from "./manifest.js";

const FEED = "https://updates.example/app";
const entry = (url: string) => ({ url, signature: "c2ln" });
const manifest = (platforms: unknown, version: unknown = "1.2.3") => JSON.stringify({ version, notes: " Hi ", pub_date: "2026-01-01T00:00:00Z", platforms });

describe("update config", () => {
  it("accepts a valid config and trims the feed URL", () => {
    expect(
      parseUpdateConfig(JSON.stringify({ channel: "test", feedUrl: `${FEED}/test/`, downloadBase: `${FEED}/`, publicKey: " key " })),
    ).toEqual({ channel: "test", feedUrl: `${FEED}/test`, downloadBase: FEED, publicKey: "key" });
  });

  it("accepts the customer app's own channel, only with its own feed", () => {
    // What the release workflow builds into the customer app Orqestra (tools/releasing/prepare-release.mjs).
    const commercial = { channel: "commercial", feedUrl: `${FEED}/commercial`, downloadBase: FEED, publicKey: "key" };
    expect(parseUpdateConfig(JSON.stringify(commercial))).toEqual(commercial);
    expect(parseUpdateConfig(JSON.stringify({ ...commercial, feedUrl: FEED }))).toBeNull();
    expect(parseUpdateConfig(JSON.stringify({ channel: "stable", feedUrl: `${FEED}/commercial`, downloadBase: FEED, publicKey: "key" }))).toBeNull();
  });

  it("rejects a bad channel, a non-HTTPS feed, and malformed input", () => {
    const ok = { channel: "stable", feedUrl: FEED, downloadBase: FEED, publicKey: "" };
    expect(parseUpdateConfig(JSON.stringify(ok))).not.toBeNull();
    expect(parseUpdateConfig(JSON.stringify({ ...ok, channel: "beta" }))).toBeNull();
    expect(parseUpdateConfig(JSON.stringify({ ...ok, feedUrl: "http://updates.example/app" }))).toBeNull();
    expect(parseUpdateConfig(JSON.stringify({ ...ok, downloadBase: "http://updates.example/app" }))).toBeNull();
    expect(parseUpdateConfig(JSON.stringify({ ...ok, downloadBase: undefined }))).toBeNull();
    expect(parseUpdateConfig(JSON.stringify({ ...ok, publicKey: 1 }))).toBeNull();
    expect(parseUpdateConfig("{")).toBeNull();
    expect(parseUpdateConfig("null")).toBeNull();
  });
});

describe("platform keys", () => {
  it("maps supported platforms and nothing else", () => {
    expect(platformKey("win32", "x64")).toBe("windows-x86_64");
    expect(platformKey("darwin", "arm64")).toBe("darwin-aarch64");
    expect(platformKey("darwin", "x64")).toBe("darwin-x86_64");
    expect(platformKey("win32", "arm64")).toBeNull();
    expect(platformKey("linux", "x64")).toBeNull();
  });
});

describe("update file URLs", () => {
  it("allows only HTTPS URLs below the download address", () => {
    expect(isUnderBase(`${FEED}/App_1.2.3.exe`, FEED)).toBe(true);
    expect(isUnderBase(`${FEED}/test/App_1.2.3.exe`, FEED)).toBe(true);
    for (const bad of [
      "http://updates.example/app/a.exe",
      "https://evil.example/app/a.exe",
      "https://updates.example.evil.example/app/a.exe",
      "https://updates.example/other/a.exe",
      "https://updates.example/application/a.exe",
      "https://updates.example/app/../other/a.exe",
      "https://updates.example/app/%2e%2e/other/a.exe",
      "https://user@updates.example/app/a.exe",
      "https://updates.example:8443/app/a.exe",
      "not a url",
    ]) {
      expect(isUnderBase(bad, FEED), bad).toBe(false);
    }
  });

  it("does not treat a sibling path as below the base", () => {
    expect(isUnderBase(`${FEED}/a.exe`, `${FEED}/test`)).toBe(false);
    expect(isUnderBase(`${FEED}/test/a.exe`, `${FEED}/test`)).toBe(true);
  });
});

describe("latest.json", () => {
  it("parses a valid manifest", () => {
    const parsed = parseManifest(manifest({ "windows-x86_64": entry(`${FEED}/a.exe`) }), FEED);
    expect(parsed).toEqual({
      version: "1.2.3",
      notes: "Hi",
      pubDate: "2026-01-01T00:00:00Z",
      platforms: { "windows-x86_64": entry(`${FEED}/a.exe`) },
    });
  });

  it("rejects malformed manifests", () => {
    expect(() => parseManifest("<html>", FEED)).toThrow(/JSON/);
    expect(() => parseManifest("[]", FEED)).toThrow();
    expect(() => parseManifest(manifest({}, "1.2"), FEED)).toThrow(/version/);
    expect(() => parseManifest(manifest(null), FEED)).toThrow(/platforms/);
    expect(() => parseManifest(manifest({ "windows-x86_64": { url: `${FEED}/a.exe` } }), FEED)).toThrow(/invalid/);
    expect(() => parseManifest(manifest({ "windows-x86_64": { url: `${FEED}/a.exe`, signature: "" } }), FEED)).toThrow(/invalid/);
  });

  it("rejects a manifest that points outside the update site", () => {
    expect(() => parseManifest(manifest({ "windows-x86_64": entry("https://evil.example/a.exe") }), FEED)).toThrow(/outside the release downloads/);
  });

  // The updater tells the person to check the connection only for "unreadable"; the others need a new version by hand.
  it("says why a manifest cannot be used", () => {
    const reason = (raw: string, base = FEED) => {
      try {
        parseManifest(raw, base);
      } catch (error) {
        return error instanceof ManifestError ? error.reason : "other";
      }
      return "parsed";
    };
    expect(reason("<html>Sign in to the Wi-Fi</html>")).toBe("unreadable");
    expect(reason("[]")).toBe("invalid");
    expect(reason(manifest({}, "1.2"))).toBe("invalid");
    expect(reason(manifest({ "windows-x86_64": { url: `${FEED}/a.exe` } }))).toBe("invalid");
    // The release downloads moved: an app built with the old address refuses the new one.
    expect(reason(manifest({ "windows-x86_64": entry("https://github.com/o/new-releases/releases/download/v2/a.exe") }), "https://github.com/o/app/releases/download")).toBe("untrusted");
  });
});

describe("download page", () => {
  it("is published next to each channel's latest.json", () => {
    for (const feedUrl of ["https://updates.example/app", "https://updates.example/app/test", "https://updates.example/app/commercial"]) {
      expect(downloadPageUrl({ channel: "stable", feedUrl, downloadBase: FEED, publicKey: "k" })).toBe(`${feedUrl}/downloads.html`);
    }
  });
});
