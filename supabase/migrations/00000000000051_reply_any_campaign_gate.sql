-- The send gate only stopped a sequence when the reply was matched to the
-- SAME campaign. A venue that answered an older campaign's thread kept
-- getting the newer campaign's follow-ups: Zion Canyon Music Fest wrote back
-- "interested" on Dec 11 (matched to an earlier sequence) and still got the
-- Dec re-pitch follow-up on Dec 14; 203 other active members were in the
-- same state. Now any real reply from the contact after they were enrolled
-- stops the member, whichever campaign it was matched to.

create or replace function send_engine_who_is_due(batch_limit int default 100)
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
    c.email, c.first_name, c.last_name, c.venue, c.venue_short, c.city, c.state, c.venue_type,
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
    and not exists (select 1 from suppression s where lower(s.email) = lower(c.email))
    and not exists (
      select 1 from inbound_messages im
      where im.matched_contact_id = cm.contact_id
        and not (im.message_type = 'reply' and im.classification_category = 'ooo_temporary')
        and (
          im.matched_campaign_id = cm.campaign_id
          -- A reply to any other campaign after this member was enrolled
          -- answers for this one too (bounces aside).
          or (im.received_at >= cm.added_at and im.classification_category is distinct from 'bounce')
        )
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
