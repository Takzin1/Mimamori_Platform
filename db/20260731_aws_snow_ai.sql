-- 見守りくん寒冷地仕様: 方言標準化・案件トリアージ・再通知
-- Supabase SQL Editor でバックアップ確認後に実行してください。

alter table public.users add column if not exists area text;

create table if not exists public.snow_reports (
  id bigint generated always as identity primary key,
  senior_user_id text not null references public.users(line_user_id),
  area text,
  snow_blocked_entrance boolean not null default false,
  need_snow_removal boolean not null default false,
  lack_kerosene boolean not null default false,
  lack_food boolean not null default false,
  lack_medicine boolean not null default false,
  power_outage boolean not null default false,
  water_outage boolean not null default false,
  heating_problem boolean not null default false,
  cannot_go_hospital boolean not null default false,
  cannot_contact_family boolean not null default false,
  other_text text,
  normalized_text text,
  short_summary text,
  ai_signals jsonb not null default '[]'::jsonb,
  ai_confidence text check (ai_confidence in ('high', 'medium', 'low')),
  ai_needs_confirmation boolean not null default false,
  ai_confirmation_question text,
  ai_mode text not null default 'fallback'
    check (ai_mode in ('bedrock', 'fallback', 'not_used')),
  ai_model_id text,
  triage_level text not null default 'normal'
    check (triage_level in ('normal', 'priority', 'urgent_confirmation')),
  triage_reasons jsonb not null default '[]'::jsonb,
  response_status text not null default 'pending'
    check (response_status in ('pending', 'in_progress', 'resolved')),
  assigned_to text,
  acknowledged_at timestamptz,
  responder_note text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 既存の snow_reports がある環境にも適用できるよう全追加列を冪等化する。
alter table public.snow_reports add column if not exists area text;
alter table public.snow_reports add column if not exists snow_blocked_entrance boolean not null default false;
alter table public.snow_reports add column if not exists need_snow_removal boolean not null default false;
alter table public.snow_reports add column if not exists lack_kerosene boolean not null default false;
alter table public.snow_reports add column if not exists lack_food boolean not null default false;
alter table public.snow_reports add column if not exists lack_medicine boolean not null default false;
alter table public.snow_reports add column if not exists power_outage boolean not null default false;
alter table public.snow_reports add column if not exists water_outage boolean not null default false;
alter table public.snow_reports add column if not exists heating_problem boolean not null default false;
alter table public.snow_reports add column if not exists cannot_go_hospital boolean not null default false;
alter table public.snow_reports add column if not exists cannot_contact_family boolean not null default false;
alter table public.snow_reports add column if not exists other_text text;
alter table public.snow_reports add column if not exists normalized_text text;
alter table public.snow_reports add column if not exists short_summary text;
alter table public.snow_reports add column if not exists ai_signals jsonb not null default '[]'::jsonb;
alter table public.snow_reports add column if not exists ai_confidence text;
alter table public.snow_reports add column if not exists ai_needs_confirmation boolean not null default false;
alter table public.snow_reports add column if not exists ai_confirmation_question text;
alter table public.snow_reports add column if not exists ai_mode text not null default 'fallback';
alter table public.snow_reports add column if not exists ai_model_id text;
alter table public.snow_reports add column if not exists triage_level text not null default 'normal';
alter table public.snow_reports add column if not exists triage_reasons jsonb not null default '[]'::jsonb;
alter table public.snow_reports add column if not exists response_status text not null default 'pending';
alter table public.snow_reports add column if not exists assigned_to text;
alter table public.snow_reports add column if not exists acknowledged_at timestamptz;
alter table public.snow_reports add column if not exists responder_note text;
alter table public.snow_reports add column if not exists resolved_at timestamptz;
alter table public.snow_reports add column if not exists created_at timestamptz not null default now();
alter table public.snow_reports add column if not exists updated_at timestamptz not null default now();

create index if not exists snow_reports_status_created_idx
  on public.snow_reports(response_status, created_at);
create index if not exists snow_reports_triage_status_created_idx
  on public.snow_reports(triage_level, response_status, created_at);
create index if not exists snow_reports_area_status_idx
  on public.snow_reports(area, response_status);
create index if not exists snow_reports_senior_created_idx
  on public.snow_reports(senior_user_id, created_at desc);

create table if not exists public.snow_case_events (
  id bigint generated always as identity primary key,
  report_id bigint not null references public.snow_reports(id) on delete cascade,
  event_type text not null,
  event_key text not null,
  actor_type text not null default 'system',
  actor_id text,
  delivery_status text check (delivery_status in ('pending', 'sent', 'failed')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(report_id, event_type, event_key)
);

create index if not exists snow_case_events_report_created_idx
  on public.snow_case_events(report_id, created_at desc);

create or replace function public.set_snow_report_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists snow_reports_set_updated_at on public.snow_reports;
create trigger snow_reports_set_updated_at
before update on public.snow_reports
for each row execute function public.set_snow_report_updated_at();

-- 公開スキーマのためRLSを必ず有効化。ブラウザのanon/authenticatedへは
-- ポリシーを作らず、Next.js APIとAWS Lambdaのservice_roleだけが操作する。
alter table public.snow_reports enable row level security;
alter table public.snow_case_events enable row level security;
revoke all on table public.snow_reports from anon, authenticated;
revoke all on table public.snow_case_events from anon, authenticated;
grant select, insert, update, delete on table public.snow_reports to service_role;
grant select, insert, update, delete on table public.snow_case_events to service_role;

do $$
declare
  sequence_name text;
begin
  foreach sequence_name in array array[
    pg_get_serial_sequence('public.snow_reports', 'id'),
    pg_get_serial_sequence('public.snow_case_events', 'id')
  ]
  loop
    if sequence_name is not null then
      execute format('grant usage, select on sequence %s to service_role', sequence_name);
    end if;
  end loop;
end;
$$;

revoke execute on function public.set_snow_report_updated_at() from public;


-- ── Last-mile Case transition primitive ─────────────────────
-- 管理画面のCase更新を「案件更新 + 担当変更 + 監査イベント」の1 transactionにする。
-- expected_updated_at を楽観ロック用versionとして使い、古い画面からの上書きを拒否する。
create or replace function public.transition_snow_case(
  p_report_id bigint,
  p_expected_status text,
  p_expected_assignee text,
  p_expected_updated_at timestamptz,
  p_next_status text,
  p_actor text,
  p_note text,
  p_event_key text
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_case public.snow_reports%rowtype;
  v_now timestamptz := now();
  v_actor text := nullif(left(trim(coalesce(p_actor, '')), 100), '');
  v_note text := nullif(left(trim(coalesce(p_note, '')), 500), '');
  v_next_assignee text;
  v_event_type text;
begin
  if p_next_status not in ('pending', 'in_progress', 'resolved') then
    return jsonb_build_object('ok', false, 'invalid', true, 'reason', 'invalid_status');
  end if;

  if p_next_status <> 'pending' and v_actor is null then
    return jsonb_build_object('ok', false, 'invalid', true, 'reason', 'actor_required');
  end if;

  select *
    into v_case
    from public.snow_reports
   where id = p_report_id
   for update;

  if not found then
    return jsonb_build_object('ok', false, 'notFound', true);
  end if;

  if v_case.response_status is distinct from p_expected_status
     or v_case.assigned_to is distinct from p_expected_assignee
     or v_case.updated_at is distinct from p_expected_updated_at then
    return jsonb_build_object(
      'ok', false,
      'conflict', true,
      'currentStatus', v_case.response_status,
      'currentAssignee', v_case.assigned_to,
      'currentUpdatedAt', v_case.updated_at
    );
  end if;

  -- 許可する遷移だけをDB側でも固定する。
  -- pending -> in_progress: 引受
  -- in_progress -> in_progress: 引継ぎ/メモ更新
  -- in_progress -> resolved: 支援完了
  -- in_progress -> pending: 誤引受等のリセット
  -- resolved -> pending: 再開
  if not (
    (v_case.response_status = 'pending' and p_next_status = 'in_progress')
    or (v_case.response_status = 'in_progress' and p_next_status in ('in_progress', 'resolved', 'pending'))
    or (v_case.response_status = 'resolved' and p_next_status = 'pending')
  ) then
    return jsonb_build_object(
      'ok', false,
      'invalid', true,
      'reason', 'invalid_transition',
      'currentStatus', v_case.response_status,
      'nextStatus', p_next_status
    );
  end if;

  v_next_assignee := case
    when p_next_status = 'pending' then null
    else v_actor
  end;

  v_event_type := case
    when p_next_status = 'pending' and v_case.response_status = 'resolved'
      then 'case_reopened'
    when p_next_status = 'pending'
      then 'case_reset'
    when p_next_status = 'in_progress' and v_case.response_status = 'pending'
      then 'case_claimed'
    when p_next_status = 'in_progress'
         and v_case.response_status = 'in_progress'
         and v_case.assigned_to is distinct from v_next_assignee
      then 'case_handed_off'
    when p_next_status = 'resolved' and v_case.response_status <> 'resolved'
      then 'case_completed'
    else 'case_updated'
  end;

  update public.snow_reports
     set response_status = p_next_status,
         assigned_to = v_next_assignee,
         acknowledged_at = case
           when p_next_status = 'pending' then null
           else coalesce(v_case.acknowledged_at, v_now)
         end,
         responder_note = v_note,
         resolved_at = case
           when p_next_status = 'resolved' then v_now
           else null
         end
   where id = p_report_id
   returning * into v_case;

  insert into public.snow_case_events (
    report_id,
    event_type,
    event_key,
    actor_type,
    actor_id,
    detail
  )
  values (
    p_report_id,
    v_event_type,
    p_event_key,
    'admin',
    v_actor,
    jsonb_build_object(
      'previousStatus', p_expected_status,
      'nextStatus', p_next_status,
      'previousAssignee', p_expected_assignee,
      'nextAssignee', v_next_assignee,
      'note', v_note
    )
  );

  return jsonb_build_object(
    'ok', true,
    'eventType', v_event_type,
    'status', v_case.response_status,
    'assignee', v_case.assigned_to,
    'updatedAt', v_case.updated_at,
    'acknowledgedAt', v_case.acknowledged_at,
    'resolvedAt', v_case.resolved_at
  );
end;
$$;

revoke execute on function public.transition_snow_case(
  bigint, text, text, timestamptz, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.transition_snow_case(
  bigint, text, text, timestamptz, text, text, text, text
) to service_role;
