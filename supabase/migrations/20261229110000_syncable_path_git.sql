-- NOT APPLIED ANYWHERE YET. A shared project never holds git's own data, under any spelling of the name.
--
-- private.is_syncable_path refused a path below a .git folder, but not a file with that name (a submodule, an extra
-- worktree) and not the other spellings a file system takes for the same name. The apps and the workspace server
-- refuse the same names (isGitName in apps/desktop/src/main/workspace/sync-policy.ts). Everything else in the function
-- is as 20261203220000_workspace_sync.sql made it; "create or replace" keeps its grants.
--
-- Rows are not touched. A file that is already stored under such a name stays listed until someone removes it
-- (sync_delete_file does not ask this function); it cannot be changed or moved. Count them before applying:
--   select project_id, count(*) from public.workspace_files where not private.is_syncable_path(path) group by 1;
--
-- Safe to run more than once. Take it back: supabase/deploy/rollback-20261229110000_syncable_path_git.sql.
begin;

create or replace function private.is_syncable_path(p text) returns boolean
language sql immutable set search_path = '' as $$
  select private.is_workspace_path(p)
    and translate(lower(p), E'\u200C\u200D\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u206A\u206B\u206C\u206D\u206E\u206F\uFEFF', '') !~ '(^|/)(\.git|git~[0-9]+)[. ]*(/|$)'
    and lower(p) !~ '(^|/)(\.git|\.orqestra|\.orqestra-sync|\.hg|\.svn|\.ssh|\.aws|\.gnupg|\.azure|\.kube|\.docker|node_modules|bower_components|jspm_packages|\.pnpm-store|\.venv|venv|__pypackages__|pods|\.cache|\.parcel-cache|\.turbo|\.next|\.nuxt|\.svelte-kit|\.angular|\.gradle|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|__pycache__|\.terraform|graphify-out)/'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^\.env$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^\.env\.(?!(example|sample|template|dist)$).+$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '\.(pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx|tfstate)$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '\.tfstate\.[^/]+$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$).*$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|credentials|credentials\.json|\.secrets|secrets\.(json|ya?ml|toml))$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '(\.pyc$|^\.ds_store$|^thumbs\.db$|^desktop\.ini$|^\.eslintcache$|\.sw[pox]$|^\.#|^~\$|\.(crdownload|part)$|\.orqestra-tmp$|~$)';
$$;

commit;
