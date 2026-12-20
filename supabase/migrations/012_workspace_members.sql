-- 012: shared workspace (Tyler 2026-12-19: "i want mom and maureen both given full access accounts to surge shift
-- so they can go in and approve posts").
--
-- One owner (Tyler) owns every brand row, as before. A member is a separate sign-in that acts INSIDE the owner's
-- workspace with full access: sees and acts on the owner's brands, opportunities, picks, content, outreach and
-- performance. Nothing is copied — every owner policy now compares against public.workspace_owner(), which is the
-- owner for a member and the caller themselves for everyone else, so a non-member's access is exactly what it was.
--
-- Who did what is kept: opportunities.approved_by / dismissed_by, outreach_prospects.approved_by.
-- Members' Shift memories (shift_memory) stay their own (auth.uid() = user_id, unchanged).
-- workspace_members is written by the service role only (account setup + walkthrough progress route).
-- Idempotent.

create table if not exists public.workspace_members (
  member_id   uuid primary key references auth.users(id) on delete cascade,
  owner_id    uuid not null references auth.users(id) on delete cascade,
  role        text not null default 'full' check (role in ('full')),
  first_name  text,
  owner_name  text not null default 'Tyler',   -- how Shift refers to the owner when talking to this member
  walkthrough jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  constraint workspace_members_not_self check (member_id <> owner_id)
);
create index if not exists workspace_members_owner_idx on public.workspace_members (owner_id);
alter table public.workspace_members add column if not exists owner_name text not null default 'Tyler';

alter table public.workspace_members enable row level security;
drop policy if exists member_or_owner_reads_workspace_members on public.workspace_members;
create policy member_or_owner_reads_workspace_members on public.workspace_members
  for select using (member_id = auth.uid() or owner_id = auth.uid());
drop policy if exists service_all_workspace_members on public.workspace_members;
create policy service_all_workspace_members on public.workspace_members
  for all using (auth.role() = 'service_role');

-- The whole access rule. SECURITY DEFINER so it can read workspace_members under any caller's RLS.
create or replace function public.workspace_owner() returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce((select m.owner_id from public.workspace_members m where m.member_id = auth.uid()), auth.uid())
$$;
revoke all on function public.workspace_owner() from public;
grant execute on function public.workspace_owner() to anon, authenticated, service_role;

-- ── owner policies → workspace owner ─────────────────────────────────────────
-- (select …) form so Postgres evaluates the helper once per statement, not per row.

drop policy if exists brands_owner on public.brands;
create policy brands_owner on public.brands for all
  using (user_id = (select public.workspace_owner()))
  with check (user_id = (select public.workspace_owner()));

drop policy if exists owner_all_content_pieces on public.content_pieces;
create policy owner_all_content_pieces on public.content_pieces for all
  using (user_id = (select public.workspace_owner()));

drop policy if exists owner_all_content_themes on public.content_themes;
create policy owner_all_content_themes on public.content_themes for all
  using (user_id = (select public.workspace_owner()));

drop policy if exists opportunities_via_brand on public.opportunities;
create policy opportunities_via_brand on public.opportunities for all
  using (brand_id in (select b.id from public.brands b where b.user_id = (select public.workspace_owner())));

drop policy if exists "Users manage own connections" on public.platform_connections;
create policy "Users manage own connections" on public.platform_connections for all
  using (user_id = (select public.workspace_owner()))
  with check (user_id = (select public.workspace_owner()));

drop policy if exists scan_runs_owner on public.scan_runs;
create policy scan_runs_owner on public.scan_runs for all
  using (user_id = (select public.workspace_owner()));

drop policy if exists owner_all_subreddit_policies on public.subreddit_policies;
create policy owner_all_subreddit_policies on public.subreddit_policies for all
  using (user_id = (select public.workspace_owner()));

drop policy if exists owner_reads_outreach_suppressions on public.outreach_suppressions;
create policy owner_reads_outreach_suppressions on public.outreach_suppressions for select
  using (user_id = (select public.workspace_owner()));

drop policy if exists owner_reads_tracked_links on public.tracked_links;
create policy owner_reads_tracked_links on public.tracked_links for select
  using (exists (select 1 from public.brands b where b.id = tracked_links.brand_id and b.user_id = (select public.workspace_owner())));

drop policy if exists owner_reads_link_visits on public.link_visits;
create policy owner_reads_link_visits on public.link_visits for select
  using (exists (select 1 from public.tracked_links t join public.brands b on b.id = t.brand_id
                 where t.id = link_visits.link_id and b.user_id = (select public.workspace_owner())));

drop policy if exists owner_reads_link_conversions on public.link_conversions;
create policy owner_reads_link_conversions on public.link_conversions for select
  using (exists (select 1 from public.tracked_links t join public.brands b on b.id = t.brand_id
                 where t.id = link_conversions.link_id and b.user_id = (select public.workspace_owner())));

drop policy if exists owner_reads_outreach_prospects on public.outreach_prospects;
create policy owner_reads_outreach_prospects on public.outreach_prospects for select
  using (exists (select 1 from public.brands b where b.id = outreach_prospects.brand_id and b.user_id = (select public.workspace_owner())));

drop policy if exists owner_reads_outreach_messages on public.outreach_messages;
create policy owner_reads_outreach_messages on public.outreach_messages for select
  using (exists (select 1 from public.outreach_prospects p join public.brands b on b.id = p.brand_id
                 where p.id = outreach_messages.prospect_id and b.user_id = (select public.workspace_owner())));

drop policy if exists owner_reads_reply_outcomes on public.reply_outcomes;
create policy owner_reads_reply_outcomes on public.reply_outcomes for select
  using (exists (select 1 from public.opportunities o join public.brands b on b.id = o.brand_id
                 where o.id = reply_outcomes.opportunity_id and b.user_id = (select public.workspace_owner())));

-- ── who did what ──────────────────────────────────────────────────────────────
alter table public.opportunities add column if not exists approved_by uuid references auth.users(id) on delete set null;
alter table public.opportunities add column if not exists dismissed_by uuid references auth.users(id) on delete set null;
alter table public.outreach_prospects add column if not exists approved_by uuid references auth.users(id) on delete set null;
