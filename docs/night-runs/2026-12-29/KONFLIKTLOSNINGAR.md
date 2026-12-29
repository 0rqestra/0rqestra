# Så löstes konflikterna i integrationen (2026-12-29)

Alla 32 grenar slogs samman till en för slutkontrollen (`436f09fb`, grenen finns inte på GitHub). Fyra av sammanslagningarna hade konflikter. Nedan visar `git show --remerge-diff` vad som stod i konflikt (raderna med `-`) och vad det blev (utan `-`). Använd det som facit när samma grenar möts igen; filen går inte att applicera med `git apply`.

```diff
===== cc32ddee Merge branch 'split/synk-massradering' into HEAD (merged branch aaafd770 ca5efa47)

diff --git a/apps/live-server/src/workspace/workspace.test.ts b/apps/live-server/src/workspace/workspace.test.ts
remerge CONFLICT (content): Merge conflict in apps/live-server/src/workspace/workspace.test.ts
index 0bed198a..26a8b3cb 100644
--- a/apps/live-server/src/workspace/workspace.test.ts
+++ b/apps/live-server/src/workspace/workspace.test.ts
@@ -65,7 +65,6 @@ describe("workspace store", () => {
     for (const bad of ["../x", "a/../b", "/abs", "a//b", "a\\b", "C:x", ".orqestra/x", "a/./b", "x\u0000", "", "trailing.", "space "]) expect(cleanPath(bad)).toBeNull();
   });
 
-<<<<<<< aaafd770 (Merge branch 'split/beroenden' into HEAD)
   it("never starts a project over because its index cannot be read", async () => {
     const root = path.join(tmp, `s-${crypto.randomUUID()}`);
     const store = new WorkspaceStore(root);
@@ -91,7 +90,8 @@ describe("workspace store", () => {
       await store.remove(P1, rel, f.sha256, ANN);
       expect(() => store.read(P1, rel)).toThrow(/No such file/);
     }
-=======
+  });
+
   it("refuses git's own data in every spelling, as the source and as the target of a move", async () => {
     const store = new WorkspaceStore(path.join(tmp, `s-${crypto.randomUUID()}`));
     await store.ensureProject(P1, 1024 * 1024);
@@ -120,7 +120,6 @@ describe("workspace store", () => {
     expect(new WorkspaceStore(root).list(P1)).toEqual([]);
     expect(fs.existsSync(path.join(dir, "files", "git~1", "old.txt"))).toBe(false);
     for (const bad of ["../x", ".orqestra/x", "/abs"]) await expect(store.remove(P1, bad, f.sha256, null)).rejects.toMatchObject({ code: "bad_path" });
->>>>>>> ca5efa47 (Synk: egna osända ändringar blir ingen konflikt när borttagna filer behålls)
   });
 
   it("keeps projects apart, enforces the quota, refuses stale writes and links", async () => {
diff --git a/supabase/migration-environments.json b/supabase/migration-environments.json
remerge CONFLICT (content): Merge conflict in supabase/migration-environments.json
index 433b86c6..3cb6a2c7 100644
--- a/supabase/migration-environments.json
+++ b/supabase/migration-environments.json
@@ -439,19 +439,17 @@
       ],
       "reason": "Verified delivery, being tried in Dev; Commercial does not have the automatic update yet."
     },
-<<<<<<< aaafd770 (Merge branch 'split/beroenden' into HEAD)
     "20261229100000_cloud_file_conditional_write.sql": {
       "environments": [
         "commercial"
       ],
       "reason": "Cloud runs save a project file only over the version they read; on top of the commercial-only cloud-projects bucket and cloud_worker role (20261215100000_cloud_c1.sql). Proposal: not applied until Philip approves, and only after the worker that marks its deletes is deployed."
-=======
+    },
     "20261229110000_syncable_path_git.sql": {
       "environments": [
         "dev",
         "commercial"
       ]
->>>>>>> ca5efa47 (Synk: egna osända ändringar blir ingen konflikt när borttagna filer behålls)
     }
   }
 }
===== 5abc5842 Merge branch 'split/godkannande' into HEAD (merged branch 090590fb cab23cb4)

diff --git a/apps/desktop/src/main/access/git.ts b/apps/desktop/src/main/access/git.ts
remerge CONFLICT (content): Merge conflict in apps/desktop/src/main/access/git.ts
index 3eaf9abf..3b81d43d 100644
--- a/apps/desktop/src/main/access/git.ts
+++ b/apps/desktop/src/main/access/git.ts
@@ -38,13 +38,8 @@ export function gitRunner(noHooksDir: string): GitRunner {
     fs.mkdirSync(noHooksDir, { recursive: true });
     const env: NodeJS.ProcessEnv = { ...safeGitEnv(process.env), LC_ALL: "C" };
     // Hooks are off; so are the other settings in the repository that could start a program (git-safety.ts).
-<<<<<<< 090590fb (Merge branch 'split/filer-bibliotek' into HEAD)
-    const refused = readsRepoSettings(args) ? gitSettingsProblemSync(cwd, env) : null;
-    if (refused) return resolve({ code: 1, out: refused, stdout: "" });
-=======
     const refused = gitCommandProblemSync(cwd, env, args);
-    if (refused) return resolve({ code: 1, out: refused });
->>>>>>> cab23cb4 (Förhandsvisning: godkännandet av en datorapp gäller alla skript i package.json)
+    if (refused) return resolve({ code: 1, out: refused, stdout: "" });
     let out = "";
     let child;
     try {
diff --git a/apps/desktop/src/main/github/broker.ts b/apps/desktop/src/main/github/broker.ts
remerge CONFLICT (content): Merge conflict in apps/desktop/src/main/github/broker.ts
index c8b4b003..979bbc27 100644
--- a/apps/desktop/src/main/github/broker.ts
+++ b/apps/desktop/src/main/github/broker.ts
@@ -5,13 +5,9 @@ import os from "node:os";
 import path from "node:path";
 import { builtinExclusion } from "../workspace/sync-policy";
 import { ghEnv, type GhRun } from "./github";
-<<<<<<< 090590fb (Merge branch 'split/filer-bibliotek' into HEAD)
-import { gitSettingsProblemSync, readsRepoSettings, SAFE_GIT_ARGS, safeGitEnv } from "../git-safety";
 import { readStored } from "../stored-json";
-=======
 import { isGitName, plainName } from "../tool-engine/guard";
 import { gitCommandProblemSync, safeGitCommand, safeGitEnv } from "../git-safety";
->>>>>>> cab23cb4 (Förhandsvisning: godkännandet av en datorapp gäller alla skript i package.json)
 
 // The GitHub broker (docs/github-agents-plan.md). Agents never hold a GitHub credential and never run git or gh
 // themselves: the app does their git work here, with the person's own git and gh sign-in, after checking each step
diff --git a/apps/desktop/src/main/workspace/library.ts b/apps/desktop/src/main/workspace/library.ts
remerge CONFLICT (content): Merge conflict in apps/desktop/src/main/workspace/library.ts
index c72db4a2..f015acf1 100644
--- a/apps/desktop/src/main/workspace/library.ts
+++ b/apps/desktop/src/main/workspace/library.ts
@@ -11,15 +11,9 @@ import { isGitName } from "../tool-engine/guard";
 
 export const LIBRARY_LIMITS = { fileBytes: 50_000_000, filesPerAdd: 50, addBytes: 200_000_000, previewBytes: 8_000_000, entries: 2_000 };
 // Not shown and never written: version control and dependency folders, and the app's own state.
-<<<<<<< 090590fb (Merge branch 'split/filer-bibliotek' into HEAD)
-// Whatever the letter case: Windows and macOS open .git when asked for .GIT.
-const HIDDEN = new Set([".git", "node_modules", ".orqestra", ".ds_store", "thumbs.db"]);
-const hidden = (name: string): boolean => HIDDEN.has(name.toLowerCase());
-=======
 // However the name is spelled: Windows and macOS see ".Git" as the same folder, and Windows also a short name for it.
 const HIDDEN = new Set(["node_modules", ".orqestra", ".ds_store", "thumbs.db"]);
 const isKept = (name: string) => isGitName(name) || HIDDEN.has(name.toLowerCase());
->>>>>>> cab23cb4 (Förhandsvisning: godkännandet av en datorapp gäller alla skript i package.json)
 const IMAGE: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
 // Windows forbids these names whatever the extension.
 const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
@@ -35,11 +29,7 @@ export function safeName(raw: unknown): string {
   if (!name || name.length > 200) throw new Error("A name needs 1 to 200 characters.");
   if (name === "." || name === ".." || /[\\/:*?"<>|]/.test(name) || [...name].some((c) => c.charCodeAt(0) < 32)) throw new Error(`"${name}" cannot be used as a name.`);
   if (/[. ]$/.test(name) || RESERVED.test(name)) throw new Error(`"${name}" cannot be used as a name on Windows.`);
-<<<<<<< 090590fb (Merge branch 'split/filer-bibliotek' into HEAD)
-  if (hidden(name)) throw new Error(`"${name}" is kept by Orqestra or your tools.`);
-=======
   if (isKept(name)) throw new Error(`"${name}" is kept by Orqestra or your tools.`);
->>>>>>> cab23cb4 (Förhandsvisning: godkännandet av en datorapp gäller alla skript i package.json)
   return name;
 }
 
@@ -91,11 +81,7 @@ export class ProjectLibrary {
     const { abs } = this.resolve(projectId, rel);
     if (!fs.statSync(abs).isDirectory()) throw new Error("That is not a folder.");
     const entries: LibraryEntry[] = [];
-<<<<<<< 090590fb (Merge branch 'split/filer-bibliotek' into HEAD)
-    const dirents = fs.readdirSync(abs, { withFileTypes: true }).filter((d) => !hidden(d.name) && (d.isFile() || d.isDirectory()));
-=======
     const dirents = fs.readdirSync(abs, { withFileTypes: true }).filter((d) => !isKept(d.name) && (d.isFile() || d.isDirectory()));
->>>>>>> cab23cb4 (Förhandsvisning: godkännandet av en datorapp gäller alla skript i package.json)
     for (const d of dirents.slice(0, LIBRARY_LIMITS.entries)) {
       let st: fs.Stats;
       try { st = fs.statSync(path.join(abs, d.name)); } catch { continue; }
===== 5aefadba Merge branch 'split/git-anrop' into HEAD (merged branch 5abc5842 04c48dd8)

diff --git a/apps/desktop/src/main/access/git.ts b/apps/desktop/src/main/access/git.ts
remerge CONFLICT (content): Merge conflict in apps/desktop/src/main/access/git.ts
index 2bf9a884..3b81d43d 100644
--- a/apps/desktop/src/main/access/git.ts
+++ b/apps/desktop/src/main/access/git.ts
@@ -39,11 +39,7 @@ export function gitRunner(noHooksDir: string): GitRunner {
     const env: NodeJS.ProcessEnv = { ...safeGitEnv(process.env), LC_ALL: "C" };
     // Hooks are off; so are the other settings in the repository that could start a program (git-safety.ts).
     const refused = gitCommandProblemSync(cwd, env, args);
-<<<<<<< 5abc5842 (Merge branch 'split/godkannande' into HEAD)
     if (refused) return resolve({ code: 1, out: refused, stdout: "" });
-=======
-    if (refused) return resolve({ code: 1, out: refused });
->>>>>>> 04c48dd8 (Git: appens egna anrop stannar i projektets repo)
     let out = "";
     let child;
     try {
diff --git a/apps/desktop/src/main/github/broker.ts b/apps/desktop/src/main/github/broker.ts
remerge CONFLICT (content): Merge conflict in apps/desktop/src/main/github/broker.ts
index 79a09691..979bbc27 100644
--- a/apps/desktop/src/main/github/broker.ts
+++ b/apps/desktop/src/main/github/broker.ts
@@ -5,11 +5,8 @@ import os from "node:os";
 import path from "node:path";
 import { builtinExclusion } from "../workspace/sync-policy";
 import { ghEnv, type GhRun } from "./github";
-<<<<<<< 5abc5842 (Merge branch 'split/godkannande' into HEAD)
 import { readStored } from "../stored-json";
 import { isGitName, plainName } from "../tool-engine/guard";
-=======
->>>>>>> 04c48dd8 (Git: appens egna anrop stannar i projektets repo)
 import { gitCommandProblemSync, safeGitCommand, safeGitEnv } from "../git-safety";
 
 // The GitHub broker (docs/github-agents-plan.md). Agents never hold a GitHub credential and never run git or gh
diff --git a/docs/sakerhet-sandlada-git.md b/docs/sakerhet-sandlada-git.md
remerge CONFLICT (content): Merge conflict in docs/sakerhet-sandlada-git.md
index 526ad915..5c3e5d44 100644
--- a/docs/sakerhet-sandlada-git.md
+++ b/docs/sakerhet-sandlada-git.md
@@ -39,11 +39,8 @@ Claude Code startas redan med `--setting-sources user` och `--strict-mcp-config`
   - att en `.git`-fil som pekar på ett annat repo, och ett repo i en mapp ovanför, vägras;
   - att verktygsinställningarna skyddas och återställs.
 - `apps/desktop/src/main/git-nested.test.ts`: att appens git inte startar något från ett repo inuti projektet.
-<<<<<<< 5abc5842 (Merge branch 'split/godkannande' into HEAD)
 - `apps/desktop/src/main/tool-engine/git-folder.test.ts`: att krokar och inställningar i `.git` återställs efter ett kommando, att det git gör i vanligt arbete är kvar, och att detsamma gäller repon inuti projektet.
 - `apps/desktop/src/main/tool-engine/put-back.test.ts`: kommandon som körs samtidigt, och kopiorna av det som tas bort.
-=======
->>>>>>> 04c48dd8 (Git: appens egna anrop stannar i projektets repo)
 - `apps/cloud/src/project-files.test.ts`: att molnet inte publicerar verktygsinställningar.
 
 ## Kvarstående risker
===== 68a9fb74 Merge branch 'split/lagring-rest' into HEAD (merged branch fe5f1cb2 ba0ee54d)

diff --git a/apps/cloud/src/project-files.test.ts b/apps/cloud/src/project-files.test.ts
remerge CONFLICT (content): Merge conflict in apps/cloud/src/project-files.test.ts
index 5b893c8c..ad2aa7c8 100644
--- a/apps/cloud/src/project-files.test.ts
+++ b/apps/cloud/src/project-files.test.ts
@@ -109,7 +109,6 @@ describe.skipIf(process.platform === "win32")("saving a run's work to the projec
     expect(read(project, "new.txt.from-cloud")).toBe("run");
   });
 
-<<<<<<< fe5f1cb2 (Merge branch 'split/prestanda-agent' into HEAD)
   it("never deletes a file that is left out when the run's work is saved, however deep it is", async () => {
     const files = new LocalProjectFiles(path.join(root, "store"));
     const project = path.join(root, "store", "users", USER, "projects", "p");
@@ -191,7 +190,8 @@ describe.skipIf(process.platform === "win32")("saving a run's work to the projec
     expect(await third.restore("r1", 2, work3, digest)).toBe(true);
     expect(await third.publish(USER, "p", work3, "r1")).toEqual({ written: [], deleted: ["again/d.txt", "gone/c.txt"], conflicts: ["closed/b.txt", "file.txt", "linked/a.txt"] });
     for (const f of ["file.txt", "linked/a.txt", "closed/b.txt"]) expect(read(project, f)).toBe("person");
-=======
+  });
+
   it("still saves the rest when the person replaced a folder with a file and the run removed what was in it", async () => {
     const files = new LocalProjectFiles(path.join(root, "store"));
     const project = path.join(root, "store", "users", USER, "projects", "p");
@@ -205,7 +205,6 @@ describe.skipIf(process.platform === "win32")("saving a run's work to the projec
     write(project, "notes", "one file now");
     expect(await files.publish(USER, "p", work, "r1")).toEqual({ written: ["edit.txt"], deleted: [], conflicts: [] });
     expect(read(project, "notes")).toBe("one file now");
->>>>>>> ba0ee54d (Lagringen: en misslyckad skrivning av anslutningar ändrar inte vad appen visar)
   });
 
   it("checkpoints only what changed, per attempt, without links or dependencies, and restores it", async () => {
```
