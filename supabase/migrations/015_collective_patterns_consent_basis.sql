-- 015 — Shared patterns wait for a yes (2026-12-25).
--
-- "Help Shift learn" (migration 014) is the account holder's choice. A shared pattern
-- (shift_collective_patterns, migration 002) is built from many accounts' accepted drafts and is
-- put in front of the model for every account, so from now on it must say what allowed it.
--
--   consent_basis   null = built before the ask, or from accounts nobody asked. Switched OFF:
--                   no reader puts it in a prompt. The row is kept, not deleted.
--                   'opt_in:surgeshift:1' = built by the gated distill job, only from accounts
--                   whose answer was yes at the time (LEARN_CONSENT_BASIS in
--                   src/lib/learning-consent.ts).
--
-- The reader (SupabaseGenomeStore.getCollectivePatterns) selects only rows where consent_basis
-- is not null. If this migration has not been applied the read fails closed: no patterns, and
-- no error to the customer. The distill job saves nothing until the column exists.
--
-- No backfill: every existing pattern stays null, so every existing pattern is switched off.
-- Idempotent.

alter table public.shift_collective_patterns add column if not exists consent_basis text;

comment on column public.shift_collective_patterns.consent_basis is
  'What allowed this pattern. Null = built before the Help Shift learn ask: kept, never used. opt_in:surgeshift:<ask version> = built only from accounts that said yes.';
