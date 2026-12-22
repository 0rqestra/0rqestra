-- Takes back 20261222120000_hosting_secrets.sql. The Vault secrets go with their rows (the trigger), so run this BEFORE dropping anything else, and keep the
-- order: this one first. Nothing here touches another table's data.
delete from public.hosting_secrets;
drop function if exists public.hosting_secrets_for_project(text, uuid, text);
drop function if exists public.hosting_secrets_list(text, uuid);
drop function if exists public.hosting_secret_delete(text, text, uuid);
drop function if exists public.hosting_secret_set(text, text, text, uuid);
drop function if exists private.hosting_secret_target(text, uuid);
drop function if exists private.hosting_secret_name_ok(text);
drop table if exists public.hosting_secrets;
drop function if exists private.hosting_secret_forget();
delete from public.hosting_audit where event in ('secret_set', 'secret_removed');
alter table public.hosting_audit drop constraint if exists hosting_audit_event_check;
alter table public.hosting_audit add constraint hosting_audit_event_check check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all', 'shared_request'));
