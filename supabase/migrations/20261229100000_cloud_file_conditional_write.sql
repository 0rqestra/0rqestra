-- Cloud runs save a project file only over the version they read. PROPOSAL, not applied anywhere. Philip approves it before it is
-- applied (supabase/README.md). Deploy the worker first: one from before this change does not mark its deletes, so they would be
-- skipped here.
--
-- A run's work is saved file by file: read the project's file, compare it with the run's base, write. The Storage API has no
-- conditional write (x-upsert: false only looks before the upload, not as the object is saved), so a file saved by somebody else in
-- between was overwritten. The worker now says with each write what it replaces, in the object's own metadata (x-metadata,
-- apps/cloud/src/production.ts, putIf):
--   orq_expect   the ETag of the version it read, or "none" for a file that must not be there
--   orq_write    a new id per write, so later updates of the same row (a move) are not checked again
--   orq_remove   the write only marks the version as one to remove
-- and the row's own lock decides. The error is a unique violation, which the Storage API answers as "Duplicate" (409) without trying
-- again. Writes without orq_expect, and every other bucket, are as before.

begin;

create or replace function private.cloud_file_expected() returns trigger
language plpgsql set search_path = '' as $$
declare
  expected text := new.user_metadata ->> 'orq_expect';
begin
  if tg_op = 'UPDATE' then
    if new.user_metadata is not distinct from old.user_metadata then
      -- A save that brings no metadata of its own keeps the old one: a mark to remove is not about the new content.
      if new.metadata ->> 'eTag' is distinct from old.metadata ->> 'eTag' then new.user_metadata := new.user_metadata - 'orq_remove'; end if;
      return new;
    end if;
    if expected <> 'none' and expected = btrim(regexp_replace(coalesce(old.metadata ->> 'eTag', ''), '^W/', ''), '"') then return new; end if;
  elsif expected = 'none' then
    return new;
  end if;
  raise exception 'cloud_file_changed' using errcode = 'unique_violation';
end $$;
revoke all on function private.cloud_file_expected() from public, anon, authenticated;

-- An upload is an insert that turns into an update when the object is there. Before update: it is there, and the row is locked.
-- After insert (which does not run for such an update): it was not there.
drop trigger if exists cloud_file_expected_update on storage.objects;
create trigger cloud_file_expected_update before update on storage.objects for each row
  when (new.bucket_id = 'cloud-projects' and new.user_metadata ->> 'orq_expect' is not null)
  execute function private.cloud_file_expected();
drop trigger if exists cloud_file_expected_insert on storage.objects;
create trigger cloud_file_expected_insert after insert on storage.objects for each row
  when (new.bucket_id = 'cloud-projects' and new.user_metadata ->> 'orq_expect' is not null)
  execute function private.cloud_file_expected();

-- A delete cannot say what it expects, so a worker deletes a project file only while its mark is on it: a version saved after the mark
-- has none. The run's own files (_runs/) need no mark. Restrictive: on top of what the worker may reach at all.
drop policy if exists "Cloud workers delete only marked project files" on storage.objects;
create policy "Cloud workers delete only marked project files" on storage.objects as restrictive for delete to cloud_worker
  using (bucket_id <> 'cloud-projects' or starts_with(name, '_runs/') or coalesce(user_metadata ->> 'orq_remove', '') = 'true');

commit;
