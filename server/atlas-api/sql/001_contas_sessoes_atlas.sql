-- Atlas API 0.1.0
-- Base idempotente para substituir o provedor de autenticacao por contas e
-- sessoes administradas pelo proprio Atlas. Execute primeiro em homologacao.
-- Esta etapa NAO remove tabelas antigas: copia as contas e permite reversao.

begin;

create table if not exists public.atlas_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text not null,
  email_confirmed_at timestamptz,
  confirmation_token text not null default '',
  confirmation_sent_at timestamptz,
  user_metadata jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'blocked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists atlas_accounts_email_unique
  on public.atlas_accounts (lower(email));

create table if not exists public.atlas_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.atlas_accounts(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  user_agent_hash text,
  ip_hash text,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists atlas_sessions_user_active_idx
  on public.atlas_sessions (user_id, expires_at desc)
  where revoked_at is null;

create table if not exists public.atlas_one_time_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.atlas_accounts(id) on delete cascade,
  email text not null,
  purpose text not null check (purpose in ('signup', 'recovery', 'email_change')),
  code_hash text not null,
  payload jsonb not null default '{}'::jsonb,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.atlas_files (
  id uuid primary key default gen_random_uuid(),
  bucket text not null check (bucket in ('atlas-chat', 'atlas-avatares')),
  object_path text not null,
  owner_id uuid not null references public.atlas_accounts(id) on delete cascade,
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (bucket, object_path)
);

create table if not exists public.atlas_file_links (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  bucket text not null,
  object_path text not null,
  created_by uuid not null references public.atlas_accounts(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (bucket, object_path) references public.atlas_files(bucket, object_path) on delete cascade
);

create index if not exists atlas_file_links_expiration_idx on public.atlas_file_links(expires_at);

create index if not exists atlas_one_time_codes_lookup_idx
  on public.atlas_one_time_codes (lower(email), purpose, created_at desc)
  where consumed_at is null;

-- Copia contas existentes antes da retirada do provedor antigo. Os IDs sao
-- preservados para manter atlas_profiles, permissoes, autoria e auditoria.
-- TODAS as contas antigas sao copiadas, inclusive as sem senha (convite,
-- login social ou cadastro incompleto): a 002 refaz as chaves estrangeiras de
-- perfis e autoria para atlas_accounts e falharia se faltasse algum ID. Conta
-- sem senha entra bloqueada e com hash vazio (o login recusa hash vazio).
-- Reexecutar e seguro: conta ja copiada NUNCA e sobrescrita, porque a copia
-- do provedor antigo pode estar desatualizada (senha trocada, e-mail trocado,
-- bloqueio feito ja no Atlas).
-- E-mail repetido (sem diferenciar maiusculas) entre contas ainda nao
-- copiadas, ou com uma conta ja existente de outro id, interrompe a migracao
-- com a lista: antes o "on conflict" engolia o conflito do indice de e-mail,
-- a conta ficava de fora em silencio e a 002 falhava depois na chave
-- estrangeira. Resolva os duplicados (unifique ou troque o e-mail) e reaplique.
do $$
declare
  v_duplicados text;
begin
  if to_regclass('auth.users') is not null then
    execute $dup$
      with pendentes as (
        select u.id, lower(u.email) as email
          from auth.users u
         where nullif(u.email, '') is not null
           and not exists (select 1 from public.atlas_accounts a where a.id = u.id)
      ), conflitos as (
        select p.email, p.id::text as id from pendentes p
         where exists (select 1 from pendentes o where o.email = p.email and o.id <> p.id)
        union
        select p.email, p.id::text || ' (ja existe como ' || a.id::text || ')'
          from pendentes p join public.atlas_accounts a on lower(a.email) = p.email and a.id <> p.id
      )
      select string_agg(email || ': ' || id, '; ' order by email, id) from conflitos
    $dup$ into v_duplicados;
    if v_duplicados is not null then
      raise exception 'E-mails repetidos impedem copiar contas de auth.users: %', v_duplicados
        using hint = 'Unifique ou troque o e-mail das contas listadas e reaplique este arquivo.';
    end if;

    execute $copy$
      insert into public.atlas_accounts
        (id, email, password_hash, email_confirmed_at, confirmation_token,
         confirmation_sent_at, user_metadata, status, created_at, updated_at)
      select
        u.id,
        coalesce(nullif(lower(u.email), ''), 'sem-email+' || u.id::text || '@atlas.invalid'),
        coalesce(nullif(u.encrypted_password, ''), ''),
        u.email_confirmed_at,
        coalesce(u.confirmation_token, ''),
        u.confirmation_sent_at,
        coalesce(u.raw_user_meta_data, '{}'::jsonb),
        case
          when nullif(u.encrypted_password, '') is null then 'blocked'
          when nullif(u.email, '') is null then 'blocked'
          when p.status = 'bloqueado' then 'blocked'
          when p.status = 'pendente' then 'pending'
          else 'active'
        end,
        coalesce(u.created_at, now()),
        coalesce(u.updated_at, now())
      from auth.users u
      left join public.atlas_profiles p on p.id = u.id
      on conflict (id) do nothing
    $copy$;
  end if;
end
$$;

-- O contexto da API fica em uma configuracao LOCAL da transacao. Nenhum ID
-- fornecido pelo navegador e aceito sem uma sessao valida no servidor.
create or replace function public.atlas_current_user_id()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('atlas.user_id', true), '')::uuid
$$;

revoke all on public.atlas_accounts, public.atlas_sessions, public.atlas_one_time_codes,
  public.atlas_files, public.atlas_file_links from public;
revoke all on public.atlas_accounts, public.atlas_sessions, public.atlas_one_time_codes,
  public.atlas_files, public.atlas_file_links from anon, authenticated;

comment on table public.atlas_accounts is
  'Contas proprias do Atlas. Substitui o provedor externo sem alterar os IDs dos perfis.';
comment on table public.atlas_sessions is
  'Sessoes opacas do Atlas; somente o hash do token fica no banco.';
comment on table public.atlas_one_time_codes is
  'Codigos de uso unico para cadastro, recuperacao e troca de e-mail.';

commit;
