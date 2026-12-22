-- Rollback of supabase/migrations/20261218143256_live_view.sql (the file was supabase/proposed/20261216100000_live_view.sql until
-- 2026-12-20). NOT a migration: run by hand, only if that migration was
-- applied and must be undone. It removes everything the migration added and nothing else: the live view stops working
-- (apps show "the live view's database update is missing"), files, sync, tasks and reservations are untouched.
--
-- What is lost: every comment, idea and proposed edit in live_notes, and each project's live mode (it is "off" again
-- if the migration is applied later). Export first if the notes matter:
--   copy (select * from public.live_notes order by created_at) to stdout with csv header;   -- from psql, client side
--
-- Safe to run more than once.

begin;
drop function if exists public.decide_live_note(uuid, integer, text, text, text[], text);
drop function if exists public.add_live_note(uuid, text, text, integer, text, text, text);
drop function if exists public.set_live_mode(uuid, text);
drop function if exists private.announce_live_change(uuid);
drop function if exists private.is_live_builder(uuid);
drop table if exists public.live_notes;
alter table public.shared_projects drop column if exists live_signal_at;
alter table public.shared_projects drop column if exists live_mode;
commit;

-- Check afterwards (read-only): select to_regclass('public.live_notes');  -- null
