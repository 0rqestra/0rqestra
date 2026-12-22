import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitRunner } from "./git-checkout";
import { LinkStore, SessionStore, type SecretBox } from "./local-store";
import { FakeSupabase } from "./fake-supabase.fixture";
import { LINKS_MISSING, TeamsService } from "./teams-service";

// "Add a teammate" by link: the owner makes a link for a project, it shows in the list, it can be withdrawn, and the person who
// holds it joins with the same call as an email code. Against the stand-in for Supabase (which follows 20261219120000_invite_links.sql).

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-links-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const box: SecretBox = { available: () => true, encrypt: (t) => Buffer.from(t), decrypt: (d) => d.toString() };
const config = () => ({ ok: true as const, config: { url: "https://test.supabase.co", publishableKey: "sb_publishable_test", source: "test" } });

async function person(server: FakeSupabase, name: string, base: string | null = "https://web.example.org") {
  const dir = fs.mkdtempSync(path.join(tmp, "u-"));
  const service = new TeamsService({ config, fetch: server.fetch, sessions: new SessionStore(path.join(dir, "s.bin"), box), links: new LinkStore(path.join(dir, "l.json")), git: gitRunner(() => process.env), emit: () => {}, now: () => server.now, inviteBase: () => base });
  await service.sendCode(`${name}@example.test`, { mode: "register", username: `${name}_user` });
  await service.verifyCode("123456");
  return service;
}
const teamOf = (service: TeamsService, project: string) => service.view().teams.find((t) => t.projects.some((p) => p.id === project))!;

describe("invite links", () => {
  it("shares the project first, then makes a link for it, and lists it with its uses", async () => {
    const server = new FakeSupabase();
    const ann = await person(server, "ann");
    const { invite, view } = await ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking", maxUses: 3 });
    expect(invite.link).toMatch(/^https:\/\/web\.example\.org\/app\/#join=[0-9A-F]{6}(-[0-9A-F]{6}){3}$/);
    expect(invite.shareText).toContain(invite.link!);
    expect(invite.shareText).toMatch(/3 people/);
    const team = view.teams[0]!;
    expect(team.projects).toHaveLength(1);
    expect(team.projects[0]!.repo).toBeNull();
    expect(team.invites).toEqual([expect.objectContaining({ kind: "link", state: "pending", email: null, uses: 0, maxUses: 3, projectId: team.projects[0]!.id })]);
    // The same project again: no second team.
    await ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking" });
    expect(ann.view().teams).toHaveLength(1);
    expect(ann.view().teams[0]!.invites).toHaveLength(2);
    expect(ann.inviteText(invite.id)).toBe(invite.shareText);
  });

  it("gives the code itself when no web address is set, so it can be pasted under Join with an invite code", async () => {
    const server = new FakeSupabase();
    const ann = await person(server, "ann", null);
    const { invite } = await ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking" });
    expect(invite.link).toBeNull();
    expect(invite.shareText).toContain(invite.code);
  });

  it("lets the person with the link join with the same call as an email code, once, and not again when used up", async () => {
    const server = new FakeSupabase();
    const ann = await person(server, "ann");
    const { invite } = await ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking", maxUses: 1 });
    const bo = await person(server, "bo");
    const joined = await bo.acceptInvite(invite.code);
    expect(joined.teams[0]!.projects.map((p) => p.name)).toEqual(["Padel booking"]);
    expect(joined.teams[0]!.isOwner).toBe(false);
    await ann.refresh();
    expect(teamOf(ann, ann.view().teams[0]!.projects[0]!.id).invites[0]).toMatchObject({ state: "used", uses: 1 });
    const cy = await person(server, "cy");
    await expect(cy.acceptInvite(invite.code)).rejects.toThrow(/already been used/);
  });

  it("withdraws a link, and then it cannot be used", async () => {
    const server = new FakeSupabase();
    const ann = await person(server, "ann");
    const { invite } = await ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking" });
    const view = await ann.revokeInvite(invite.id);
    expect(view.teams[0]!.invites[0]).toMatchObject({ kind: "link", state: "revoked" });
    const bo = await person(server, "bo");
    await expect(bo.acceptInvite(invite.code)).rejects.toThrow(/withdrawn/);
  });

  it("refuses a project that shares its team with others, and anyone but the owner", async () => {
    const server = new FakeSupabase();
    const ann = await person(server, "ann");
    await ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking" });
    const team = ann.view().teams[0]!;
    server.projects.push({ id: crypto.randomUUID(), team_id: team.id, name: "Second", repo_owner: null, repo_name: null, repo_key: null });
    await ann.refresh();
    await expect(ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking" })).rejects.toThrow(/shares its team with other projects/);
    const bo = await person(server, "bo");
    await expect(bo.createInviteLink({ localProjectId: "proj-b", name: "x", maxUses: 11 })).rejects.toThrow(/1 to 10 people/);
  });

  it("says so when the server has not got the migration, and still lists the team's invitations", async () => {
    const server = new FakeSupabase();
    server.linksMissing = true;
    const ann = await person(server, "ann");
    await expect(ann.createInviteLink({ localProjectId: "proj-a", name: "Padel booking" })).rejects.toThrow(LINKS_MISSING);
    // Nothing was shared for nothing.
    expect(ann.view().teams).toHaveLength(0);
    // Email invitations keep working: the listing falls back to the columns an older server has.
    await ann.createTeam("Study group");
    const team = ann.view().teams[0]!;
    const { invite } = await ann.createInvite(team.id, "bo@example.test");
    expect(ann.view().teams[0]!.invites).toEqual([expect.objectContaining({ id: invite.id, kind: "email", email: "bo@example.test", maxUses: 1 })]);
  });
});
