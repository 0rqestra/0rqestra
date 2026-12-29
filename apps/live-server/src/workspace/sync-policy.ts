// The workspace server's copy of the built-in sync rules (Universal Workspace phase 4): paths it never
// stores, whoever sends them: credentials (.env files, private keys, credential files and folders),
// dependencies, caches and the app's own folders. The desktop app applies the same rules when sending
// and receiving (apps/desktop/src/main/workspace/sync-policy.ts; a test keeps the two in step), and the
// database applies them to managed workspaces (private.is_syncable_path).

const DEP_DIRS = ["node_modules", "bower_components", "jspm_packages", ".pnpm-store", ".venv", "venv", "__pypackages__", "pods"];
const CACHE_DIRS = [".cache", ".parcel-cache", ".turbo", ".next", ".nuxt", ".svelte-kit", ".angular", ".gradle", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", "__pycache__", ".terraform", "graphify-out"];
const SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker"];
const APP_DIRS = [".git", ".orqestra", ".orqestra-sync", ".hg", ".svn"];

const SECRET_FILES: RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!(example|sample|template|dist)$).+$/,
  /\.(pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx|tfstate)$/,
  /\.tfstate\.[^/]+$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$).*$/,
  /^(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|credentials|credentials\.json|\.secrets|secrets\.(json|ya?ml|toml))$/,
];
const JUNK_FILES: RegExp[] = [/\.pyc$/, /^\.ds_store$/, /^thumbs\.db$/, /^desktop\.ini$/, /^\.eslintcache$/, /\.sw[pox]$/, /^\.#/, /^~\$/, /\.(crdownload|part)$/, /\.orqestra-tmp$/, /~$/];

export type Exclusion = "secret" | "dependency" | "cache" | "app" | "junk";

// Git's own data in any spelling a file system may take for it: any letter case, trailing dots and spaces (Windows),
// its short name (git~1), and characters macOS ignores in a name. The database refuses the same names.
const IGNORED_CHARS = "\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u206a\u206b\u206c\u206d\u206e\u206f\ufeff";
export function isGitName(segment: string): boolean {
  // Every file of the project comes through here, and nearly every name is settled by its first letter.
  if (/^[^.g\u200c-\ufeff]/i.test(segment)) return false;
  return /^(\.git|git~[0-9]+)[. ]*$/.test([...segment.toLowerCase()].filter((c) => !IGNORED_CHARS.includes(c)).join(""));
}

export function builtinExclusion(rel: string): Exclusion | null {
  const parts = rel.toLowerCase().split("/");
  const dirs = parts.slice(0, -1);
  const name = parts[parts.length - 1] ?? "";
  // Also as the last name: git's own data is a file, not a folder, in a submodule or an extra worktree.
  if (parts.some(isGitName)) return "app";
  for (const d of dirs) {
    if (APP_DIRS.includes(d)) return "app";
    if (SECRET_DIRS.includes(d)) return "secret";
    if (DEP_DIRS.includes(d)) return "dependency";
    if (CACHE_DIRS.includes(d)) return "cache";
  }
  if (SECRET_FILES.some((r) => r.test(name))) return "secret";
  if (JUNK_FILES.some((r) => r.test(name))) return "junk";
  return null;
}
