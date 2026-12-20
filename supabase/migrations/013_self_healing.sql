-- 013: self-healing + self-improving SurgeShift (Tyler 2026-12-19: "if they have any feedback or ideas to make it
-- better that they tell shift or there are any bugs make it self improving and self healing").
--
-- bug_reports — the Shift-family self-healing table, columns IDENTICAL to FundShift 117 / RealShift 099+141 so the
-- AllShift developer command center (allshiftai.com/dev) and the family text watcher read every product the same way.
-- Someone tells Shift something is broken (report_bug), or the session monitor catches it (context.auto = true)
-- → AI triage → a code bug is dispatched to the GitHub fix agent (.github/workflows/shift-autofix.yml) → Shift's
-- reviewer approves + ships it → status 'fixed' with fix_summary. Only a product DECISION waits for Tyler.
--   reporter_role: owner | member | unknown
--   status: new | triaged | dispatched | needs_decision | fixed | partly_fixed | fix_failed | no_fix | dismissed
--
-- product_ideas — feedback and ideas told to Shift (share_idea). Never auto-shipped: Shift files them, clusters them
-- by theme, and they surface to Tyler in the command center (and one line of the morning brief).
--   kind:   ux | feature | content | workflow | other
--   size:   small | large
--   status: new | decision_needed | planned | shipped | declined
--
-- Both are service-role only (RLS on, no policies): written by lib/selfheal/*, read by the command center.
-- Idempotent.

create table if not exists public.bug_reports (
  id uuid primary key default gen_random_uuid(),
  -- Cascade: deleting an account deletes the reports it filed (their words are personal data).
  reporter_user_id uuid references auth.users (id) on delete cascade,
  reporter_role text,
  route text,
  description text not null,
  context jsonb,
  severity text,            -- triage: critical | high | medium | low
  probable_cause text,      -- triage
  is_code_bug boolean,      -- triage: worth a fix-agent investigation
  status text not null default 'new',
  github_dispatched boolean not null default false,
  autofix_attempts int not null default 0,
  fix_pr_url text,
  fix_summary text,
  fixed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists bug_reports_status_idx on public.bug_reports (status, created_at desc);
create index if not exists bug_reports_reporter_idx on public.bug_reports (reporter_user_id);

alter table public.bug_reports enable row level security;

create table if not exists public.product_ideas (
  id uuid primary key default gen_random_uuid(),
  reporter_user_id uuid references auth.users (id) on delete cascade,
  reporter_role text,
  -- The workspace the idea came from (the member's owner, or the reporter themselves).
  owner_id uuid references auth.users (id) on delete cascade,
  route text,
  idea text not null,
  -- Shift's one-line restatement, the cluster it joined, and why it filed it there.
  summary text,
  theme text,
  kind text,
  size text,
  status text not null default 'new',
  context jsonb,
  created_at timestamptz not null default now()
);

create index if not exists product_ideas_status_idx on public.product_ideas (status, created_at desc);
create index if not exists product_ideas_theme_idx on public.product_ideas (theme);

alter table public.product_ideas enable row level security;
-- No policies on either table: service role only.
