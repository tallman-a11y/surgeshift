-- 014 — "Help Shift learn": each person's answer to whether AllShift may train its own AI on their work (2026-12-25).
--
-- Shift asks once, on its own sheet over the product (src/components/shift/LearnAsk.tsx), and Settings has a
-- switch (HelpShiftLearn.tsx). The wording and versions are in src/lib/learning-consent.ts; the reads and the
-- only writers are in src/lib/learning-consent-server.ts, behind /api/learning-consent.
--
-- One row per signed-in person, in a table of its own: nothing is added to an existing table and nothing is
-- kept in auth user metadata. A workspace member (migration 012) answers for themself, on their own row.
--
--   terms_accepted_at   when the person ticked "I agree to the Terms and Privacy Policy" at signup. SurgeShift
--                       has no signup screen today, so nothing writes this yet.
--   terms_version       which version they agreed to (TERMS_VERSION, for example '2026-12-25').
--   learn_answer        'yes' or 'no'. Null = not asked yet. This is the current state: learning is on only
--                       while it is 'yes'.
--   learn_answered_at   when that answer was given.
--   learn_version       the version of the ask wording they answered (LEARN_ASK_VERSION, starts at 1). Raising
--                       the constant asks everyone below it again.
--   learn_surface       where it was answered: 'web' (the sheet), 'app', or 'settings' (the switch).
--   learn_withdrawn_at  when a yes was last switched off. The switch-off also sets learn_answer to 'no', so a
--                       reader that checks only learn_answer never treats a withdrawn yes as a yes.
--
-- Row level security is on with ONE policy: a signed-in person can read their own row. There is no insert,
-- update or delete policy on purpose, so a browser session cannot write the record. Every write goes through
-- the server route with the service role and the server's clock, so the row says what the person did on the
-- sheet or the switch and nothing else.
--
-- No backfill. Nobody is opted in by this migration: with no row, learning is off.
-- The row is removed with the account (on delete cascade).
--
-- Apply BEFORE the code that reads it is deployed. If the code arrives first, the read fails closed: nobody
-- is asked, the switch shows as unavailable, and learning stays off.
-- Idempotent.

create table if not exists public.learning_consent (
  user_id            uuid primary key references auth.users(id) on delete cascade,
  terms_accepted_at  timestamptz,
  terms_version      text,
  learn_answer       text check (learn_answer in ('yes', 'no')),
  learn_answered_at  timestamptz,
  learn_version      int,
  learn_surface      text check (learn_surface in ('web', 'app', 'settings')),
  learn_withdrawn_at timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.learning_consent is
  'Help Shift learn: one row per person. learn_answer = ''yes'' is the only state in which their work may be used to train AllShift''s own AI. Server-written only.';
comment on column public.learning_consent.learn_answer is
  'yes | no. Null = not asked yet. Current state; a withdrawal sets it to no.';
comment on column public.learning_consent.learn_withdrawn_at is
  'When a yes was last switched off in Settings.';

alter table public.learning_consent enable row level security;

drop policy if exists user_reads_own_learning_consent on public.learning_consent;
create policy user_reads_own_learning_consent on public.learning_consent
  for select to authenticated
  using (auth.uid() = user_id);

-- No insert, update or delete policy: writes are the service role's alone (POST and DELETE /api/learning-consent).
-- The browser roles keep exactly one right, to read, and the policy above narrows that to their own row.
revoke all on public.learning_consent from anon, authenticated;
grant select on public.learning_consent to authenticated;
