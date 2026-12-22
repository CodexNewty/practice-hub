-- 在 Supabase Dashboard -> SQL Editor 中粘贴执行本脚本
-- 创建用户学习数据表（每位登录用户一行，受 RLS 保护，仅能读写自己的数据）

create table if not exists public.user_study_data (
    user_id uuid primary key references auth.users(id) on delete cascade,
    favorites jsonb not null default '{}'::jsonb,
    wrongs jsonb not null default '{}'::jsonb,
    practice_states jsonb not null default '{}'::jsonb,
    settings jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
);

-- 开启行级安全（RLS）
alter table public.user_study_data enable row level security;

-- 允许登录用户查看自己的数据
drop policy if exists "Users can read own study data" on public.user_study_data;
create policy "Users can read own study data"
    on public.user_study_data
    for select
    using (auth.uid() = user_id);

-- 允许登录用户插入自己的数据
drop policy if exists "Users can insert own study data" on public.user_study_data;
create policy "Users can insert own study data"
    on public.user_study_data
    for insert
    with check (auth.uid() = user_id);

-- 允许登录用户更新自己的数据
drop policy if exists "Users can update own study data" on public.user_study_data;
create policy "Users can update own study data"
    on public.user_study_data
    for update
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

-- 允许登录用户删除自己的数据
drop policy if exists "Users can delete own study data" on public.user_study_data;
create policy "Users can delete own study data"
    on public.user_study_data
    for delete
    using (auth.uid() = user_id);
