import crypto from "node:crypto";
import { gitCommit, gitPush, gitState, insideGitFolder, MAX_COMMIT_FILES, type GitRunner, type GitState } from "../access/git";
import { liveExclusion, WITHHELD_TEXT, type LiveWithheld } from "./live-filter";

// "Publish to GitHub": the builder's own working folder is the git folder (the live copy is fed FROM it and
// never written back), so publishing is a commit and a push of what changed there, the same git the
// Commit and Push buttons use (access/git.ts: the user's own sign-in, hooks off, never a force-push).
// Nothing is sent without a preview the builder approved: the commit is made only with approved === true and
// the token of the preview, and the token changes when the files change, so what is approved is what is
// pushed. Files the live filter holds back (keys, notes, build output) are never part of it; .git never is.

export interface PublishFile { path: string; status: "new" | "changed" | "deleted"; added: number | null; removed: number | null }
export interface PublishPreview { state: GitState; files: PublishFile[]; held: { path: string; why: LiveWithheld; text: string }[]; token: string; summary: string }

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export class LivePublisher {
  constructor(private readonly git: GitRunner) {}

  async preview(folder: string): Promise<PublishPreview> {
    const state = await gitState(this.git, folder);
    if (!state.repo) return { state, files: [], held: [], token: "", summary: state.problem ?? "This folder is not a git repository, so there is nothing to publish." };
    // A rename is shown as one file gone and one new: with -z git would otherwise give the old name as an entry of its own.
    const st = await this.git(folder, ["status", "--porcelain=v1", "-z", "-uall", "--no-renames"]);
    // Never a preview of only some of the files: what is approved is what is pushed.
    if (st.code !== 0) throw new Error(`git could not list the changed files: ${st.out.trim()}`);
    if (st.stdout === null) throw new Error("There are too many changed files to list here. Commit them with git instead.");
    const numstat = await this.git(folder, ["diff", "--numstat", "--no-renames", "HEAD"]);
    const counts = new Map<string, { a: number | null; r: number | null }>();
    for (const line of (numstat.stdout ?? "").split("\n")) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (m) counts.set(m[3]!, { a: m[1] === "-" ? null : Number(m[1]), r: m[2] === "-" ? null : Number(m[2]) });
    }
    const files: PublishFile[] = [];
    const held: PublishPreview["held"] = [];
    for (const entry of st.stdout.split("\0")) {
      if (entry.length < 4) continue;
      const code = entry.slice(0, 2);
      const rel = entry.slice(3).replace(/\\/g, "/");
      if (insideGitFolder(rel)) continue;
      const why = liveExclusion(rel);
      if (why) {
        held.push({ path: rel, why, text: WITHHELD_TEXT[why] });
        continue;
      }
      const status: PublishFile["status"] = code.includes("D") ? "deleted" : code === "??" || code.includes("A") ? "new" : "changed";
      const c = counts.get(rel);
      files.push({ path: rel, status, added: c?.a ?? null, removed: c?.r ?? null });
    }
    files.sort((a, b) => (a.path < b.path ? -1 : 1));
    // Only git's answer itself: without a first commit it also writes an error, and the two arrive in either order, which
    // changed the token although no file had.
    const rev = await this.git(folder, ["rev-parse", "HEAD"]);
    const head = rev.code === 0 ? (rev.stdout ?? "").trim() : "";
    const token = files.length ? sha(JSON.stringify({ head, files })) : "";
    const n = (s: PublishFile["status"]) => files.filter((f) => f.status === s).length;
    const summary = files.length ? `${files.length} file${files.length === 1 ? "" : "s"}: ${n("new")} new, ${n("changed")} changed, ${n("deleted")} deleted${held.length ? `. ${held.length} held back (not published).` : "."}` : held.length ? `Nothing to publish. ${held.length} held back.` : "Nothing to publish: GitHub is up to date with this folder.";
    return { state, files, held, token, summary };
  }

  // Commits the previewed files and pushes the branch. approved must be exactly true and the token the one the
  // builder was shown; otherwise nothing is done.
  async publish(folder: string, approved: unknown, token: unknown, message: unknown): Promise<{ commit: string; branch: string | null; pushed: string | null }> {
    if (approved !== true) throw new Error("Nothing is published until you approve the summary.");
    const now = await this.preview(folder);
    if (!now.token || token !== now.token) throw new Error("The files changed since you looked. Check the summary again, then approve.");
    if (now.files.length > MAX_COMMIT_FILES) throw new Error(`These are ${now.files.length} files, and at most ${MAX_COMMIT_FILES} can be published from here at a time. Nothing was published. Commit and push them with git instead.`);
    const c = await gitCommit(this.git, folder, now.files.map((f) => f.path), message);
    const p = await gitPush(this.git, folder);
    return { commit: c.commit, branch: c.branch, pushed: p.branch };
  }
}
