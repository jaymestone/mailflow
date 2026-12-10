-- The artist fit check (src/lib/fit/fitCheck.ts). One row per venue contact
-- and roster artist: the send engine holds any email naming an artist until
-- that pairing is judged "fit" (or Jayme approves it).
create table if not exists artist_fit (
  contact_id uuid not null references contacts(id) on delete cascade,
  artist text not null,
  verdict text not null check (verdict in ('pending', 'fit', 'no', 'unsure', 'approved', 'rejected')),
  reason text,
  campaign_member_id uuid references campaign_members(id) on delete set null,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (contact_id, artist)
);
create index if not exists artist_fit_pending on artist_fit (created_at) where verdict = 'pending';
alter table artist_fit enable row level security;
