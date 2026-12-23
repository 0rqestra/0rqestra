-- Hosting secrets: the names of a project's secrets can be listed before the project was ever hosted (docs/hosting-dev-worker-registrering.md).
-- For both projects. Applied to Dev 2026-12-23, not to Commercial.
--
-- The same fault as 20261223130000, in the function a person calls. PostgREST runs a function that is marked STABLE in a read-only transaction, also for a
-- POST (https://docs.postgrest.org/en/v14/references/transactions.html). public.hosting_secrets_list was marked STABLE (20261222120000) and asks
-- private.hosting_secret_target which project is meant, and that makes the project's hosting row when there is none. So for a project that was never hosted
-- the call ended with 25006, "cannot execute INSERT in a read-only transaction", and the Secrets dialog could not be opened before the first deploy.
--
-- Only the marking changes. What it does, who owns it and who may call it stay as they are.

alter function public.hosting_secrets_list(text, uuid) volatile;
