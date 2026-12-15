-- db/migrations_v1.9.sql  (見守りくん v1.9 家族・地域連携アップデート)
-- Supabase の SQL Editor に貼って実行してください。
-- 既存テーブル（users / checkins / family_links / invite_codes / alerts / crisis_state）は一切変更しません。
-- 追加テーブルは既存の mimamori_alerts と同じく mimamori_ 接頭辞で衝突を回避します。

-- ── 0. mimamori_alerts の自己修復 ─────────────────────────────
-- 既存コード(unwell.ts/safety.ts/mimamori-server.ts)は mimamori_alerts を参照しているが、
-- db/migrations.sql は "alerts" を create if not exists しており、
-- supabase-schema.sql の別定義 alerts が既にあると黙ってスキップされる。
-- 環境によって欠けている場合に備えてここで確実に作成する。
create table if not exists mimamori_alerts (
  id             bigserial primary key,
  senior_user_id text not null,
  kind           text not null check (kind in ('unwell','safety')),
  note           text,
  created_at     timestamptz not null default now(),
  resolved_at    timestamptz
);
create index if not exists mimamori_alerts_senior_kind_created_idx
  on mimamori_alerts (senior_user_id, kind, created_at desc);

-- ── 1. 機能2: 「だいじょうぶ？」(家族→本人) ──────────────────
create table if not exists mimamori_welfare_checks (
  id               bigserial primary key,
  senior_user_id   text not null,          -- 受け取る本人 (users.line_user_id)
  family_user_id   text not null,          -- 送った家族
  message          text not null default 'だいじょうぶ？',
  status           text not null default 'pending' check (status in ('pending','answered')),
  response         text check (response in ('ok','not_great','need_help')),
  sent_at          timestamptz not null default now(),
  responded_at     timestamptz
);
create index if not exists mimamori_wc_senior_idx
  on mimamori_welfare_checks (senior_user_id, sent_at desc);
create index if not exists mimamori_wc_family_cooldown_idx
  on mimamori_welfare_checks (family_user_id, senior_user_id, sent_at desc);

-- ── 2. 機能3: QRワンタイム招待 ────────────────────────────────
-- 既存の invite_codes(6桁コード) は温存。QR用は高エントロピートークンのハッシュのみ保存。
create table if not exists mimamori_invites (
  id             bigserial primary key,
  token_hash     text unique not null,     -- SHA-256(生トークン)。生値は保存しない
  inviter_user_id text not null,           -- 発行者 (line_user_id)
  senior_user_id text not null,            -- 誰の見守りへの招待か
  expires_at     timestamptz not null,
  used_by        text,
  used_at        timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists mimamori_invites_senior_idx
  on mimamori_invites (senior_user_id, created_at desc);

-- ── 3. 機能4: 支援機関（社協・地域包括） ──────────────────────
create table if not exists mimamori_orgs (
  id         text primary key,             -- 例: 'shakyo-chuo'（管理者が採番）
  name       text not null,
  org_type   text not null check (org_type in ('shakyo','chiiki_houkatsu','municipality')),
  staff_key  text not null,                -- 担当者用アクセスキー
  admin_key  text not null,                -- 管理者用アクセスキー（CSV解禁時のみ差が出る）
  created_at timestamptz not null default now()
);

-- 同意（これが無い対象者は支援機関に一切表示されない）
create table if not exists mimamori_consents (
  id               bigserial primary key,
  senior_user_id   text not null,
  org_id           text not null references mimamori_orgs(id),
  granted_by       text not null,          -- 本人 or 家族(代理) の line_user_id
  granted_relation text not null check (granted_relation in ('self','proxy')),
  status           text not null default 'active' check (status in ('active','revoked')),
  granted_at       timestamptz not null default now(),
  revoked_at       timestamptz,
  unique (senior_user_id, org_id, status) deferrable initially deferred
);
create index if not exists mimamori_consents_org_idx
  on mimamori_consents (org_id, status);

-- 対応ケース
create table if not exists mimamori_cases (
  id             bigserial primary key,
  org_id         text not null references mimamori_orgs(id),
  senior_user_id text not null,
  status         text not null default 'unconfirmed' check (status in
    ('unconfirmed','confirmed','contacting_subject','contacting_family','org_responding','resolved','false_alarm')),
  assignee       text,                     -- 担当者名（org内の表示用）
  note           text,
  opened_by      text not null,            -- 起票した担当者名
  opened_at      timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists mimamori_cases_org_idx
  on mimamori_cases (org_id, status, updated_at desc);

-- 監査ログ（追記のみ。閲覧も記録する）
create table if not exists mimamori_audit_logs (
  id          bigserial primary key,
  actor       text not null,               -- line_user_id または org担当者名(org:xxx)
  org_id      text,
  action      text not null,               -- 例: org.view / case.open / case.update / invite.create / consent.grant
  entity_type text,
  entity_id   text,
  detail      jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists mimamori_audit_entity_idx
  on mimamori_audit_logs (entity_type, entity_id, created_at desc);
create index if not exists mimamori_audit_org_idx
  on mimamori_audit_logs (org_id, created_at desc);

-- ── RLS ──────────────────────────────────────────────────────
-- 新テーブルはすべて API Routes（service_role・RLSバイパス）経由でのみ操作する。
-- anon からのポリシーは作らない = anonキーでは読めない（既存テーブルより厳格）。
alter table mimamori_alerts        enable row level security;
alter table mimamori_welfare_checks enable row level security;
alter table mimamori_invites        enable row level security;
alter table mimamori_orgs           enable row level security;
alter table mimamori_consents       enable row level security;
alter table mimamori_cases          enable row level security;
alter table mimamori_audit_logs     enable row level security;

REVOKE ALL ON TABLE
  mimamori_alerts,
  mimamori_welfare_checks,
  mimamori_invites,
  mimamori_orgs,
  mimamori_consents,
  mimamori_cases,
  mimamori_audit_logs
FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  mimamori_alerts,
  mimamori_welfare_checks,
  mimamori_invites,
  mimamori_orgs,
  mimamori_consents,
  mimamori_cases,
  mimamori_audit_logs
TO service_role;

-- ── デモ用の支援機関（キーは必ず変更してください） ──────────────
insert into mimamori_orgs (id, name, org_type, staff_key, admin_key)
values ('shakyo-demo', 'デモ社会福祉協議会', 'shakyo', 'CHANGE-ME-staff', 'CHANGE-ME-admin')
on conflict (id) do nothing;
