-- Hosting secrets: two functions that work in plain SQL and always fail through the API (docs/hosting-dev-worker-registrering.md).
-- PROPOSAL: not applied to any project until Philip approves.
--
-- PostgREST runs a function that is marked STABLE in a read-only transaction, also for a POST (https://docs.postgrest.org/en/v14/references/transactions.html).
-- Both of these are marked STABLE (20261222120000) and write through a function they call, so a call that reaches the write ends with 25006, "cannot
-- execute UPDATE (or INSERT) in a read-only transaction":
--
--   hosting_secrets_for_project  calls private.cloud_worker_check, which marks Dev's worker as seen since 20261222150000. Found with the first real deploy on Dev
--                                (2026-12-23): the project was built and then not started, because its secrets could not be read. Every start of a hosted app ends there.
--   hosting_secrets_list         calls private.hosting_secret_target, which makes the project's hosting row when there is none. So the names could not be listed for
--                                a shared project that was never hosted, and never for a person's own project.
--
-- Only the marking changes. What they do, who owns them and who may call them stay as they are.

alter function public.hosting_secrets_for_project(text, uuid, text) volatile;
alter function public.hosting_secrets_list(text, uuid) volatile;
