-- Per-campaign send windows (Jayme, Dec 5 2026): Amanda's Europe pitches
-- should arrive in a European morning while US campaigns keep the Denver
-- window. campaigns.send_window overrides app_settings.send_window for that
-- campaign; null means it follows the global window.
-- send_engine_who_is_due restated from migration 47 with two optional filters
-- so a tick can fetch only the campaigns whose window is open.
begin;
alter table campaigns add column if not exists send_window jsonb;
drop function if exists send_engine_who_is_due(int);
drop function if exists send_engine_who_is_due(int, uuid[], uuid[]);
create function send_engine_who_is_due(batch_limit int default 100, only_campaigns uuid[] default null, skip_campaigns uuid[] default null)
returns table (
  campaign_member_id uuid,
  campaign_id uuid,
  contact_id uuid,
  current_step int,
  next_step int,
  email text,
  first_name text,
  last_name text,
  venue text,
  venue_short text,
  room text,
  dates text,
  merge jsonb,
  city text,
  state text,
  venue_type text,
  recipient_domain text,
  subject text,
  body text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    cm.id, cm.campaign_id, cm.contact_id, cm.current_step, cm.current_step + 1,
    c.email, c.first_name, c.last_name, c.venue, c.venue_short, c.room, cm.dates, cm.merge, c.city, c.state, c.venue_type,
    lower(split_part(c.email, '@', 2)),
    ct.subject, ct.body
  from campaign_members cm
  join campaigns camp on camp.id = cm.campaign_id and camp.status = 'active'
  join contacts c on c.id = cm.contact_id
  join campaign_templates ct
    on ct.campaign_id = cm.campaign_id
   and ct.step_number = cm.current_step + 1
   and ct.variant = 'default'
  where cm.member_status = 'active'
    and (only_campaigns is null or cm.campaign_id = any(only_campaigns))
    and (skip_campaigns is null or not (cm.campaign_id = any(skip_campaigns)))
    and not exists (select 1 from suppression s where lower(s.email) = lower(c.email))
    and not exists (
      select 1 from inbound_messages im
      where im.matched_campaign_id = cm.campaign_id and im.matched_contact_id = cm.contact_id
        and not (im.message_type = 'reply' and im.classification_category = 'ooo_temporary')
    )
    and (
      cm.current_step = 0
      or (
        cm.last_sent_at is not null
        and greatest(cm.last_sent_at, coalesce(cm.resume_at, cm.last_sent_at))
          + coalesce(ct.test_delay_minutes || ' minutes', ct.days_after_previous || ' days')::interval <= now()
      )
    )
  order by cm.added_at
  limit batch_limit;
$$;
grant execute on function send_engine_who_is_due(int, uuid[], uuid[]) to service_role;
commit;
