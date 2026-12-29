-- Takes back 20261229100000_cloud_file_conditional_write: a cloud run's write is no longer checked as it is saved, and its deletes need
-- no mark. No file is changed; what the worker wrote in user_metadata stays and means nothing. The worker works with and without it.
begin;
drop policy if exists "Cloud workers delete only marked project files" on storage.objects;
drop trigger if exists cloud_file_expected_insert on storage.objects;
drop trigger if exists cloud_file_expected_update on storage.objects;
drop function if exists private.cloud_file_expected();
commit;
