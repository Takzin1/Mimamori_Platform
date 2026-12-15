-- 寒冷地仕様マイグレーションの読み取り専用確認SQL
-- db/20260731_aws_snow_ai.sql 実行後にSupabase SQL Editorで実行してください。

select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  has_table_privilege('anon', format('public.%I', c.relname), 'select') as anon_can_select,
  has_table_privilege('authenticated', format('public.%I', c.relname), 'select') as authenticated_can_select,
  has_table_privilege('service_role', format('public.%I', c.relname), 'select') as service_role_can_select
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('snow_reports', 'snow_case_events')
order by c.relname;

select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'snow_reports'
  and column_name in (
    'other_text', 'normalized_text', 'short_summary', 'ai_signals', 'ai_mode',
    'triage_level', 'triage_reasons', 'assigned_to', 'acknowledged_at',
    'response_status', 'updated_at'
  )
order by column_name;

select indexname
from pg_indexes
where schemaname = 'public'
  and tablename in ('snow_reports', 'snow_case_events')
order by indexname;
