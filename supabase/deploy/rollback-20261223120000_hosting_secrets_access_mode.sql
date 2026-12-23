-- Takes back 20261223120000_hosting_secrets_access_mode.sql: both functions are marked STABLE again, as 20261222120000 made them. Hosted apps can then not be
-- started on Dev, so turn hosting off first (private.hosting_settings.enabled).
alter function public.hosting_secrets_for_project(text, uuid, text) stable;
alter function public.hosting_secrets_list(text, uuid) stable;
