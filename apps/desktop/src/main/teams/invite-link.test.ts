import { describe, expect, it } from "vitest";
import { buildInviteLink, inviteLinkBase, parseInviteLink } from "./invite-link";

describe("invite links", () => {
  it("keeps the code after # so it never reaches a server log", () => {
    const link = buildInviteLink("https://web.example.org", "1A2B3C-4D5E6F-7A8B9C-0D1E2F");
    expect(link).toBe("https://web.example.org/app/#join=1A2B3C-4D5E6F-7A8B9C-0D1E2F");
    expect(new URL(link!).search).toBe("");
    expect(buildInviteLink(null, "1A2B3C-4D5E6F-7A8B9C-0D1E2F")).toBeNull();
  });

  it("takes only the address of a site as the base", () => {
    expect(inviteLinkBase("https://web.example.org/app/?x=1")).toBe("https://web.example.org");
    expect(inviteLinkBase("http://localhost:8787")).toBe("http://localhost:8787");
    for (const bad of ["http://web.example.org", "https://user:pw@web.example.org", "javascript:alert(1)", "web.example.org", "", undefined]) expect(inviteLinkBase(bad)).toBeNull();
  });

  it("reads the code from a pasted link, or from the code itself, and from nothing else", () => {
    const code = "1A2B3C-4D5E6F-7A8B9C-0D1E2F";
    expect(parseInviteLink(`https://web.example.org/app/#join=${code}`)).toBe(code);
    expect(parseInviteLink(`  https://web.example.org/app/#join=${code.toLowerCase()}  `)).toBe(code);
    expect(parseInviteLink(code)).toBe(code);
    expect(parseInviteLink(code.replace(/-/g, ""))).toBe(code.replace(/-/g, ""));
    expect(parseInviteLink("https://web.example.org/app/")).toBeNull();
    expect(parseInviteLink("hello")).toBeNull();
    expect(parseInviteLink(undefined)).toBeNull();
  });
});
