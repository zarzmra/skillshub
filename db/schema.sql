create extension if not exists pgcrypto;

create type plan_code as enum ('free','founding','business');
create type skill_status as enum ('pending','approved','rejected');

create table users (
  id uuid primary key default gen_random_uuid(),
  email text unique not null,
  name text not null,
  oauth_provider text,
  oauth_subject text,
  created_at timestamptz not null default now()
);

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  owner_id uuid not null references users(id),
  plan plan_code not null default 'free',
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  created_at timestamptz not null default now()
);

create table workspace_members (
  workspace_id uuid references workspaces(id) on delete cascade,
  user_id uuid references users(id) on delete cascade,
  role text not null check (role in ('owner','reviewer','member')),
  created_at timestamptz not null default now(),
  primary key (workspace_id,user_id)
);

create table skills (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  repository_url text not null,
  status skill_status not null default 'pending',
  owner_id uuid references users(id),
  reviewer_id uuid references users(id),
  score numeric(5,2) not null default 0,
  created_at timestamptz not null default now(),
  check (status <> 'approved' or (owner_id is not null and reviewer_id is not null and owner_id <> reviewer_id))
);

create table skill_versions (
  id uuid primary key default gen_random_uuid(),
  skill_id uuid not null references skills(id) on delete cascade,
  version text not null,
  manifest jsonb not null,
  sha256 text not null,
  signature text not null,
  public_key text not null,
  changelog text,
  created_at timestamptz not null default now(),
  unique(skill_id, version)
);

create table workspace_skills (
  workspace_id uuid references workspaces(id) on delete cascade,
  skill_id uuid references skills(id),
  pinned_version text not null,
  installed_at timestamptz not null default now(),
  last_sync_at timestamptz,
  production_enabled boolean not null default false,
  primary key(workspace_id, skill_id)
);

create table encrypted_secrets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null,
  ciphertext bytea not null,
  nonce bytea not null,
  key_version text not null,
  created_at timestamptz not null default now(),
  unique(workspace_id, provider)
);

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  prefix text not null,
  hash text not null unique,
  label text not null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  skill_id uuid not null references skills(id),
  version text not null,
  owner_id uuid not null references users(id),
  reviewer_id uuid not null references users(id),
  decision text not null check(decision in ('approved','rejected')),
  created_at timestamptz not null default now(),
  check (owner_id <> reviewer_id)
);

create table viral_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces(id) on delete cascade,
  event_type text not null check(event_type in ('install','publish','fork','invite_sent','invite_accepted','sync','approval','rollback','billing')),
  payload jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index workspace_skills_sync_idx on workspace_skills(last_sync_at);
create index viral_events_type_created_idx on viral_events(event_type, created_at);
