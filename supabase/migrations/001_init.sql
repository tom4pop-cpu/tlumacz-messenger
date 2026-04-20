-- Tłumacz Messenger — initial schema

-- ============================================================
-- TABLES
-- ============================================================

create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  language text not null check (language in ('pl','en','es')),
  invite_token text unique not null default replace(replace(encode(gen_random_bytes(18), 'base64'), '/', '_'), '+', '-'),
  status text not null default 'active' check (status in ('active','blocked')),
  joined_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists contacts_owner_idx on public.contacts(owner_id);
create index if not exists contacts_token_idx on public.contacts(invite_token);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  sender text not null check (sender in ('owner','contact')),
  message_type text not null default 'text' check (message_type in ('text','voice')),
  original_lang text not null check (original_lang in ('pl','en','es')),
  original_text text not null,
  translations jsonb not null default '{}'::jsonb,
  audio_path text,
  audio_expires_at timestamptz,
  read_by_owner boolean not null default false,
  read_by_contact boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists messages_contact_created_idx on public.messages(contact_id, created_at desc);
create index if not exists messages_audio_expires_idx on public.messages(audio_expires_at) where audio_expires_at is not null;

-- ============================================================
-- OWNER LANGUAGE PREFERENCE (one row per user)
-- ============================================================

create table if not exists public.owner_settings (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  language text not null default 'pl' check (language in ('pl','en','es')),
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================

alter table public.contacts enable row level security;
alter table public.messages enable row level security;
alter table public.owner_settings enable row level security;

-- Contacts: owner sees/modifies only their own contacts
drop policy if exists contacts_owner_all on public.contacts;
create policy contacts_owner_all on public.contacts
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Messages: owner sees/modifies messages of their contacts
drop policy if exists messages_owner_all on public.messages;
create policy messages_owner_all on public.messages
  for all using (
    contact_id in (select id from public.contacts where owner_id = auth.uid())
  ) with check (
    contact_id in (select id from public.contacts where owner_id = auth.uid())
  );

-- Owner settings: owner sees/modifies own row
drop policy if exists owner_settings_self on public.owner_settings;
create policy owner_settings_self on public.owner_settings
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- Contacts (friends) DO NOT have Supabase auth — they access via Edge Functions only.
-- Edge Functions use service role internally, bypassing RLS.

-- ============================================================
-- REALTIME (enable on messages so owner client subscribes)
-- ============================================================

alter publication supabase_realtime add table public.messages;

-- ============================================================
-- STORAGE BUCKET
-- ============================================================

insert into storage.buckets (id, name, public)
values ('voice-messages', 'voice-messages', false)
on conflict (id) do nothing;

-- Owner can read voice messages of their conversations
drop policy if exists voice_read_owner on storage.objects;
create policy voice_read_owner on storage.objects for select using (
  bucket_id = 'voice-messages'
  and split_part(name, '/', 1) in (select id::text from public.contacts where owner_id = auth.uid())
);

-- Edge Functions (service role) handle all writes/deletes.

-- ============================================================
-- AUTO-DELETE EXPIRED AUDIO (cron runs every hour)
-- ============================================================

create extension if not exists pg_cron with schema extensions;

create or replace function public.cleanup_expired_audio()
returns void
language plpgsql
security definer
as $$
declare
  expired_path text;
begin
  for expired_path in
    select audio_path from public.messages
    where audio_path is not null and audio_expires_at < now()
  loop
    delete from storage.objects
    where bucket_id = 'voice-messages' and name = expired_path;
  end loop;

  update public.messages
  set audio_path = null, audio_expires_at = null
  where audio_path is not null and audio_expires_at < now();
end;
$$;

-- Schedule hourly cleanup
select cron.unschedule('cleanup-expired-audio') where exists (select 1 from cron.job where jobname = 'cleanup-expired-audio');
select cron.schedule('cleanup-expired-audio', '0 * * * *', 'select public.cleanup_expired_audio();');

-- ============================================================
-- HELPER: auto-create owner_settings on first sign-up
-- ============================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
as $$
begin
  insert into public.owner_settings (owner_id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)))
  on conflict (owner_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
