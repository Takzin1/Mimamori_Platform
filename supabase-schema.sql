-- ============================================
-- 見守りくん - Supabase テーブル定義
-- ============================================
-- Supabase ダッシュボードの SQL Editor で実行してください

-- 1. ユーザーテーブル
CREATE TABLE users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  line_user_id TEXT UNIQUE NOT NULL,
  display_name TEXT,
  picture_url TEXT,
  role TEXT DEFAULT 'senior' CHECK (role IN ('senior', 'family')),
  alert_interval_hours INT DEFAULT 12 CHECK (alert_interval_hours IN (6, 12, 24)),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. チェックイン記録テーブル
CREATE TABLE checkins (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  line_user_id TEXT NOT NULL REFERENCES users(line_user_id),
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. 家族リンクテーブル（高齢者 ↔ 家族の紐付け）
CREATE TABLE family_links (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  senior_user_id TEXT NOT NULL REFERENCES users(line_user_id),
  family_user_id TEXT NOT NULL REFERENCES users(line_user_id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(senior_user_id, family_user_id)
);

-- 4. 招待コードテーブル
CREATE TABLE invite_codes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  senior_user_id TEXT NOT NULL REFERENCES users(line_user_id),
  is_used BOOLEAN DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. アラート送信記録テーブル（重複送信防止用）
CREATE TABLE alerts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  senior_user_id TEXT NOT NULL REFERENCES users(line_user_id),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  interval_hours INT NOT NULL
);

-- ── インデックス ──
CREATE INDEX idx_checkins_user_time ON checkins(line_user_id, checked_in_at DESC);
CREATE INDEX idx_family_links_senior ON family_links(senior_user_id);
CREATE INDEX idx_family_links_family ON family_links(family_user_id);
CREATE INDEX idx_alerts_senior_time ON alerts(senior_user_id, sent_at DESC);
CREATE INDEX idx_invite_codes_code ON invite_codes(code) WHERE is_used = FALSE;

-- ── RLS（Row Level Security）ポリシー ──
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE invite_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;

-- このアプリはDB操作をNext.js APIへ集約する。anon/authenticated向けの
-- 全件許可ポリシーは作らず、service_roleだけがサーバー側で操作する。
REVOKE ALL ON TABLE users, checkins, family_links, invite_codes, alerts
  FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE users, checkins, family_links, invite_codes, alerts
  TO service_role;
