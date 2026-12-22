/**
 * Supabase 账号登录与多端云同步客户端
 * 仅使用公开安全的 Project URL 与 anon public key（配合 RLS 行级安全策略）。
 * 若 CDN 未加载或网络不可用，自动降级为纯本地模式，不影响刷题。
 */

(function () {
    const SUPABASE_URL = 'https://onqrfgghmioecrulmqlo.supabase.co';
    const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9ucXJmZ2dobWlvZWNydWxtcWxvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc5MjI5MDAsImV4cCI6MjExMzQ5ODkwMH0.BywkFOQJKDlzgohbRZW0lmYGWr6ZGPkZAGLK0Hi3e9c';
    const TABLE_NAME = 'user_study_data';

    function mergeData(local, cloud) {
        const l = local || {};
        const c = cloud || {};

        // 收藏夹与错题本取并集，避免任一端丢失数据
        const favorites = { ...(c.favorites || {}), ...(l.favorites || {}) };
        const wrongs = { ...(c.wrongs || {}), ...(l.wrongs || {}) };

        // 按题型合并练习进度
        const practiceStates = {};
        const types = new Set([
            ...Object.keys(c.practiceStates || {}),
            ...Object.keys(l.practiceStates || {}),
        ]);
        types.forEach((t) => {
            const ls = (l.practiceStates || {})[t] || {};
            const cs = (c.practiceStates || {})[t] || {};
            const lRes = ls.results || {};
            const cRes = cs.results || {};
            const mergedResults = { ...cRes };
            Object.keys(lRes).forEach((k) => {
                // 已提交记录优先保留，两边都提交则保留本地最新
                if (!mergedResults[k] || lRes[k]?.submitted) {
                    mergedResults[k] = lRes[k];
                }
            });
            const mergedDrafts = { ...(cs.drafts || {}), ...(ls.drafts || {}) };
            const lCount = Object.keys(lRes).length;
            const cCount = Object.keys(cRes).length;
            const pickLocalMeta = lCount >= cCount;
            practiceStates[t] = {
                mode: (pickLocalMeta ? ls.mode : cs.mode) || 'sequential',
                chapter: (pickLocalMeta ? ls.chapter : cs.chapter) || 'all',
                currentIndex: pickLocalMeta ? (ls.currentIndex ?? 0) : (cs.currentIndex ?? 0),
                drafts: mergedDrafts,
                results: mergedResults,
            };
        });

        // 本地最新偏好优先，云端兜底
        const settings = { ...(c.settings || {}), ...(l.settings || {}) };
        return { favorites, wrongs, practiceStates, settings };
    }

    function isTableMissingError(err) {
        if (!err) return false;
        const code = String(err.code || '');
        const msg = String(err.message || '').toLowerCase();
        return code === '42P01' || code === 'PGRST205' || (msg.includes('user_study_data') && msg.includes('not'));
    }

    class CloudSyncClient {
        constructor() {
            this.client = null;
            this.user = null;
            this.ready = false;
            this.tableMissing = false;
            this.lastSyncAt = null;
            this.pushTimer = null;
            this.lastPullAt = 0;
        }

        async init(onAuthChange) {
            if (!window.supabase || typeof window.supabase.createClient !== 'function') {
                this.ready = false;
                return { available: false, user: null };
            }
            try {
                this.client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
                    auth: {
                        persistSession: true,
                        autoRefreshToken: true,
                        detectSessionInUrl: true,
                    },
                });
                const { data, error } = await this.client.auth.getSession();
                if (!error && data?.session?.user) {
                    this.user = data.session.user;
                }
                this.client.auth.onAuthStateChange((event, session) => {
                    this.user = session?.user || null;
                    if (typeof onAuthChange === 'function') {
                        onAuthChange(event, this.user);
                    }
                });
                this.ready = true;
                return { available: true, user: this.user };
            } catch (err) {
                console.error('Supabase 初始化失败:', err);
                this.ready = false;
                return { available: false, user: null };
            }
        }

        async signIn(email, password) {
            if (!this.client) return { error: new Error('云同步组件尚未加载，请检查网络或刷新重试') };
            const { data, error } = await this.client.auth.signInWithPassword({ email, password });
            if (!error && data?.user) this.user = data.user;
            return { data, error };
        }

        async signUp(email, password) {
            if (!this.client) return { error: new Error('云同步组件尚未加载，请检查网络或刷新重试') };
            const { data, error } = await this.client.auth.signUp({ email, password });
            if (!error && data?.session?.user) {
                this.user = data.session.user;
            }
            const needsEmailConfirm = !error && data?.user && !data?.session;
            return { data, error, needsEmailConfirm };
        }

        async signOut() {
            this.cancelScheduledPush();
            if (!this.client) return { error: null };
            const { error } = await this.client.auth.signOut();
            this.user = null;
            this.lastSyncAt = null;
            return { error };
        }

        async pull() {
            if (!this.client || !this.user) return { data: null, error: null };
            this.lastPullAt = Date.now();
            const { data, error } = await this.client
                .from(TABLE_NAME)
                .select('favorites, wrongs, practice_states, settings, updated_at')
                .eq('user_id', this.user.id)
                .maybeSingle();

            if (error) {
                if (isTableMissingError(error)) {
                    this.tableMissing = true;
                    return { data: null, error, tableMissing: true };
                }
                return { data: null, error };
            }
            this.tableMissing = false;
            if (!data) return { data: null, error: null };
            this.lastSyncAt = data.updated_at ? new Date(data.updated_at) : new Date();
            return {
                data: {
                    favorites: data.favorites || {},
                    wrongs: data.wrongs || {},
                    practiceStates: data.practice_states || {},
                    settings: data.settings || {},
                    updatedAt: data.updated_at,
                },
                error: null,
            };
        }

        async push(payload) {
            if (!this.client || !this.user) return { error: null };
            const now = new Date().toISOString();
            const row = {
                user_id: this.user.id,
                favorites: payload.favorites || {},
                wrongs: payload.wrongs || {},
                practice_states: payload.practiceStates || {},
                settings: payload.settings || {},
                updated_at: now,
            };
            const { error } = await this.client.from(TABLE_NAME).upsert(row, { onConflict: 'user_id' });
            if (error) {
                if (isTableMissingError(error)) {
                    this.tableMissing = true;
                    return { error, tableMissing: true };
                }
                return { error };
            }
            this.tableMissing = false;
            this.lastSyncAt = new Date(now);
            return { error: null };
        }

        schedulePush(getPayloadFn, onStatus, delayMs = 1200) {
            if (!this.client || !this.user) return;
            this.cancelScheduledPush();
            this.pushTimer = setTimeout(async () => {
                this.pushTimer = null;
                if (typeof onStatus === 'function') onStatus('syncing');
                const res = await this.push(getPayloadFn());
                if (typeof onStatus === 'function') {
                    if (res.tableMissing) onStatus('table_missing');
                    else if (res.error) onStatus('error', res.error);
                    else onStatus('synced');
                }
            }, delayMs);
        }

        cancelScheduledPush() {
            if (this.pushTimer) {
                clearTimeout(this.pushTimer);
                this.pushTimer = null;
            }
        }
    }

    CloudSyncClient.mergeData = mergeData;
    window.CloudSyncClient = CloudSyncClient;
})();
