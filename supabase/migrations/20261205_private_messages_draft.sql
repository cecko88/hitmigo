-- Hitmigo: private text messages, draft migration.
-- Apply only after reviewing the existing Supabase schema and testing RLS.
create table if not exists public.private_messages (
  id uuid primary key default gen_random_uuid(),
  ad_id uuid not null references public.ads(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint different_participants check (sender_id <> recipient_id)
);
create index if not exists private_messages_sender_idx on public.private_messages(sender_id, created_at desc);
create index if not exists private_messages_recipient_idx on public.private_messages(recipient_id, created_at desc);
alter table public.private_messages enable row level security;
revoke all on public.private_messages from anon;
grant select, insert on public.private_messages to authenticated;
drop policy if exists "participants read messages" on public.private_messages;
create policy "participants read messages" on public.private_messages for select to authenticated
using (auth.uid() = sender_id or auth.uid() = recipient_id);
drop policy if exists "sender creates message to ad owner" on public.private_messages;
create policy "sender creates message to ad owner" on public.private_messages for insert to authenticated
with check (
  auth.uid() = sender_id
  and exists (
    select 1 from public.ads a
    where a.id = ad_id
      and (
        (a.user_id = recipient_id and a.user_id <> sender_id)
        or (a.user_id = sender_id and recipient_id <> sender_id
            and exists (
              select 1 from public.private_messages prior
              where prior.ad_id = ad_id
                and prior.sender_id = recipient_id
                and prior.recipient_id = sender_id
            ))
      )
  )
);
-- No client update/delete policy: messages cannot be edited or deleted by ordinary users yet.
-- Add moderation, retention, blocking and notification design before production rollout.
