import { isSecretPath } from "../tool-engine/guard";
import { builtinExclusion } from "./sync-policy";

// Files that hold passwords, keys or tokens, by name: .env files (not .env.example), private keys, credential files and
// folders. No agent is given one, whatever it may read, and none is named to the Manager. A secret under an ordinary
// name is not recognised, and a command an agent runs can still open any file the command can reach.
export function isSecretFile(rel: string): boolean {
  const clean = rel.replace(/\\/g, "/").replace(/\/+$/, "");
  return isSecretPath(clean) || builtinExclusion(clean) === "secret" || builtinExclusion(clean.split("/").pop() ?? "") === "secret";
}

// The same rule for Claude Code when it works directly in the folder: Read rules, which it also applies to Grep and
// Glob (Claude Code docs, permissions, checked 2026-12-29). Bare names match at any depth. A "!" rule carves its file
// out of the rules before it, so it comes after them.
export const CLAUDE_SECRETS_DENIED = [
  ...[".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.p8", "*.ppk", "*.jks", "*.keystore", "*.kdbx", "*.tfstate", "*.tfstate.*",
    "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", ".npmrc", ".pypirc", ".netrc", "_netrc", ".git-credentials", ".secrets",
    "credentials", "credentials.json", "secret.json", "secret.yml", "secret.yaml", "secret.toml", "secrets.json", "secrets.yml", "secrets.yaml", "secrets.toml",
    "service-account*.json", ".ssh/**", ".aws/**", ".gnupg/**", ".azure/**", ".kube/**", ".docker/**"].map((p) => `Read(${p})`),
  "Read(!.env.example)", "Read(!.env.sample)", "Read(!.env.template)",
];
