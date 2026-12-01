-- 서버 크론 켜기·끄기 (2026-12-01, 대표님 — cc 「자동화」 화면에서 papercraft.kr 의 Vercel 크론을 켜고 끈다).
--
-- 크론마다 한 줄. enabled = false 면 그 크론 라우트가 Vercel 크론으로 불렸을 때 일을 하지 않고 200 {skipped:"off"} 로 끝난다
-- (src/lib/cron-switch.ts cronEnabled). 줄이 없거나 표를 못 읽으면 켬으로 본다 — 스위치 고장이 크론을 멈추지 않게.
-- 쓰기는 맥 cc 실행기(agents-bd desk_switch.py)가 POST /api/cron/switch(작업자 토큰)로만 한다. 서버 키 전용(RLS, 정책 없음).
create table if not exists public.cron_switches (
  id          text primary key check (id ~ '^[a-z][a-z0-9-]{1,40}$'),
  enabled     boolean not null default true,
  enabled_at  timestamptz,
  updated_at  timestamptz not null default now()
);
alter table public.cron_switches enable row level security;
revoke all on public.cron_switches from anon, authenticated;
notify pgrst, 'reload schema';
