-- Takes back 20261229110000_syncable_path_git.sql: private.is_syncable_path as 20261203220000_workspace_sync.sql made it. No rows are touched, and
-- create or replace keeps the grants. The apps and the workspace server go on refusing the names.
begin;

create or replace function private.is_syncable_path(p text) returns boolean
language sql immutable set search_path = '' as $$
  select private.is_workspace_path(p)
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
