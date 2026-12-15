-- db/migrations.sql  (2026-06-27)
-- 危機モード状態 crisis_state とアラート alerts を追加。
-- 既存テーブル（users / family_links / checkins / invite_codes 等）は触りません。
-- Supabase の SQL Editor に貼って実行してください。

-- 危機モードの状態（最新の1行 = 現在の状態）
create table if not exists crisis_state (
  id             bigserial primary key,
  active         boolean not null default false,
  label          text,
  region         text,
  activated_by   text,
  activated_at   timestamptz,
  deactivated_at timestamptz,
  created_at     timestamptz not null default now()
);

-- アラート（体調不良 / 危機時の無事確認）
--   kind='unwell' : 体調がよくないボタン
--   kind='safety' : 危機モード中の「無事です」ボタン
--   senior_user_id は users.line_user_id（LINEのuserId）を入れる
create table if not exists alerts (
  id             bigserial primary key,
  senior_user_id text not null,
  kind           text not null check (kind in ('unwell','safety')),
  note           text,
  created_at     timestamptz not null default now(),
  resolved_at    timestamptz
);

create index if not exists alerts_senior_kind_created_idx
  on alerts (senior_user_id, kind, created_at desc);

-- 平常時(OFF)を1行入れておく
insert into crisis_state (active) values (false);
