-- Migration 011: link SurgeShift to the RealShift growth plan (2026-12-03).
--
-- Tyler: "building the lists and finding the posts is exactly what I built
-- SurgeShift for." Four pieces, built in this order:
--   1. daily top picks in the morning brief       (no schema change)
--   2. LinkedIn posts found like Reddit threads    (no schema change; platform is free text)
--   3. signups traced to the post/email that made them   → link_conversions
--   4. outbound email: lists, drafts, approval, sending from Tyler's own
--      mailbox, stop on reply, unsubscribe        → outreach_* + brand settings
-- Idempotent.

-- ── 3. Signups traced to their source ────────────────────────────────────────
-- A visit says someone clicked; a conversion says they signed up. The destination
-- (RealShift) reports it server-to-server with a shared secret, keyed by its own
-- user id so a retried report never counts twice.
create table if not exists link_conversions (
  id          uuid primary key default gen_random_uuid(),
  link_id     uuid references tracked_links(id) on delete cascade,
  code        text not null,
  event       text not null check (event in ('signup', 'paid')),
  external_id text not null,
  occurred_at timestamptz not null default now(),
  unique (code, event, external_id)
);
create index if not exists idx_link_conversions_link on link_conversions (link_id, occurred_at desc);

alter table link_conversions enable row level security;
drop policy if exists "service_all_link_conversions" on link_conversions;
create policy "service_all_link_conversions" on link_conversions for all using (auth.role() = 'service_role');
drop policy if exists "owner_reads_link_conversions" on link_conversions;
create policy "owner_reads_link_conversions" on link_conversions for select
  using (exists (
    select 1 from tracked_links t join brands b on b.id = t.brand_id
    where t.id = link_conversions.link_id and b.user_id = auth.uid()
  ));

-- ── 4. Outbound email ─────────────────────────────────────────────────────────
-- Per-brand settings. Sending stays off until the mailing address (CAN-SPAM) and
-- the sender's mailbox exist; list building and drafting run regardless so there
-- is something to approve the day sending switches on.
alter table brands add column if not exists outreach_queries    text[];   -- e.g. {"property management company"}; null = no outreach for this brand
alter table brands add column if not exists outreach_daily_new  integer not null default 3;
alter table brands add column if not exists mailing_address     text;
alter table brands add column if not exists sender_name         text;
alter table brands add column if not exists sender_email        text;     -- a send-as address of the connected mailbox
alter table brands add column if not exists outreach_video_url  text;     -- the walkthrough; email 2 falls back to the demo

create table if not exists outreach_prospects (
  id              uuid primary key default gen_random_uuid(),
  brand_id        uuid not null references brands(id) on delete cascade,
  company         text not null,
  contact_name    text,
  email           text,
  website         text,
  domain          text not null,
  city            text,
  state           text,
  source          text not null default 'google_places',
  source_ref      text,
  fit_score       integer,
  fit_reason      text,
  status          text not null default 'drafted' check (status in (
                    'drafted',      -- waiting for Tyler's OK
                    'approved',     -- OK'd, first email not sent yet
                    'active',       -- in sequence
                    'replied',      -- they answered: sequence stops, Tyler takes it from here
                    'finished',     -- all three sent, no reply
                    'unsubscribed',
                    'bounced',
                    'skipped',      -- Tyler said no, or not a fit
                    'no_email',     -- website had no public address; kept so it isn't re-fetched
                    'failed')),
  step            integer not null default 0,   -- emails sent so far (0..3)
  next_send_at    timestamptz,
  gmail_thread_id text,
  last_rfc_id     text,                          -- Message-ID of the last email, for In-Reply-To
  tracked_code    text,
  skip_reason     text,
  approved_at     timestamptz,
  replied_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (brand_id, domain)
);
create index if not exists idx_outreach_prospects_status on outreach_prospects (brand_id, status, next_send_at);

create table if not exists outreach_messages (
  id               uuid primary key default gen_random_uuid(),
  prospect_id      uuid not null references outreach_prospects(id) on delete cascade,
  step             integer not null check (step between 1 and 3),
  subject          text,
  body             text not null,
  status           text not null default 'draft' check (status in ('draft', 'sent', 'failed', 'cancelled')),
  gmail_message_id text,
  rfc_message_id   text,
  sent_at          timestamptz,
  error            text,
  unique (prospect_id, step)
);

-- Never email this address again, for any brand of this user.
create table if not exists outreach_suppressions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  email      text not null,
  reason     text not null,
  created_at timestamptz not null default now(),
  unique (user_id, email)
);

-- Which market searches have run, so the nationwide rotation never repeats one.
create table if not exists outreach_searches (
  id          uuid primary key default gen_random_uuid(),
  brand_id    uuid not null references brands(id) on delete cascade,
  query       text not null,
  results     integer not null default 0,
  kept        integer not null default 0,
  searched_at timestamptz not null default now(),
  unique (brand_id, query)
);

alter table outreach_prospects    enable row level security;
alter table outreach_messages     enable row level security;
alter table outreach_suppressions enable row level security;
alter table outreach_searches     enable row level security;

drop policy if exists "service_all_outreach_prospects" on outreach_prospects;
create policy "service_all_outreach_prospects" on outreach_prospects for all using (auth.role() = 'service_role');
drop policy if exists "owner_reads_outreach_prospects" on outreach_prospects;
create policy "owner_reads_outreach_prospects" on outreach_prospects for select
  using (exists (select 1 from brands b where b.id = outreach_prospects.brand_id and b.user_id = auth.uid()));

drop policy if exists "service_all_outreach_messages" on outreach_messages;
create policy "service_all_outreach_messages" on outreach_messages for all using (auth.role() = 'service_role');
drop policy if exists "owner_reads_outreach_messages" on outreach_messages;
create policy "owner_reads_outreach_messages" on outreach_messages for select
  using (exists (
    select 1 from outreach_prospects p join brands b on b.id = p.brand_id
    where p.id = outreach_messages.prospect_id and b.user_id = auth.uid()
  ));

drop policy if exists "service_all_outreach_suppressions" on outreach_suppressions;
create policy "service_all_outreach_suppressions" on outreach_suppressions for all using (auth.role() = 'service_role');
drop policy if exists "owner_reads_outreach_suppressions" on outreach_suppressions;
create policy "owner_reads_outreach_suppressions" on outreach_suppressions for select using (user_id = auth.uid());

drop policy if exists "service_all_outreach_searches" on outreach_searches;
create policy "service_all_outreach_searches" on outreach_searches for all using (auth.role() = 'service_role');

-- RealShift is the brand with an outbound list (nationwide, per Tyler 2026-12-03).
update brands
   set outreach_queries = array['property management company', 'residential property management'],
       sender_name      = coalesce(sender_name, 'Tyler Allman')
 where id = 'bab58183-c096-46e2-8fef-3822ddea129f'
   and outreach_queries is null;
