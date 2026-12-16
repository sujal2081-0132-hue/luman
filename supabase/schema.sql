-- LUMEN production schema (Supabase Postgres + Auth + RLS)
create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text, email text,
  credit_balance integer not null default 1000 check (credit_balance >= 0),
  created_at timestamptz not null default now()
);
create table public.characters (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  name text not null, description text not null, image_url text,
  created_at timestamptz not null default now()
);
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  title text not null, prompt text not null,
  style text not null check (style in ('realistic','cartoon','anime')),
  duration_sec integer not null check (duration_sec in (60,90,120)),
  resolution text not null default '720p', aspect text not null default '16:9',
  model text not null, character_id uuid references public.characters(id),
  character_bible text, status text not null default 'storyboard-ready',
  output_url text, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.scenes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  idx integer not null, start_sec numeric not null, end_sec numeric not null,
  beat text, visual text, camera text, dialogue text, continuity text,
  model_prompt text, negative_prompt text,
  use_previous_last_frame boolean not null default false,
  transition text, clip_url text, last_frame_url text,
  status text not null default 'storyboard-ready',
  unique (project_id, idx)
);
create table public.generation_jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  provider text not null, model text not null,
  status text not null default 'queued'
    check (status in ('queued','generating-scenes','stitching','done','failed')),
  credits_reserved integer not null default 0,
  credits_settled integer, error text,
  created_at timestamptz not null default now(), finished_at timestamptz
);
create table public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  job_id uuid references public.generation_jobs(id),
  label text not null, delta integer not null,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.characters enable row level security;
alter table public.projects enable row level security;
alter table public.scenes enable row level security;
alter table public.generation_jobs enable row level security;
alter table public.credit_ledger enable row level security;

create policy "own profile" on public.profiles
  for all using (auth.uid() = id) with check (auth.uid() = id);
create policy "own characters" on public.characters
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "own projects" on public.projects
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "own scenes" on public.scenes
  for all using (exists (select 1 from public.projects p
    where p.id = project_id and p.owner_id = auth.uid()))
  with check (exists (select 1 from public.projects p
    where p.id = project_id and p.owner_id = auth.uid()));
create policy "own jobs read" on public.generation_jobs
  for select using (auth.uid() = owner_id);
create policy "own ledger read" on public.credit_ledger
  for select using (auth.uid() = owner_id);
-- Job/ledger writes happen via the backend service-role key only.
