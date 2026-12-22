/**
 * 供配电技术智能练习与模拟考试系统
 * - 修复原版 Bug 1：选完选项立即解锁提交按钮（支持填空输入实时解锁）
 * - 修复原版 Bug 2：无论是否开启“答对自动跳转”，“下一题”按钮始终可见可用
 * - 新增：答题卡（题目序号选择器，灰色未答 / 蓝色已答 / 绿色答对 / 红色答错 / 橙框当前 / 星标收藏）
 * - 新增：全真模拟考试（标准100分结构 / 客观题速测 / 本类模拟），全部答完交卷统一出分与解析
 */

const TYPE_META = {
    choice: { key: 'choice', name: '选择题', short: '选择', icon: '📝', file: 'data/choice.json', objective: true },
    fill: { key: 'fill', name: '填空题', short: '填空', icon: '✏️', file: 'data/fill.json', objective: true },
    short_answer: { key: 'short_answer', name: '简答题', short: '简答', icon: '💡', file: 'data/short_answer.json', objective: false },
    calculation: { key: 'calculation', name: '计算题', short: '计算', icon: '🧮', file: 'data/calculation.json', objective: false },
};
const TYPE_KEYS = ['choice', 'fill', 'short_answer', 'calculation'];
const STORAGE_PREFIX = 'gpd_v2_';

const STAR_SVG = `<svg class="fav-star-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg>`;

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function normalizeAnswer(str) {
    return String(str ?? '')
        .trim()
        .toLowerCase()
        .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
        .replace(/[，。；：、！？（）\s]+/g, '')
        .replace(/％/g, '%')
        .replace(/＋/g, '+')
        .replace(/－/g, '-')
        .replace(/±/g, '±');
}

function shuffleArray(arr) {
    const out = [...arr];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

function formatDuration(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function resolveResponsiveMath(html) {
    if (typeof html !== 'string' || !html.includes('@@')) return html;
    const isNarrow = window.innerWidth <= 768;
    if (isNarrow) {
        return html
            .replace(/@@\\approx/g, '\\\\ &\\approx')
            .replace(/@@=/g, '\\\\ &=')
            .replace(/@@\+/g, '\\\\ &\\quad +')
            .replace(/@@-/g, '\\\\ &\\quad -');
    }
    return html
        .replace(/@@\\approx/g, '\\approx')
        .replace(/@@=/g, '=')
        .replace(/@@\+/g, '+')
        .replace(/@@-/g, '-');
}

class StorageStore {
    get(key, fallback) {
        try {
            const raw = localStorage.getItem(STORAGE_PREFIX + key);
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    }
    set(key, val) {
        try {
            localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(val));
        } catch {}
    }
}

class GongpeidianApp {
    constructor() {
        this.store = new StorageStore();
        this.bank = { choice: [], fill: [], short_answer: [], calculation: [] };
        this.favorites = this.store.get('favorites', {}); // key: `${type}_${id}` -> true
        this.wrongs = this.store.get('wrongs', {});       // key: `${type}_${id}` -> true
        this.practiceStates = this.store.get('practice_states', {});
        this.settings = this.store.get('settings', { autoNext: true, compactMode: false });

        // 当前会话
        this.view = 'home'; // 'home' | 'quiz' | 'collection' | 'report'
        this.collectionKind = 'wrong'; // 'wrong' | 'favorites'
        this.collectionTypeFilter = 'all';
        this.sessionKind = 'practice'; // 'practice' | 'exam'
        this.currentType = 'choice';
        this.mode = 'sequential'; // 'sequential' | 'random' | 'wrong' | 'favorites' | 'review' | 'type_exam'
        this.chapter = 'all';
        this.order = []; // 练习: [{type, idx}], 考试: [{type, idx, q, points}]
        this.currentIndex = 0;

        // 作答记录（按 `${type}_${q.id}` 索引）
        this.drafts = {};   // choice: number, fill: string[], subjective: string
        this.results = {};  // { submitted: bool, isCorrect: bool|null }
        this.autoNextTimer = null;

        // 模拟考试状态
        this.examPreset = 'standard';
        this.examElapsedSec = 0;
        this.examTimer = null;
        this.lastExamSnapshot = null;
        this.reportFilter = 'all';

        // 云同步状态
        this.cloud = window.CloudSyncClient ? new window.CloudSyncClient() : null;
        this.authMode = 'login'; // 'login' | 'register'
        this.syncStatus = 'idle'; // 'idle' | 'syncing' | 'synced' | 'table_missing' | 'error'

        this.bindEvents();
        this.setupDialogLightDismissFallback();
        this.init();
    }

    async init() {
        $('autoNextCheckbox').checked = !!this.settings.autoNext;
        this.applyCompactMode(!!this.settings.compactMode);
        await this.loadAllBanks();
        this.renderHomeStats();
        this.showView('home');

        // 异步初始化云同步（不阻塞本地刷题）
        if (this.cloud) {
            const { user } = await this.cloud.init(async (event, nextUser) => {
                this.updateAuthUI();
                if (event === 'SIGNED_IN' && nextUser) {
                    await this.syncWithCloud('merge', { silent: true });
                }
            });
            this.updateAuthUI();
            if (user) {
                await this.syncWithCloud('merge', { silent: true });
            }
        }
    }

    getLocalSyncPayload() {
        return {
            favorites: this.favorites,
            wrongs: this.wrongs,
            practiceStates: this.practiceStates,
            settings: this.settings,
        };
    }

    applyMergedPayload(merged) {
        this.favorites = merged.favorites || {};
        this.wrongs = merged.wrongs || {};
        this.practiceStates = merged.practiceStates || {};
        this.settings = { ...this.settings, ...(merged.settings || {}) };

        this.store.set('favorites', this.favorites);
        this.store.set('wrongs', this.wrongs);
        this.store.set('practice_states', this.practiceStates);
        this.store.set('settings', this.settings);

        $('autoNextCheckbox').checked = !!this.settings.autoNext;
        this.applyCompactMode(!!this.settings.compactMode);

        // 同步刷新当前视图状态
        if (this.view === 'home') {
            this.renderHomeStats();
        } else if (this.view === 'collection') {
            this.renderCollectionView();
        } else if (this.view === 'quiz' && this.sessionKind === 'practice') {
            const st = this.practiceStates[this.currentType];
            if (st) {
                this.drafts = { ...(st.drafts || {}) };
                this.results = { ...(st.results || {}) };
            }
            if (this.mode === 'review') this.renderReviewMode();
            else this.renderQuestion();
            this.updateStatsBar();
        }
    }

    scheduleCloudPush() {
        if (!this.cloud || !this.cloud.user) return;
        this.cloud.schedulePush(
            () => this.getLocalSyncPayload(),
            (status, err) => {
                this.syncStatus = status;
                this.updateAuthUI();
                if (status === 'error' && err) {
                    console.warn('云同步上传失败:', err);
                }
            },
        );
    }

    async syncWithCloud(mode = 'merge', { silent = false } = {}) {
        if (!this.cloud || !this.cloud.user) return;
        this.syncStatus = 'syncing';
        this.updateAuthUI();
        this.setAuthFeedback($('authLoggedInFeedback'), '', false);

        if (mode === 'push') {
            const res = await this.cloud.push(this.getLocalSyncPayload());
            if (res.tableMissing) {
                this.syncStatus = 'table_missing';
                this.updateAuthUI();
                this.setAuthFeedback($('authLoggedInFeedback'), '云端数据表 user_study_data 尚未创建，请先在 Supabase SQL Editor 运行建表 SQL。', false);
                return;
            }
            if (res.error) {
                this.syncStatus = 'error';
                this.updateAuthUI();
                this.setAuthFeedback($('authLoggedInFeedback'), `上传失败：${res.error.message || res.error}`, false);
                return;
            }
            this.syncStatus = 'synced';
            this.updateAuthUI();
            if (!silent) this.toast('已将本地进度覆盖至云端', 'success');
            return;
        }

        const pullRes = await this.cloud.pull();
        if (pullRes.tableMissing) {
            this.syncStatus = 'table_missing';
            this.updateAuthUI();
            this.setAuthFeedback($('authLoggedInFeedback'), '云端数据表 user_study_data 尚未创建，请先在 Supabase SQL Editor 运行建表 SQL。', false);
            return;
        }
        if (pullRes.error) {
            this.syncStatus = 'error';
            this.updateAuthUI();
            if (!silent) this.setAuthFeedback($('authLoggedInFeedback'), `拉取失败：${pullRes.error.message || pullRes.error}`, false);
            return;
        }

        if (mode === 'pull') {
            if (pullRes.data) {
                this.applyMergedPayload(pullRes.data);
                this.syncStatus = 'synced';
                this.updateAuthUI();
                if (!silent) this.toast('已用云端进度覆盖本地', 'success');
            } else {
                this.syncStatus = 'synced';
                this.updateAuthUI();
                if (!silent) this.toast('云端暂无备份数据');
            }
            return;
        }

        // 默认双向智能合并
        if (pullRes.data) {
            const merged = window.CloudSyncClient.mergeData(this.getLocalSyncPayload(), pullRes.data);
            this.applyMergedPayload(merged);
            const pushRes = await this.cloud.push(merged);
            this.syncStatus = pushRes.error ? (pushRes.tableMissing ? 'table_missing' : 'error') : 'synced';
        } else {
            const pushRes = await this.cloud.push(this.getLocalSyncPayload());
            this.syncStatus = pushRes.error ? (pushRes.tableMissing ? 'table_missing' : 'error') : 'synced';
        }
        this.updateAuthUI();
        if (!silent && this.syncStatus === 'synced') {
            this.toast('云同步完成 ✅', 'success');
        }
    }

    updateAuthUI() {
        const btn = $('authBtn');
        const txt = $('authBtnText');
        const user = this.cloud?.user;
        const loggedIn = !!user;

        btn.classList.toggle('is-logged-in', loggedIn);
        btn.classList.toggle('is-syncing', loggedIn && this.syncStatus === 'syncing');
        btn.classList.toggle('is-error', loggedIn && (this.syncStatus === 'error' || this.syncStatus === 'table_missing'));

        if (loggedIn) {
            const shortName = (user.email || '已登录').split('@')[0];
            txt.textContent = shortName;
            btn.title = `已登录 ${user.email}（点击查看同步状态）`;
        } else {
            txt.textContent = '登录同步';
            btn.title = '账号登录与多端同步';
        }

        $('authLoggedOutPane').hidden = loggedIn;
        $('authLoggedInPane').hidden = !loggedIn;
        if (loggedIn) {
            $('authUserEmail').textContent = user.email || '';
            const badge = $('authSyncStatusBadge');
            badge.className = 'auth-status-badge';
            if (this.syncStatus === 'syncing') {
                badge.textContent = '同步中...';
                badge.classList.add('is-warn');
            } else if (this.syncStatus === 'table_missing') {
                badge.textContent = '待建数据表';
                badge.classList.add('is-warn');
            } else if (this.syncStatus === 'error') {
                badge.textContent = '同步异常';
                badge.classList.add('is-error');
            } else if (this.syncStatus === 'synced') {
                badge.textContent = '已同步';
            } else {
                badge.textContent = '已连接';
            }
            const t = this.cloud.lastSyncAt;
            $('authLastSyncText').textContent = t
                ? `上次同步：${t.toLocaleString('zh-CN', { hour12: false })}`
                : '上次同步：尚未同步';
        }
    }

    setAuthFeedback(el, msg, isSuccess = false) {
        if (!el) return;
        if (!msg) {
            el.hidden = true;
            el.textContent = '';
            return;
        }
        el.hidden = false;
        el.textContent = msg;
        el.classList.toggle('is-success', !!isSuccess);
    }

    setAuthMode(mode) {
        this.authMode = mode;
        const isLogin = mode === 'login';
        $('authTabLogin').classList.toggle('active', isLogin);
        $('authTabLogin').setAttribute('aria-selected', isLogin ? 'true' : 'false');
        $('authTabRegister').classList.toggle('active', !isLogin);
        $('authTabRegister').setAttribute('aria-selected', !isLogin ? 'true' : 'false');
        $('authSubmitBtn').textContent = isLogin ? '登录并同步' : '注册并开启同步';
        $('authPasswordInput').autocomplete = isLogin ? 'current-password' : 'new-password';
        this.setAuthFeedback($('authFeedback'), '');
    }

    applyCompactMode(on) {
        this.settings.compactMode = !!on;
        $('quizView').classList.toggle('is-compact', !!on);
        const btn = $('compactToggleBtn');
        if (btn) {
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.querySelector('.compact-btn-icon').textContent = on ? '🔽' : '🔼';
            btn.querySelector('.compact-btn-text').textContent = on ? '展开' : '精简';
        }
        this.updateCompactMeta();
    }

    updateCompactMeta() {
        const el = $('compactInlineMeta');
        if (!el) return;
        if (this.sessionKind === 'exam') {
            el.textContent = formatDuration(this.examElapsedSec);
        } else {
            el.textContent = '';
        }
    }

    async loadAllBanks() {
        await Promise.all(TYPE_KEYS.map(async (k) => {
            try {
                const res = await fetch(`${TYPE_META[k].file}?v=2`);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                this.bank[k] = await res.json();
            } catch (err) {
                console.error(`加载 ${k} 题库失败:`, err);
                this.bank[k] = [];
                this.toast(`${TYPE_META[k].name}题库加载失败，请确认使用 HTTP 服务打开`, 'error');
            }
        }));
    }

    /* ---------------- 通用 UI ---------------- */
    toast(msg, kind = 'info') {
        const container = $('toastContainer');
        const el = document.createElement('div');
        el.className = `toast ${kind}`;
        el.textContent = msg;
        container.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            el.style.transition = 'opacity 0.25s ease';
            setTimeout(() => el.remove(), 260);
        }, 2100);
    }

    async confirm(title, message, okText = '确认') {
        const dlg = $('confirmDialog');
        $('confirmTitle').textContent = title;
        $('confirmMessage').textContent = message;
        $('confirmOkBtn').textContent = okText;
        dlg.returnValue = '';
        dlg.showModal();
        return new Promise((resolve) => {
            const onClose = () => {
                const val = dlg.returnValue;
                dlg.returnValue = '';
                dlg.removeEventListener('close', onClose);
                resolve(val === 'confirm');
            };
            dlg.addEventListener('close', onClose);
        });
    }

    openLightbox(src) {
        if (!src) return;
        $('lightboxImg').src = src;
        $('lightboxDialog').showModal();
    }

    renderMath(el) {
        if (!el || typeof window.renderMathInElement !== 'function') return;
        try {
            window.renderMathInElement(el, {
                delimiters: [
                    { left: '$$', right: '$$', display: true },
                    { left: '\\(', right: '\\)', display: false },
                ],
                throwOnError: false,
            });
        } catch (err) {
            console.warn('KaTeX 渲染异常:', err);
        }
    }

    renderMathInBatches(container) {
        if (!container || typeof window.renderMathInElement !== 'function') return;
        const token = (this._mathRenderToken = (this._mathRenderToken || 0) + 1);
        const cards = [...container.querySelectorAll('.review-card, .collection-item-card, .report-item')];
        if (cards.length === 0) {
            this.renderMath(container);
            return;
        }
        // 首屏先让按钮切换完成绘制，再分帧渲染公式，彻底消除点击卡顿
        let i = 0;
        const step = () => {
            if (token !== this._mathRenderToken) return;
            const end = Math.min(i + (i === 0 ? 2 : 3), cards.length);
            for (; i < end; i++) {
                this.renderMath(cards[i]);
            }
            if (i < cards.length) {
                requestAnimationFrame(step);
            }
        };
        requestAnimationFrame(step);
    }

    setupDialogLightDismissFallback() {
        // 遵循 Modern Web Guidance: 为不支持 closedby 的浏览器补充指针位置判断
        if (!('closedBy' in HTMLDialogElement.prototype)) {
            const outside = (e, dialog) => {
                const r = dialog.getBoundingClientRect();
                return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
            };
            document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
                let pressedOutside = false;
                dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
                dialog.addEventListener('pointerup', (e) => {
                    if (pressedOutside && outside(e, dialog)) dialog.close();
                });
            });
        }
    }

    toggleTheme() {
        const meta = document.querySelector('meta[name="color-scheme"]');
        const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        const current = meta.content === 'dark' ? 'dark' : meta.content === 'light' ? 'light' : (sysDark ? 'dark' : 'light');
        const target = current === 'dark' ? 'light' : 'dark';
        const sysScheme = sysDark ? 'dark' : 'light';
        try {
            if (target === sysScheme) {
                localStorage.removeItem('gpd-color-scheme');
                meta.content = 'light dark';
            } else {
                localStorage.setItem('gpd-color-scheme', target);
                meta.content = target;
            }
        } catch {
            meta.content = target;
        }
    }

    showView(name) {
        this.view = name;
        $('homeView').hidden = name !== 'home';
        $('quizView').hidden = name !== 'quiz';
        $('collectionView').hidden = name !== 'collection';
        $('examResultView').hidden = name !== 'report';
        if (name === 'home') {
            this.stopExamTimer();
            this.cancelAutoNext();
            this.renderHomeStats();
        }
        window.scrollTo({ top: 0, behavior: 'auto' });
    }

    qKey(type, q) {
        return `${type}_${q.id}`;
    }

    getTypeProgress(type) {
        const st = this.practiceStates[type];
        if (!st || !st.results) return { answered: 0, total: this.bank[type].length };
        const answered = Object.values(st.results).filter((r) => r && r.submitted).length;
        return { answered, total: this.bank[type].length };
    }

    renderHomeStats() {
        const totalAll = TYPE_KEYS.reduce((s, k) => s + this.bank[k].length, 0);
        const wrongCount = Object.keys(this.wrongs).length;
        const favCount = Object.keys(this.favorites).length;
        $('homeTotalAll').textContent = totalAll;
        $('homeWrongCount').textContent = wrongCount;
        $('homeFavCount').textContent = favCount;
        $('shortcutWrongCount').textContent = `${wrongCount} 题`;
        $('shortcutFavCount').textContent = `${favCount} 题`;
        $('shortcutWrongDesc').textContent = wrongCount > 0 ? '点击按题型查看与巩固' : '暂无错题，继续保持';
        $('shortcutFavDesc').textContent = favCount > 0 ? '点击按题型浏览收藏' : '做题时点右上角星标收藏';

        const map = {
            choice: ['countChoice', 'progChoice', 'progTextChoice', '已练'],
            fill: ['countFill', 'progFill', 'progTextFill', '已练'],
            short_answer: ['countShort', 'progShort', 'progTextShort', '已掌握'],
            calculation: ['countCalc', 'progCalc', 'progTextCalc', '已掌握'],
        };
        TYPE_KEYS.forEach((k) => {
            const [cntId, barId, txtId, verb] = map[k];
            const { answered, total } = this.getTypeProgress(k);
            $(cntId).textContent = `${total} 题`;
            const pct = total > 0 ? Math.min(100, Math.round((answered / total) * 100)) : 0;
            $(barId).style.width = `${pct}%`;
            $(txtId).textContent = `${verb} ${answered} 题`;
        });
    }

    /* ---------------- 练习模式（顺序/错题本/收藏夹各自独立进度） ---------------- */
    getStateBucketKey(type = this.currentType, mode = this.mode) {
        if (mode === 'wrong') return `${type}__wrong`;
        if (mode === 'favorites') return `${type}__favorites`;
        return type;
    }

    clearWrongDrillItem(key) {
        const type = key.split('_')[0] === 'short' ? 'short_answer' : key.split('_')[0];
        const bucket = this.practiceStates[`${type}__wrong`];
        if (bucket) {
            if (bucket.drafts) delete bucket.drafts[key];
            if (bucket.results) delete bucket.results[key];
        }
        // 若当前就在错题本且刚好重置了非当前正在查看的项，不干扰当前视图
    }

    loadStateBucket(type, mode) {
        const bucketKey = this.getStateBucketKey(type, mode);
        const saved = this.practiceStates[bucketKey] || {};
        this.chapter = saved.chapter || 'all';
        this.drafts = { ...(saved.drafts || {}) };
        this.results = { ...(saved.results || {}) };
        return saved;
    }

    startPractice(type, preferredMode = null) {
        this.cancelAutoNext();
        this.stopExamTimer();
        this.sessionKind = 'practice';
        this.currentType = type;

        const baseSaved = this.practiceStates[type] || {};
        this.mode = preferredMode || (baseSaved.mode && baseSaved.mode !== 'type_exam' ? baseSaved.mode : 'sequential');
        if (this.mode === 'review') this.mode = 'sequential';

        const saved = this.loadStateBucket(type, this.mode);
        this.setupChapterOptions();
        this.renderQuickTypeTabs();
        this.buildPracticeOrder(saved.currentIndex || 0);
        this.updateModePills();

        const modeTitle = this.mode === 'wrong' ? '错题练习' : this.mode === 'favorites' ? '收藏练习' : '练习';
        $('quizTitle').textContent = `${TYPE_META[type].icon} ${TYPE_META[type].name}${modeTitle}`;
        $('practiceToolbar').hidden = false;
        $('examInfoBar').hidden = true;
        $('topExamSubmitBtn').hidden = true;
        $('bottomExamSubmitBtn').hidden = true;
        $('bottomNavBtn').hidden = true;
        $('quickTypeTabs').hidden = false;

        this.showView('quiz');
        if (this.mode === 'review') {
            this.renderReviewMode();
        } else {
            $('reviewModeSection').hidden = true;
            $('singleModeSection').hidden = false;
            this.renderQuestion();
        }
        this.updateStatsBar();
    }

    setupChapterOptions() {
        const wrap = $('chapterFilterWrap');
        const sel = $('chapterSelect');
        const chapters = [...new Set(this.bank[this.currentType].map((q) => q.chapter).filter(Boolean))];
        if (chapters.length <= 1) {
            wrap.hidden = true;
            this.chapter = 'all';
            return;
        }
        wrap.hidden = false;
        sel.innerHTML = '<option value="all">全部章节</option>' +
            chapters.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        sel.value = chapters.includes(this.chapter) ? this.chapter : 'all';
        this.chapter = sel.value;
    }

    renderQuickTypeTabs() {
        $('quickTypeTabs').innerHTML = TYPE_KEYS.map((k) => `
            <button type="button" class="quick-tab-btn ${k === this.currentType ? 'active' : ''}" data-switch-type="${k}">
                ${TYPE_META[k].short}
            </button>
        `).join('');
    }

    updateModePills() {
        document.querySelectorAll('#modePills .mode-pill').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.mode === this.mode);
        });
    }

    buildPracticeOrder(restoreIdx = 0) {
        let list = this.bank[this.currentType].map((q, idx) => ({ type: this.currentType, idx, q }));
        if (this.chapter !== 'all') {
            list = list.filter((it) => it.q.chapter === this.chapter);
        }

        if (this.mode === 'wrong') {
            list = list.filter((it) => this.wrongs[this.qKey(it.type, it.q)]);
            if (list.length === 0) {
                this.toast('当前筛选下暂无错题，已切换为顺序练习');
                this.mode = 'sequential';
                this.updateModePills();
                return this.buildPracticeOrder(0);
            }
        } else if (this.mode === 'favorites') {
            list = list.filter((it) => this.favorites[this.qKey(it.type, it.q)]);
            if (list.length === 0) {
                this.toast('当前筛选下暂无收藏，已切换为顺序练习');
                this.mode = 'sequential';
                this.updateModePills();
                return this.buildPracticeOrder(0);
            }
        } else if (this.mode === 'random') {
            list = shuffleArray(list);
        }

        this.order = list;
        this.currentIndex = Math.max(0, Math.min(restoreIdx, Math.max(0, this.order.length - 1)));
    }

    savePracticeState() {
        if (this.sessionKind !== 'practice') return;
        const bucketKey = this.getStateBucketKey(this.currentType, this.mode);
        this.practiceStates[bucketKey] = {
            mode: this.mode === 'review' ? 'sequential' : this.mode,
            chapter: this.chapter,
            currentIndex: this.currentIndex,
            drafts: this.drafts,
            results: this.results,
        };
        this.store.set('practice_states', this.practiceStates);
        this.scheduleCloudPush();
    }

    saveCollections() {
        this.store.set('favorites', this.favorites);
        this.store.set('wrongs', this.wrongs);
        this.scheduleCloudPush();
    }

    setMode(newMode) {
        this.cancelAutoNext();
        if (newMode === 'type_exam') {
            this.startExam('type', this.currentType);
            return;
        }
        // 切换模式前先保存当前桶进度
        if (this.sessionKind === 'practice' && this.mode !== 'review') {
            this.savePracticeState();
        }
        this.mode = newMode;
        const saved = this.loadStateBucket(this.currentType, newMode);
        this.setupChapterOptions();
        this.updateModePills();
        const modeTitle = newMode === 'wrong' ? '错题练习' : newMode === 'favorites' ? '收藏练习' : '练习';
        $('quizTitle').textContent = `${TYPE_META[this.currentType].icon} ${TYPE_META[this.currentType].name}${modeTitle}`;

        if (newMode === 'review') {
            $('singleModeSection').hidden = true;
            $('reviewModeSection').hidden = false;
            this.renderReviewMode();
        } else {
            $('reviewModeSection').hidden = true;
            $('singleModeSection').hidden = false;
            this.buildPracticeOrder(saved.currentIndex || 0);
            this.renderQuestion();
            this.savePracticeState();
        }
        this.updateStatsBar();
    }

    /* ---------------- 模拟考试模式 ---------------- */
    startExam(preset = 'standard', singleType = null) {
        this.cancelAutoNext();
        this.stopExamTimer();
        this.sessionKind = 'exam';
        this.examPreset = preset;
        this.drafts = {};
        this.results = {};
        this.currentIndex = 0;

        const pick = (type, n, totalPts) => {
            const pool = shuffleArray(this.bank[type]);
            const chosen = pool.slice(0, Math.min(n, pool.length));
            const per = chosen.length ? totalPts / chosen.length : 0;
            return chosen.map((q) => ({ type, q, points: per }));
        };

        let items = [];
        let title = '🎯 标准综合模拟考试';
        if (preset === 'standard') {
            items = [
                ...pick('choice', 15, 30),
                ...pick('fill', 10, 20),
                ...pick('short_answer', 5, 25),
                ...pick('calculation', 3, 25),
            ];
            title = '🎯 标准综合模拟考试';
        } else if (preset === 'objective') {
            items = [
                ...pick('choice', 20, 60),
                ...pick('fill', 10, 40),
            ];
            title = '⚡ 客观题速测模拟';
        } else if (preset === 'type' && singleType) {
            const maxN = singleType === 'choice' ? 20 : singleType === 'fill' ? 15 : Math.min(10, this.bank[singleType].length);
            items = pick(singleType, maxN, 100);
            title = `📝 ${TYPE_META[singleType].name}模拟测验`;
        }

        if (items.length === 0) {
            this.toast('题库为空，无法生成模拟试卷', 'error');
            return;
        }

        this.order = items;
        this.examMaxScore = Math.round(items.reduce((s, it) => s + it.points, 0));
        this.examTitle = title;
        this.examElapsedSec = 0;

        $('quizTitle').textContent = title;
        $('practiceToolbar').hidden = true;
        $('examInfoBar').hidden = false;
        $('reviewModeSection').hidden = true;
        $('singleModeSection').hidden = false;
        $('quickTypeTabs').hidden = true;
        $('topExamSubmitBtn').hidden = false;
        $('bottomExamSubmitBtn').hidden = false;
        $('bottomNavBtn').hidden = false;

        this.showView('quiz');
        this.startExamTimer();
        this.renderQuestion();
        this.updateStatsBar();
        this.toast('模拟考试开始，全部答完后点击交卷评分');
    }

    startExamTimer() {
        this.stopExamTimer();
        this.examTimer = setInterval(() => {
            this.examElapsedSec++;
            if (this.sessionKind === 'exam' && this.view === 'quiz') {
                $('statVal4').textContent = formatDuration(this.examElapsedSec);
                this.updateCompactMeta();
            }
        }, 1000);
    }

    stopExamTimer() {
        if (this.examTimer) {
            clearInterval(this.examTimer);
            this.examTimer = null;
        }
    }

    isItemAnsweredInDraft(item) {
        const key = this.qKey(item.type, item.q);
        const val = this.drafts[key];
        if (item.type === 'choice') return val !== undefined && val !== null;
        if (item.type === 'fill') return Array.isArray(val) && val.some((s) => String(s ?? '').trim() !== '');
        return typeof val === 'string' && val.trim() !== '';
    }

    async requestSubmitExam() {
        const unanswered = this.order.filter((it) => !this.isItemAnsweredInDraft(it)).length;
        const msg = unanswered > 0
            ? `还有 ${unanswered} 道题未作答，确定现在交卷评分吗？`
            : '全部题目已作答，确定交卷并查看成绩与解析吗？';
        const ok = await this.confirm('确认交卷', msg, '立即交卷');
        if (!ok) return;
        this.finalizeExam();
    }

    evaluateFillAnswers(q, userArr) {
        const expected = q.answers || [];
        const negateRe = /[不非无未没禁否]/;
        const details = expected.map((ans, idx) => {
            const u = normalizeAnswer(userArr?.[idx] ?? '');
            const e = normalizeAnswer(ans);
            let ok = false;
            if (u !== '') {
                if (u === e) {
                    ok = true;
                } else if (!/\d/.test(e) && e.length >= 2) {
                    // 纯文字答案才允许轻微后缀容错；拒绝含数字的模糊子串（如 110 vs 10 / 15% vs 5%）和否定前缀（如 不直接接地 vs 直接接地）
                    const pos = u.indexOf(e);
                    if (pos !== -1) {
                        const prefix = u.slice(0, pos);
                        const suffix = u.slice(pos + e.length);
                        ok = (prefix.length + suffix.length <= 2) && !negateRe.test(prefix) && !negateRe.test(suffix);
                    }
                }
            }
            return { user: String(userArr?.[idx] ?? '').trim(), expected: ans, ok };
        });
        const allOk = details.length > 0 && details.every((d) => d.ok);
        return { allOk, details };
    }

    finalizeExam() {
        this.stopExamTimer();
        const records = this.order.map((item, idx) => {
            const key = this.qKey(item.type, item.q);
            const draft = this.drafts[key];
            if (item.type === 'choice') {
                const answered = draft !== undefined && draft !== null;
                const isCorrect = answered && draft === item.q.correctAnswer;
                return {
                    ...item, index: idx + 1, key, draft, answered,
                    status: isCorrect ? 'correct' : 'incorrect',
                    earned: isCorrect ? item.points : 0,
                };
            }
            if (item.type === 'fill') {
                const { allOk, details } = this.evaluateFillAnswers(item.q, Array.isArray(draft) ? draft : []);
                const answered = Array.isArray(draft) && draft.some((s) => String(s ?? '').trim() !== '');
                const partialCount = details.filter((d) => d.ok).length;
                const earned = details.length ? item.points * (partialCount / details.length) : 0;
                return {
                    ...item, index: idx + 1, key, draft, answered, details,
                    status: allOk ? 'correct' : 'incorrect',
                    earned,
                };
            }
            // 主观题等待自评
            return {
                ...item, index: idx + 1, key, draft: draft || '', answered: !!(draft && draft.trim()),
                status: 'pending',
                earned: 0,
                selfGraded: null, // 'full' | 'zero'
            };
        });

        this.lastExamSnapshot = {
            title: this.examTitle,
            preset: this.examPreset,
            elapsedSec: this.examElapsedSec,
            maxScore: this.examMaxScore,
            records,
        };
        this.reportFilter = 'all';
        document.querySelectorAll('#reportFilterPills .mode-pill').forEach((b) => {
            b.classList.toggle('active', b.dataset.reportFilter === 'all');
        });
        this.renderExamReport();
        this.showView('report');
    }

    renderExamReport() {
        const snap = this.lastExamSnapshot;
        if (!snap) return;

        const earnedSum = snap.records.reduce((s, r) => s + r.earned, 0);
        const displayScore = Math.round(earnedSum * 10) / 10;
        const objRecords = snap.records.filter((r) => TYPE_META[r.type].objective);
        const objCorrect = objRecords.filter((r) => r.status === 'correct').length;
        const subjPending = snap.records.filter((r) => !TYPE_META[r.type].objective && r.status === 'pending').length;

        $('reportTotalScore').textContent = Number.isInteger(displayScore) ? displayScore : displayScore.toFixed(1);
        $('reportMaxScore').textContent = `/ ${snap.maxScore} 分`;
        $('reportTitleBadge').textContent = snap.title;
        $('reportHeadline').textContent = subjPending > 0 ? '客观题已批改，请完成主观题自评' : '模拟考试评卷完成！';
        $('reportSubline').textContent = subjPending > 0
            ? `还有 ${subjPending} 道简答/计算题待自评，点击题目下方的“我答对了 / 未掌握”按钮即可实时更新总分。`
            : '所有题目均已评分，可将错题一键加入错题本强化复习。';

        $('reportMetrics').innerHTML = `
            <span class="metric-chip">用时：<strong>${formatDuration(snap.elapsedSec)}</strong></span>
            <span class="metric-chip">总题数：<strong>${snap.records.length}</strong> 题</span>
            <span class="metric-chip">客观题全对：<strong>${objCorrect}/${objRecords.length}</strong></span>
            ${subjPending > 0 ? `<span class="metric-chip">待自评主观题：<strong>${subjPending}</strong> 题</span>` : ''}
        `;

        const filtered = snap.records.filter((r) => {
            if (this.reportFilter === 'wrong') return r.status === 'incorrect' || !r.answered;
            if (this.reportFilter === 'subjective') return !TYPE_META[r.type].objective;
            return true;
        });

        if (filtered.length === 0) {
            $('reportList').innerHTML = '<div class="empty-state">当前筛选下没有题目 🎉</div>';
            return;
        }

        $('reportList').innerHTML = filtered.map((r) => {
            const meta = TYPE_META[r.type];
            const ptsText = Number.isInteger(r.points) ? r.points : r.points.toFixed(1);
            const earnedText = Number.isInteger(r.earned) ? r.earned : r.earned.toFixed(1);
            const statusClass = r.status === 'correct' ? 'is-correct' : r.status === 'incorrect' ? 'is-incorrect' : 'is-pending';
            const tagText = r.status === 'correct' ? '✅ 正确' : r.status === 'incorrect' ? '❌ 错误' : '⏳ 待自评';
            const tagCls = r.status === 'correct' ? 'correct' : r.status === 'incorrect' ? 'incorrect' : 'pending';

            let bodyHtml = '';
            if (r.type === 'choice') {
                const userLetter = r.answered ? String.fromCharCode(65 + r.draft) : '未作答';
                const rightLetter = String.fromCharCode(65 + r.q.correctAnswer);
                bodyHtml = `
                    <div class="review-card-stem">${r.q.question}</div>
                    <div class="report-ans-compare">
                        <span>你的答案：<strong>${userLetter}</strong></span>
                        <span>正确答案：<strong>${rightLetter}. ${r.q.options[r.q.correctAnswer]}</strong></span>
                    </div>
                `;
            } else if (r.type === 'fill') {
                const userList = (r.details || []).map((d, i) => `空${i + 1}: ${d.user || '未填'}`).join(' ｜ ');
                bodyHtml = `
                    <div class="review-card-stem">${r.q.displayAnswerText || r.q.question}</div>
                    <div class="report-ans-compare"><span>你的填写：<strong>${escapeHtml(userList)}</strong></span></div>
                `;
            } else {
                bodyHtml = `
                    <div class="review-card-stem">${r.q.problem}</div>
                    ${r.draft ? `<div class="review-solution"><strong>你的草稿：</strong><br>${escapeHtml(r.draft).replace(/\n/g, '<br>')}</div>` : ''}
                    <div class="review-solution"><strong>参考答案：</strong><br>${resolveResponsiveMath(r.q.solution)}</div>
                    <div class="subjective-actions" style="margin-top: 12px;">
                        <span style="font-size:13px;color:var(--text-subtle);">对照答案自我评估：</span>
                        <div class="self-grade-group">
                            <button type="button" class="btn btn-sm ${r.selfGraded === 'full' ? 'btn-primary' : 'btn-success-soft'}" data-self-grade="${r.index}:full">✅ 我答对了 (+${ptsText}分)</button>
                            <button type="button" class="btn btn-sm ${r.selfGraded === 'zero' ? 'btn-danger-outline' : 'btn-outline'}" data-self-grade="${r.index}:zero">❌ 未掌握 (0分)</button>
                        </div>
                    </div>
                `;
            }

            return `
                <article class="report-item ${statusClass}">
                    <div class="report-item-head">
                        <div class="question-meta-left">
                            <span class="q-num-badge">第 ${r.index} 题</span>
                            <span class="q-type-tag">${meta.icon} ${meta.name}</span>
                            <span class="q-chapter-tag">${earnedText} / ${ptsText} 分</span>
                        </div>
                        <span class="status-tag ${tagCls}">${tagText}</span>
                    </div>
                    ${bodyHtml}
                </article>
            `;
        }).join('');
        this.renderMathInBatches($('reportList'));
    }

    /* ---------------- 渲染单题 ---------------- */
    renderQuestion() {
        this.cancelAutoNext();
        if (!this.order.length) {
            $('questionStem').innerHTML = '<div class="empty-state">当前条件下没有可用题目</div>';
            $('optionsList').innerHTML = '';
            return;
        }

        const item = this.order[this.currentIndex];
        const { type, q } = item;
        const meta = TYPE_META[type];
        const key = this.qKey(type, q);
        const isExam = this.sessionKind === 'exam';
        const res = isExam ? null : (this.results[key] || null);
        const isSubmitted = !!res?.submitted;

        // 顶部标签（移动端保持简洁单行）
        const isNarrow = window.innerWidth <= 768;
        $('questionNumberBtn').textContent = isNarrow
            ? `${this.currentIndex + 1}/${this.order.length}`
            : `第 ${this.currentIndex + 1} / ${this.order.length} 题`;
        const ptsLabel = typeof item.points === 'number'
            ? (Number.isInteger(item.points) ? item.points : item.points.toFixed(1))
            : '';
        $('questionTypeTag').textContent = isExam
            ? (isNarrow ? `${meta.icon} ${meta.short}` : `${meta.icon} ${meta.name} (${ptsLabel}分)`)
            : (isNarrow ? `${meta.icon} ${meta.short}` : `${meta.icon} ${meta.name}`);
        $('questionChapterTag').textContent = q.chapter || (type === 'short_answer' ? '综合简答' : '综合计算');
        $('questionChapterTag').hidden = false;
        this.updateCompactMeta();

        this.updateFavoriteButton(key);
        $('fillAnswerBox').hidden = true;
        $('resultPanel').hidden = true;
        $('subjectiveWrap').hidden = true;
        $('optionsList').innerHTML = '';

        if (type === 'choice') {
            $('questionStem').innerHTML = q.question;
            const selected = this.drafts[key];
            $('optionsList').innerHTML = q.options.map((opt, idx) => {
                const classes = ['option-item'];
                if (!isSubmitted && selected === idx) classes.push('selected');
                if (isSubmitted) {
                    if (idx === q.correctAnswer) classes.push('correct');
                    else if (idx === selected && !res.isCorrect) classes.push('incorrect');
                }
                return `
                    <li>
                        <button type="button" class="${classes.join(' ')}" data-opt-idx="${idx}" ${isSubmitted ? 'disabled' : ''}>
                            <span class="option-label">${String.fromCharCode(65 + idx)}</span>
                            <span class="option-text">${opt}</span>
                        </button>
                    </li>
                `;
            }).join('');
        } else if (type === 'fill') {
            let blankIdx = 0;
            const savedArr = Array.isArray(this.drafts[key]) ? this.drafts[key] : [];
            const html = q.question.replace(/____/g, () => {
                const i = blankIdx++;
                const val = escapeHtml(savedArr[i] ?? '');
                let cls = 'fill-input';
                if (isSubmitted && res.details?.[i]) {
                    cls += res.details[i].ok ? ' correct' : ' incorrect';
                }
                return `<input type="text" class="${cls}" data-fill-idx="${i}" value="${val}" placeholder="空${i + 1}" ${isSubmitted ? 'readonly' : ''} autocomplete="off">`;
            });
            $('questionStem').innerHTML = html;
        } else {
            // 简答题 / 计算题
            $('questionStem').innerHTML = q.problem;
            $('subjectiveWrap').hidden = false;
            $('solutionContent').innerHTML = resolveResponsiveMath(q.solution) || '暂无参考答案';
            if (isExam) {
                $('toggleSolutionBtn').hidden = true;
                $('selfGradeGroup').hidden = true;
                $('solutionPanel').hidden = true;
                $('examSubjectiveNote').hidden = false;
                $('examSubjectiveNote').value = this.drafts[key] || '';
            } else {
                $('toggleSolutionBtn').hidden = false;
                $('selfGradeGroup').hidden = false;
                $('examSubjectiveNote').hidden = true;
                $('solutionPanel').hidden = !isSubmitted;
                $('toggleSolutionBtn').textContent = isSubmitted ? '🙈 隐藏参考答案' : '💡 显示参考答案';
            }
        }

        // 练习模式显示即时结果面板
        if (isSubmitted && !isExam && (type === 'choice' || type === 'fill')) {
            this.renderResultPanel(type, q, res);
        }

        this.renderMath($('questionCard'));
        this.updateControls();
        this.updateProgress();
        this.updateStatsBar();
    }

    renderResultPanel(type, q, res) {
        const panel = $('resultPanel');
        panel.hidden = false;
        panel.className = `result-panel ${res.isCorrect ? 'is-correct' : 'is-incorrect'}`;
        if (type === 'choice') {
            const ansLetter = String.fromCharCode(65 + q.correctAnswer);
            $('resultContent').innerHTML = res.isCorrect
                ? `<strong>✅ 回答正确！</strong>${q.explanation ? `<br>${q.explanation}` : ''}`
                : `<strong>❌ 回答错误</strong><br>正确答案：<strong>${ansLetter}. ${q.options[q.correctAnswer]}</strong>${q.explanation ? `<br>${q.explanation}` : ''}`;
        } else if (type === 'fill') {
            const ansStr = (q.answers || []).map((a, i) => `空${i + 1}：<strong>${escapeHtml(a)}</strong>`).join('　');
            $('resultContent').innerHTML = res.isCorrect
                ? `<strong>✅ 全部填写正确！</strong>`
                : `<strong>❌ 有误，请核对正确答案：</strong><br>${ansStr}`;
        }
    }

    /* ---------------- 交互与 Bug 修复核心 ---------------- */
    selectOption(idx) {
        const item = this.order[this.currentIndex];
        if (!item || item.type !== 'choice') return;
        const key = this.qKey(item.type, item.q);
        if (this.sessionKind === 'practice' && this.results[key]?.submitted) return;

        this.drafts[key] = idx;
        document.querySelectorAll('#optionsList .option-item').forEach((btn, i) => {
            btn.classList.toggle('selected', i === idx);
        });

        // 关键修复 Bug 1：选中选项后立即刷新按钮状态，解除“提交答案”禁用
        this.updateControls();
        this.updateStatsBar();
        this.savePracticeState();
    }

    submitCurrent() {
        if (this.sessionKind === 'exam') return;
        const item = this.order[this.currentIndex];
        if (!item) return;
        const { type, q } = item;
        const key = this.qKey(type, q);

        if (type === 'choice') {
            const selected = this.drafts[key];
            if (selected === undefined || selected === null) {
                this.toast('请先选择一个选项');
                return;
            }
            const isCorrect = selected === q.correctAnswer;
            this.results[key] = { submitted: true, isCorrect };
            if (isCorrect) {
                delete this.wrongs[key];
            } else {
                this.wrongs[key] = true;
                if (this.mode !== 'wrong') this.clearWrongDrillItem(key);
            }
            this.saveCollections();
            this.savePracticeState();
            this.renderQuestion();

            if (isCorrect && this.settings.autoNext && this.currentIndex < this.order.length - 1) {
                this.autoNextTimer = setTimeout(() => {
                    this.goNext();
                }, 650);
            }
        } else if (type === 'fill') {
            const arr = Array.isArray(this.drafts[key]) ? this.drafts[key] : [];
            if (!arr.some((s) => String(s ?? '').trim() !== '')) {
                this.toast('请先填写至少一个空再提交');
                return;
            }
            const { allOk, details } = this.evaluateFillAnswers(q, arr);
            this.results[key] = { submitted: true, isCorrect: allOk, details };
            if (allOk) {
                delete this.wrongs[key];
            } else {
                this.wrongs[key] = true;
                if (this.mode !== 'wrong') this.clearWrongDrillItem(key);
            }
            this.saveCollections();
            this.savePracticeState();
            this.renderQuestion();

            if (allOk && this.settings.autoNext && this.currentIndex < this.order.length - 1) {
                this.autoNextTimer = setTimeout(() => {
                    this.goNext();
                }, 750);
            }
        }
    }

    markSubjective(known) {
        const item = this.order[this.currentIndex];
        if (!item) return;
        const key = this.qKey(item.type, item.q);
        this.results[key] = { submitted: true, isCorrect: known };
        if (known) {
            delete this.wrongs[key];
        } else {
            this.wrongs[key] = true;
            if (this.mode !== 'wrong') this.clearWrongDrillItem(key);
        }
        this.saveCollections();
        this.savePracticeState();
        this.updateStatsBar();
        this.toast(known ? '已标记为掌握' : '已加入错题本', known ? 'success' : 'info');
        if (known && this.settings.autoNext && this.currentIndex < this.order.length - 1) {
            this.autoNextTimer = setTimeout(() => this.goNext(), 450);
        }
    }

    redoCurrent() {
        const item = this.order[this.currentIndex];
        if (!item) return;
        const key = this.qKey(item.type, item.q);
        delete this.drafts[key];
        delete this.results[key];
        this.savePracticeState();
        this.renderQuestion();
    }

    showFillAnswerHint() {
        const item = this.order[this.currentIndex];
        if (!item || item.type !== 'fill') return;
        const box = $('fillAnswerBox');
        box.hidden = false;
        box.innerHTML = `<strong>参考答案：</strong>${item.q.displayAnswerText || (item.q.answers || []).join(' / ')}`;
    }

    updateControls() {
        const item = this.order[this.currentIndex];
        const isExam = this.sessionKind === 'exam';
        const isFirst = this.currentIndex === 0;
        const isLast = this.currentIndex >= this.order.length - 1;

        $('prevBtn').disabled = isFirst;
        $('navBtnBadge').textContent = `${this.currentIndex + 1}/${Math.max(1, this.order.length)}`;

        // 关键修复 Bug 2：无论是否开启“答对自动跳转”，“下一题”按钮始终可见且布局固定
        $('nextBtn').hidden = false;
        if (isExam) {
            $('nextBtn').textContent = isLast ? '已到末题' : '➡️ 下一题';
            $('nextBtn').disabled = isLast;
            $('submitBtn').hidden = true;
            $('showFillAnswerBtn').hidden = true;
            return;
        }

        $('nextBtn').textContent = isLast ? '🏁 完成练习' : '➡️ 下一题';
        $('nextBtn').disabled = false;

        if (!item) {
            $('submitBtn').hidden = true;
            $('showFillAnswerBtn').hidden = true;
            return;
        }

        const key = this.qKey(item.type, item.q);
        const isSubmitted = !!this.results[key]?.submitted;
        const isObjective = item.type === 'choice' || item.type === 'fill';

        $('submitBtn').hidden = !isObjective;
        $('showFillAnswerBtn').hidden = item.type !== 'fill';

        if (isObjective) {
            if (isSubmitted) {
                $('submitBtn').textContent = '✅ 已提交';
                $('submitBtn').disabled = true;
            } else {
                $('submitBtn').textContent = '✅ 提交答案';
                $('submitBtn').disabled = !this.isItemAnsweredInDraft(item);
            }
        }
    }

    updateProgress() {
        const total = this.order.length;
        const pct = total > 0 ? ((this.currentIndex + 1) / total) * 100 : 0;
        $('progressFill').style.width = `${pct}%`;
    }

    updateStatsBar() {
        const total = this.order.length;
        if (this.sessionKind === 'exam') {
            const answered = this.order.filter((it) => this.isItemAnsweredInDraft(it)).length;
            $('statLabel1').textContent = '总题数';
            $('statVal1').textContent = total;
            $('statLabel2').textContent = '已作答';
            $('statVal2').textContent = answered;
            $('statLabel3').textContent = '未作答';
            $('statVal3').textContent = Math.max(0, total - answered);
            $('statLabel4').textContent = '考试用时';
            $('statVal4').textContent = formatDuration(this.examElapsedSec);
            return;
        }

        let answered = 0;
        let correct = 0;
        this.order.forEach((it) => {
            const r = this.results[this.qKey(it.type, it.q)];
            if (r?.submitted) {
                answered++;
                if (r.isCorrect) correct++;
            }
        });
        const acc = answered > 0 ? Math.round((correct / answered) * 100) : 0;
        $('statLabel1').textContent = '当前题数';
        $('statVal1').textContent = total;
        $('statLabel2').textContent = '已作答';
        $('statVal2').textContent = answered;
        $('statLabel3').textContent = '答对/掌握';
        $('statVal3').textContent = correct;
        $('statLabel4').textContent = '正确率';
        $('statVal4').textContent = `${acc}%`;
    }

    updateFavoriteButton(key) {
        const fav = !!this.favorites[key];
        const btn = $('favoriteBtn');
        btn.classList.toggle('favorited', fav);
        btn.setAttribute('aria-pressed', fav ? 'true' : 'false');
        btn.title = fav ? '取消收藏' : '收藏本题';
    }

    toggleFavorite(explicitKey = null) {
        const item = this.order[this.currentIndex];
        const key = explicitKey || (item ? this.qKey(item.type, item.q) : null);
        if (!key) return;
        if (this.favorites[key]) {
            delete this.favorites[key];
            this.toast('已取消收藏');
        } else {
            this.favorites[key] = true;
            this.toast('已收藏题目', 'success');
        }
        this.saveCollections();
        if (!explicitKey) this.updateFavoriteButton(key);
    }

    cancelAutoNext() {
        if (this.autoNextTimer) {
            clearTimeout(this.autoNextTimer);
            this.autoNextTimer = null;
        }
    }

    goPrev() {
        this.cancelAutoNext();
        if (this.currentIndex > 0) {
            this.currentIndex--;
            this.renderQuestion();
            this.savePracticeState();
        }
    }

    goNext() {
        this.cancelAutoNext();
        if (this.currentIndex < this.order.length - 1) {
            this.currentIndex++;
            this.renderQuestion();
            this.savePracticeState();
        } else if (this.sessionKind === 'practice') {
            let answered = 0;
            let correct = 0;
            this.order.forEach((it) => {
                const r = this.results[this.qKey(it.type, it.q)];
                if (r?.submitted) {
                    answered++;
                    if (r.isCorrect) correct++;
                }
            });
            const acc = answered > 0 ? Math.round((correct / answered) * 100) : 0;
            this.toast(`已完成本组练习！已答 ${answered}/${this.order.length}，正确率 ${acc}%`, 'success');
            if (answered < this.order.length) {
                this.openNavigator();
            }
        }
    }

    jumpTo(idx) {
        this.cancelAutoNext();
        if (idx < 0 || idx >= this.order.length) return;
        this.currentIndex = idx;
        if (this.mode === 'review' && this.sessionKind === 'practice') {
            this.setMode('sequential');
        }
        this.renderQuestion();
        this.savePracticeState();
    }

    /* ---------------- 答题卡弹窗（模拟考按题型分组提示） ---------------- */
    openNavigator() {
        const isExam = this.sessionKind === 'exam';
        const dlg = $('navigatorDialog');
        const list = (this.sessionKind === 'practice' && this.mode === 'review')
            ? this.bank[this.currentType].map((q) => ({ type: this.currentType, q }))
            : this.order;

        $('navDialogTitle').textContent = isExam ? '📋 模拟考试答题卡' : `📋 ${TYPE_META[this.currentType].name}答题卡`;
        $('navSubmitExamBtn').hidden = !isExam;
        document.querySelectorAll('.practice-only-legend').forEach((el) => { el.hidden = isExam; });

        let doneCount = 0;
        const makeBtn = (it, idx) => {
            const key = this.qKey(it.type, it.q);
            const classes = ['nav-num-btn'];
            if (idx === this.currentIndex && this.mode !== 'review') classes.push('is-current');
            if (this.favorites[key]) classes.push('is-fav');

            let isDone = false;
            if (isExam) {
                if (this.isItemAnsweredInDraft(it)) {
                    classes.push('is-selected');
                    isDone = true;
                }
            } else {
                const r = this.results[key];
                if (r?.submitted) {
                    classes.push(r.isCorrect ? 'is-correct' : 'is-incorrect');
                    isDone = true;
                } else if (this.isItemAnsweredInDraft(it)) {
                    classes.push('is-selected');
                }
            }
            if (isDone) doneCount++;
            return { html: `<button type="button" class="${classes.join(' ')}" data-nav-idx="${idx}" title="第 ${idx + 1} 题">${idx + 1}</button>`, isDone };
        };

        // 按题型连续区间分组（模拟考或混合题单显示题型范围提示）
        const groups = [];
        list.forEach((it, idx) => {
            const last = groups[groups.length - 1];
            const rendered = makeBtn(it, idx);
            if (!last || last.type !== it.type) {
                groups.push({ type: it.type, start: idx + 1, end: idx + 1, done: rendered.isDone ? 1 : 0, btns: [rendered.html] });
            } else {
                last.end = idx + 1;
                if (rendered.isDone) last.done++;
                last.btns.push(rendered.html);
            }
        });

        const gridHtml = groups.map((g) => {
            const meta = TYPE_META[g.type];
            const totalInGroup = g.btns.length;
            const rangeText = g.start === g.end ? `第 ${g.start} 题` : `第 ${g.start}–${g.end} 题`;
            const headerHtml = (isExam || groups.length > 1)
                ? `<div class="nav-section-header"><span>${meta.icon} ${meta.name}</span><span class="nav-section-range">${rangeText} · 已答 ${g.done}/${totalInGroup}</span></div>`
                : '';
            return `<div class="nav-section">${headerHtml}<div class="nav-section-grid">${g.btns.join('')}</div></div>`;
        }).join('');

        $('navDialogSubtitle').textContent = `已完成 ${doneCount} / ${list.length} 题，点击序号快速跳转`;
        $('navGrid').innerHTML = gridHtml;
        dlg.showModal();
    }

    /* ---------------- 错题本 / 收藏夹分类型视图 ---------------- */
    openCollection(kind = 'wrong', typeFilter = 'all') {
        this.collectionKind = kind;
        this.collectionTypeFilter = typeFilter;
        this.renderCollectionView();
        this.showView('collection');
    }

    renderCollectionView() {
        const isWrong = this.collectionKind === 'wrong';
        const dict = isWrong ? this.wrongs : this.favorites;
        $('collectionTitle').textContent = isWrong ? '📕 我的错题本' : '⭐ 我的收藏夹';
        document.querySelectorAll('#collectionKindTabs .quick-tab-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.colKind === this.collectionKind);
        });

        const grouped = {};
        let total = 0;
        TYPE_KEYS.forEach((k) => {
            const items = this.bank[k].filter((q) => dict[this.qKey(k, q)]);
            grouped[k] = items;
            total += items.length;
        });

        // 题型筛选胶囊
        const pills = [
            `<button type="button" class="mode-pill ${this.collectionTypeFilter === 'all' ? 'active' : ''}" data-col-type="all">全部 (${total})</button>`,
            ...TYPE_KEYS.map((k) => `
                <button type="button" class="mode-pill ${this.collectionTypeFilter === k ? 'active' : ''}" data-col-type="${k}">
                    ${TYPE_META[k].icon} ${TYPE_META[k].name} (${grouped[k].length})
                </button>
            `),
        ];
        $('collectionTypePills').innerHTML = pills.join('');

        const visibleTypes = this.collectionTypeFilter === 'all' ? TYPE_KEYS : [this.collectionTypeFilter];
        const sections = visibleTypes
            .filter((k) => grouped[k].length > 0)
            .map((k) => {
                const meta = TYPE_META[k];
                const cards = grouped[k].map((q, idx) => {
                    const key = this.qKey(k, q);
                    let body = '';
                    if (k === 'choice') {
                        const ansLetter = String.fromCharCode(65 + q.correctAnswer);
                        body = `
                            <div class="review-card-stem">${q.question}</div>
                            <ul class="review-opt-list">
                                ${q.options.map((opt, i) => `
                                    <li class="review-opt-item ${i === q.correctAnswer ? 'correct' : ''}">
                                        <strong>${String.fromCharCode(65 + i)}.</strong> ${opt}
                                    </li>
                                `).join('')}
                            </ul>
                            <div class="report-ans-compare"><span>正确答案：<strong>${ansLetter}</strong></span></div>
                        `;
                    } else if (k === 'fill') {
                        body = `<div class="review-card-stem">${q.displayAnswerText || q.question}</div>`;
                    } else {
                        body = `
                            <div class="review-card-stem">${q.problem}</div>
                            <div class="review-solution"><strong>参考答案：</strong><br>${resolveResponsiveMath(q.solution)}</div>
                        `;
                    }
                    return `
                        <article class="collection-item-card">
                            <div class="collection-item-head">
                                <div class="question-meta-left">
                                    <span class="q-num-badge">${idx + 1}</span>
                                    ${q.chapter ? `<span class="q-chapter-tag">${escapeHtml(q.chapter)}</span>` : ''}
                                </div>
                                <button type="button" class="btn btn-outline btn-sm" data-col-remove="${key}">
                                    ${isWrong ? '✓ 移出错题本' : '取消收藏'}
                                </button>
                            </div>
                            ${body}
                        </article>
                    `;
                }).join('');

                return `
                    <section class="collection-group">
                        <div class="collection-group-header">
                            <h2>${meta.icon} ${meta.name} <span class="collection-group-count">${grouped[k].length} 题</span></h2>
                            <button type="button" class="btn btn-primary btn-sm" data-col-practice="${k}:${isWrong ? 'wrong' : 'favorites'}">
                                开始刷这类题 →
                            </button>
                        </div>
                        ${cards}
                    </section>
                `;
            });

        $('collectionContent').innerHTML = sections.length
            ? sections.join('')
            : `<div class="empty-state">${isWrong ? '太棒了，当前没有待巩固错题 🎉' : '当前还没有收藏题目，刷题时点击右上角星标即可收藏 ⭐'}</div>`;
        this.renderMathInBatches($('collectionContent'));
    }

    jumpToFirstUnanswered() {
        const isExam = this.sessionKind === 'exam';
        const idx = this.order.findIndex((it) => {
            const key = this.qKey(it.type, it.q);
            if (isExam) return !this.isItemAnsweredInDraft(it);
            return !this.results[key]?.submitted;
        });
        if (idx === -1) {
            this.toast('所有题目都已完成啦 🎉', 'success');
        } else {
            this.jumpTo(idx);
            $('navigatorDialog').close();
        }
    }

    /* ---------------- 浏览学习模式 ---------------- */
    renderReviewMode() {
        const keyword = ($('reviewSearchInput').value || '').trim().toLowerCase();
        let list = this.bank[this.currentType];
        if (this.chapter !== 'all') {
            list = list.filter((q) => q.chapter === this.chapter);
        }
        if (keyword) {
            list = list.filter((q) => {
                const text = `${q.question || ''} ${q.problem || ''} ${q.solution || ''} ${(q.options || []).join(' ')} ${(q.answers || []).join(' ')}`.toLowerCase();
                return text.includes(keyword);
            });
        }
        $('reviewSummaryText').textContent = `共 ${list.length} 题，点击配图可放大查看`;

        if (!list.length) {
            $('reviewList').innerHTML = '<div class="empty-state">没有匹配的题目</div>';
            return;
        }

        $('reviewList').innerHTML = list.map((q, idx) => {
            const key = this.qKey(this.currentType, q);
            const isFav = !!this.favorites[key];
            let body = '';
            if (this.currentType === 'choice') {
                body = `
                    <div class="review-card-stem">${q.question}</div>
                    <ul class="review-opt-list">
                        ${q.options.map((opt, i) => `
                            <li class="review-opt-item ${i === q.correctAnswer ? 'correct' : ''}">
                                <strong>${String.fromCharCode(65 + i)}.</strong> ${opt}
                            </li>
                        `).join('')}
                    </ul>
                `;
            } else if (this.currentType === 'fill') {
                body = `<div class="review-card-stem">${q.displayAnswerText || q.question}</div>`;
            } else {
                body = `
                    <div class="review-card-stem">${q.problem}</div>
                    <div class="review-solution"><strong>参考答案：</strong><br>${resolveResponsiveMath(q.solution)}</div>
                `;
            }
            return `
                <article class="review-card">
                    <div class="review-card-head">
                        <div class="question-meta-left">
                            <span class="q-num-badge">第 ${idx + 1} 题</span>
                            ${q.chapter ? `<span class="q-chapter-tag">${escapeHtml(q.chapter)}</span>` : ''}
                        </div>
                        <button type="button" class="btn-fav ${isFav ? 'favorited' : ''}" data-review-fav="${key}" aria-label="收藏" aria-pressed="${isFav ? 'true' : 'false'}" title="${isFav ? '取消收藏' : '收藏本题'}">${STAR_SVG}</button>
                    </div>
                    ${body}
                </article>
            `;
        }).join('');
        this.renderMathInBatches($('reviewList'));
    }

    /* ---------------- 事件绑定 ---------------- */
    bindEvents() {
        $('brandHomeBtn').addEventListener('click', () => this.showView('home'));
        $('backHomeBtn').addEventListener('click', () => this.showView('home'));
        $('collectionBackHomeBtn').addEventListener('click', () => this.showView('home'));
        $('reportBackHomeBtn').addEventListener('click', () => this.showView('home'));
        $('themeToggleBtn').addEventListener('click', () => this.toggleTheme());

        // 使用说明弹窗
        $('guideBtn').addEventListener('click', () => $('guideDialog').showModal());
        $('footerGuideBtn').addEventListener('click', () => $('guideDialog').showModal());
        $('closeGuideDialogBtn').addEventListener('click', () => $('guideDialog').close());
        $('guideOkBtn').addEventListener('click', () => $('guideDialog').close());

        // 账号登录与云同步弹窗
        $('authBtn').addEventListener('click', () => {
            this.updateAuthUI();
            this.setAuthFeedback($('authFeedback'), '');
            this.setAuthFeedback($('authLoggedInFeedback'), '');
            $('authDialog').showModal();
        });
        $('closeAuthDialogBtn').addEventListener('click', () => $('authDialog').close());
        $('authTabLogin').addEventListener('click', () => this.setAuthMode('login'));
        $('authTabRegister').addEventListener('click', () => this.setAuthMode('register'));
        $('authForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!this.cloud || !this.cloud.ready) {
                this.setAuthFeedback($('authFeedback'), '云同步组件未加载成功，请检查网络或刷新页面重试');
                return;
            }
            const email = $('authEmailInput').value.trim();
            const password = $('authPasswordInput').value;
            const submitBtn = $('authSubmitBtn');
            submitBtn.disabled = true;
            submitBtn.textContent = this.authMode === 'login' ? '登录中...' : '注册中...';
            this.setAuthFeedback($('authFeedback'), '');

            try {
                if (this.authMode === 'login') {
                    const { error } = await this.cloud.signIn(email, password);
                    if (error) {
                        this.setAuthFeedback($('authFeedback'), `登录失败：${error.message}`);
                    } else {
                        this.updateAuthUI();
                        await this.syncWithCloud('merge', { silent: true });
                        if (this.syncStatus === 'synced') {
                            this.toast('登录成功，云端数据已同步 ✅', 'success');
                        }
                    }
                } else {
                    const { error, needsEmailConfirm } = await this.cloud.signUp(email, password);
                    if (error) {
                        this.setAuthFeedback($('authFeedback'), `注册失败：${error.message}`);
                    } else if (needsEmailConfirm) {
                        this.setAuthFeedback($('authFeedback'), '注册成功！请前往邮箱点击验证链接后再登录。', true);
                    } else {
                        this.updateAuthUI();
                        await this.syncWithCloud('merge', { silent: true });
                        this.toast('注册成功，已开启多端同步 ✅', 'success');
                    }
                }
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = this.authMode === 'login' ? '登录并同步' : '注册并开启同步';
            }
        });
        $('syncNowBtn').addEventListener('click', () => this.syncWithCloud('merge'));
        $('forcePushBtn').addEventListener('click', async () => {
            const ok = await this.confirm('覆盖云端', '确定用当前设备的错题、收藏和进度覆盖云端数据吗？', '确认覆盖');
            if (ok) await this.syncWithCloud('push');
        });
        $('forcePullBtn').addEventListener('click', async () => {
            const ok = await this.confirm('覆盖本地', '确定用云端数据覆盖当前设备的本地记录吗？', '确认覆盖');
            if (ok) await this.syncWithCloud('pull');
        });
        $('signOutBtn').addEventListener('click', async () => {
            if (!this.cloud) return;
            await this.cloud.signOut();
            this.syncStatus = 'idle';
            this.updateAuthUI();
            this.toast('已退出登录（本地数据仍保留）');
        });

        // 切回页面时静默拉取最新云端数据（距上次拉取超过 15 秒）
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && this.cloud?.user && Date.now() - this.cloud.lastPullAt > 15000) {
                this.syncWithCloud('merge', { silent: true });
            }
        });

        // 精简 / 展开顶部工具栏
        $('compactToggleBtn').addEventListener('click', () => {
            this.applyCompactMode(!this.settings.compactMode);
            this.store.set('settings', this.settings);
            this.scheduleCloudPush();
        });

        // 首页错题本 / 收藏夹入口
        document.querySelectorAll('[data-open-collection]').forEach((btn) => {
            btn.addEventListener('click', () => this.openCollection(btn.dataset.openCollection));
        });

        // 错题本 / 收藏夹视图交互
        $('collectionKindTabs').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-col-kind]');
            if (btn) this.openCollection(btn.dataset.colKind, 'all');
        });
        $('collectionTypePills').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-col-type]');
            if (btn) {
                this.collectionTypeFilter = btn.dataset.colType;
                this.renderCollectionView();
            }
        });
        $('collectionContent').addEventListener('click', (e) => {
            const rmBtn = e.target.closest('[data-col-remove]');
            if (rmBtn) {
                const key = rmBtn.dataset.colRemove;
                if (this.collectionKind === 'wrong') delete this.wrongs[key];
                else delete this.favorites[key];
                this.saveCollections();
                this.renderCollectionView();
                this.toast(this.collectionKind === 'wrong' ? '已移出错题本' : '已取消收藏');
                return;
            }
            const goBtn = e.target.closest('[data-col-practice]');
            if (goBtn) {
                const [type, mode] = goBtn.dataset.colPractice.split(':');
                this.startPractice(type, mode);
            }
        });

        // 首页题型入口
        document.querySelectorAll('[data-start-type]').forEach((btn) => {
            btn.addEventListener('click', () => this.startPractice(btn.dataset.startType));
        });
        document.querySelectorAll('[data-exam-preset]').forEach((btn) => {
            btn.addEventListener('click', () => this.startExam(btn.dataset.examPreset));
        });

        // 顶部快捷切换题型
        $('quickTypeTabs').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-switch-type]');
            if (btn) this.startPractice(btn.dataset.switchType, this.mode === 'review' ? 'review' : null);
        });

        // 模式切换
        $('modePills').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-mode]');
            if (btn) this.setMode(btn.dataset.mode);
        });

        // 章节筛选
        $('chapterSelect').addEventListener('change', (e) => {
            this.chapter = e.target.value;
            if (this.mode === 'review') this.renderReviewMode();
            else {
                this.buildPracticeOrder(0);
                this.renderQuestion();
                this.savePracticeState();
                this.updateStatsBar();
            }
        });

        // 自动跳转开关
        $('autoNextCheckbox').addEventListener('change', (e) => {
            this.settings.autoNext = e.target.checked;
            this.store.set('settings', this.settings);
            this.scheduleCloudPush();
            if (!e.target.checked) this.cancelAutoNext();
            this.toast(e.target.checked ? '已开启答对自动跳转' : '已关闭自动跳转，请点击“下一题”切换');
        });

        // 重置进度（仅重置当前所在模式桶：普通练习 / 错题本 / 收藏夹互不影响）
        $('resetQuizBtn').addEventListener('click', async () => {
            const label = this.mode === 'wrong'
                ? `${TYPE_META[this.currentType].name}错题本`
                : this.mode === 'favorites'
                    ? `${TYPE_META[this.currentType].name}收藏夹`
                    : TYPE_META[this.currentType].name;
            const ok = await this.confirm('重置练习进度', `确定要清空「${label}」的当前刷题记录吗？（不会删除收藏和错题本列表）`, '确认重置');
            if (!ok) return;
            this.drafts = {};
            this.results = {};
            this.currentIndex = 0;
            this.savePracticeState();
            this.renderQuestion();
            this.updateStatsBar();
            this.toast(`已重置「${label}」刷题进度`);
        });

        // 答题卡入口
        $('openNavBtn').addEventListener('click', () => this.openNavigator());
        $('questionNumberBtn').addEventListener('click', () => this.openNavigator());
        $('bottomNavBtn').addEventListener('click', () => this.openNavigator());
        $('examCardQuickBtn').addEventListener('click', () => this.openNavigator());
        $('closeNavDialogBtn').addEventListener('click', () => $('navigatorDialog').close());
        $('navCloseBottomBtn').addEventListener('click', () => $('navigatorDialog').close());
        $('navJumpUnansweredBtn').addEventListener('click', () => this.jumpToFirstUnanswered());
        $('navSubmitExamBtn').addEventListener('click', () => {
            $('navigatorDialog').close();
            this.requestSubmitExam();
        });
        $('navGrid').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-nav-idx]');
            if (btn) {
                this.jumpTo(Number(btn.dataset.navIdx));
                $('navigatorDialog').close();
            }
        });

        // 选项点击
        $('optionsList').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-opt-idx]');
            if (btn) this.selectOption(Number(btn.dataset.optIdx));
        });

        // 填空输入实时同步（修复填空题提交按钮状态）
        $('questionStem').addEventListener('input', (e) => {
            if (!e.target.classList.contains('fill-input')) return;
            const item = this.order[this.currentIndex];
            if (!item || item.type !== 'fill') return;
            const key = this.qKey(item.type, item.q);
            const inputs = [...document.querySelectorAll('#questionStem .fill-input')];
            this.drafts[key] = inputs.map((inp) => inp.value);
            this.updateControls();
            this.updateStatsBar();
            this.savePracticeState();
        });
        $('questionStem').addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.classList.contains('fill-input') && this.sessionKind === 'practice') {
                e.preventDefault();
                this.submitCurrent();
            }
        });

        // 主观题草稿、解答折叠、自评
        $('examSubjectiveNote').addEventListener('input', (e) => {
            const item = this.order[this.currentIndex];
            if (!item) return;
            this.drafts[this.qKey(item.type, item.q)] = e.target.value;
            this.updateStatsBar();
        });
        $('toggleSolutionBtn').addEventListener('click', () => {
            const panel = $('solutionPanel');
            panel.hidden = !panel.hidden;
            $('toggleSolutionBtn').textContent = panel.hidden ? '💡 显示参考答案' : '🙈 隐藏参考答案';
        });
        $('markKnownBtn').addEventListener('click', () => this.markSubjective(true));
        $('markUnknownBtn').addEventListener('click', () => this.markSubjective(false));

        // 收藏与重做
        $('favoriteBtn').addEventListener('click', () => this.toggleFavorite());
        $('redoCurrentBtn').addEventListener('click', () => this.redoCurrent());

        // 底部导航与提交
        $('prevBtn').addEventListener('click', () => this.goPrev());
        $('nextBtn').addEventListener('click', () => this.goNext());
        $('submitBtn').addEventListener('click', () => this.submitCurrent());
        $('showFillAnswerBtn').addEventListener('click', () => this.showFillAnswerHint());

        // 进度条点击跳题
        $('progressBarWrap').addEventListener('click', (e) => {
            if (!this.order.length) return;
            const r = e.currentTarget.getBoundingClientRect();
            const pct = Math.max(0, Math.min(0.9999, (e.clientX - r.left) / r.width));
            this.jumpTo(Math.floor(pct * this.order.length));
        });

        // 模拟考试控制
        $('topExamSubmitBtn').addEventListener('click', () => this.requestSubmitExam());
        $('bottomExamSubmitBtn').addEventListener('click', () => this.requestSubmitExam());
        $('exitExamBtn').addEventListener('click', async () => {
            const ok = await this.confirm('退出模拟考试', '退出后本次模拟考试进度不会保存，确定退出吗？', '确定退出');
            if (ok) this.showView('home');
        });

        // 成绩报告操作
        $('retakeExamBtn').addEventListener('click', () => this.startExam(this.examPreset, this.currentType));
        $('saveWrongBtn').addEventListener('click', () => {
            if (!this.lastExamSnapshot) return;
            let added = 0;
            this.lastExamSnapshot.records.forEach((r) => {
                if (r.status === 'incorrect' || r.selfGraded === 'zero') {
                    this.wrongs[r.key] = true;
                    this.clearWrongDrillItem(r.key);
                    added++;
                }
            });
            this.saveCollections();
            this.toast(added > 0 ? `已将 ${added} 道错题加入错题本` : '没有需要加入的错题 🎉', 'success');
        });
        $('reportFilterPills').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-report-filter]');
            if (!btn) return;
            this.reportFilter = btn.dataset.reportFilter;
            document.querySelectorAll('#reportFilterPills .mode-pill').forEach((b) => {
                b.classList.toggle('active', b === btn);
            });
            this.renderExamReport();
        });
        $('reportList').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-self-grade]');
            if (!btn || !this.lastExamSnapshot) return;
            const [idxStr, grade] = btn.dataset.selfGrade.split(':');
            const rec = this.lastExamSnapshot.records.find((r) => r.index === Number(idxStr));
            if (!rec) return;
            rec.selfGraded = grade;
            rec.status = grade === 'full' ? 'correct' : 'incorrect';
            rec.earned = grade === 'full' ? rec.points : 0;
            this.renderExamReport();
        });

        // 浏览模式搜索与收藏
        $('reviewSearchInput').addEventListener('input', () => this.renderReviewMode());
        $('reviewList').addEventListener('click', (e) => {
            const favBtn = e.target.closest('[data-review-fav]');
            if (favBtn) {
                const key = favBtn.dataset.reviewFav;
                this.toggleFavorite(key);
                const nowFav = !!this.favorites[key];
                favBtn.classList.toggle('favorited', nowFav);
                favBtn.setAttribute('aria-pressed', nowFav ? 'true' : 'false');
                favBtn.title = nowFav ? '取消收藏' : '收藏本题';
            }
        });
        $('backToTopBtn').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
        window.addEventListener('scroll', () => {
            const show = this.view === 'quiz' && this.sessionKind === 'practice' && this.mode === 'review' && window.scrollY > 320;
            $('backToTopBtn').classList.toggle('show', show);
        });

        // 全局点击图片放大
        document.addEventListener('click', (e) => {
            const img = e.target.closest('img.question-figure, img.formula-block');
            if (img && img.src) this.openLightbox(img.src);
        });
        $('closeLightboxBtn').addEventListener('click', () => $('lightboxDialog').close());

        this._lastNarrow = window.innerWidth <= 768;
        window.addEventListener('resize', () => {
            const isNarrow = window.innerWidth <= 768;
            const crossed = isNarrow !== this._lastNarrow;
            this._lastNarrow = isNarrow;

            if (crossed) {
                if (this.view === 'quiz') {
                    if (this.mode === 'review') this.renderReviewMode();
                    else if (this.order.length) this.renderQuestion();
                } else if (this.view === 'collection') {
                    this.renderCollectionView();
                } else if (this.view === 'report') {
                    this.renderExamReport();
                }
                return;
            }

            if (this.view === 'quiz' && this.order.length && this.mode !== 'review') {
                const item = this.order[this.currentIndex];
                if (!item) return;
                const meta = TYPE_META[item.type];
                const isExam = this.sessionKind === 'exam';
                const ptsLabel = typeof item.points === 'number'
                    ? (Number.isInteger(item.points) ? item.points : item.points.toFixed(1))
                    : '';
                $('questionNumberBtn').textContent = isNarrow
                    ? `${this.currentIndex + 1}/${this.order.length}`
                    : `第 ${this.currentIndex + 1} / ${this.order.length} 题`;
                $('questionTypeTag').textContent = isExam
                    ? (isNarrow ? `${meta.icon} ${meta.short}` : `${meta.icon} ${meta.name} (${ptsLabel}分)`)
                    : (isNarrow ? `${meta.icon} ${meta.short}` : `${meta.icon} ${meta.name}`);
            }
        });

        // 键盘快捷键（输入框聚焦时跳过）
        document.addEventListener('keydown', (e) => {
            if (this.view !== 'quiz') return;
            if (document.querySelector('dialog[open]')) return;
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            if (this.sessionKind === 'practice' && this.mode === 'review') return;

            const k = e.key.toLowerCase();
            if (k === 'arrowleft') {
                e.preventDefault();
                this.goPrev();
            } else if (k === 'arrowright') {
                e.preventDefault();
                this.goNext();
            } else if (k === 'g') {
                e.preventDefault();
                this.openNavigator();
            } else if (['a', 'b', 'c', 'd'].includes(k)) {
                this.selectOption(k.charCodeAt(0) - 97);
            } else if (['1', '2', '3', '4'].includes(k)) {
                this.selectOption(Number(k) - 1);
            } else if (e.key === 'Enter' && this.sessionKind === 'practice') {
                const item = this.order[this.currentIndex];
                if (!item) return;
                const key = this.qKey(item.type, item.q);
                if (this.results[key]?.submitted) this.goNext();
                else if (item.type === 'choice' || item.type === 'fill') this.submitCurrent();
            }
        });
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.app = new GongpeidianApp();
});
window.addEventListener('load', () => {
    if (!window.app) return;
    if (window.app.view === 'quiz') {
        window.app.renderMath(window.app.mode === 'review' ? $('reviewList') : $('questionCard'));
    } else if (window.app.view === 'collection') {
        window.app.renderMath($('collectionContent'));
    } else if (window.app.view === 'report') {
        window.app.renderMath($('reportList'));
    }
});
