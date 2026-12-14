/**
 * Main entry point for Vite bundling
 * Imports Alpine.js and initializes the app
 */
import Alpine from 'alpinejs';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '../css/style.css';
import tooltip from './tooltip.js';

// Expose Alpine globally BEFORE any DOM parsing
window.Alpine = Alpine;

// Alpine.js app data
function appData() {
    return {
        currentTab: 'dashboard',
        tabs: [['dashboard', 'Dashboard'], ['analysis', 'Analysis'], ['removal', 'Removal'], ['removed', 'Removed']],
        historySummary: null,
        analysisSection: 'space-consumers',
        loading: false,
        refreshing: false,
        settingsOpen: false,
        settingsTab: 'connections',
        filtersOpen: false,
        config: null,
        analysis: null,
        candidates: null,
        searchQuery: '',
        selectedCandidates: [],
        selectionOpen: false,
        removalJob: null,
        removalTitles: {},
        loadingCandidates: false,
        analysisAt: null,
        candidatesAt: null,
        previewData: null,
        previewLoading: false,
        history: null,
        historyBatches: [],
        historyLoading: false,
        historyQuery: '',
        historyType: 'all',
        historyStatus: 'removed',
        historyExpanded: {},
        dialog: { open: false, title: '', message: '', details: [], list: [], listTitle: '', requireText: '', typed: '', confirmLabel: 'Confirm', cancelLabel: 'Cancel', tone: 'primary' },
        sortColumn: 'title',
        sortDirection: 'asc',
        // Removal table columns (Title and the checkbox are always shown).
        removalColumns: [
            { key: 'last_played', label: 'Last watched', cls: 'hidden sm:table-cell' },
            { key: 'play_count', label: 'Plays', cls: 'hidden sm:table-cell' },
            { key: 'added_at', label: 'Added', cls: 'hidden sm:table-cell' },
            { key: 'quality', label: 'Quality', cls: 'hidden sm:table-cell', hidden: true },   // off by default
            { key: 'library_type', label: 'Type', cls: 'hidden md:table-cell' },
            { key: 'file_size', label: 'Size', cls: 'hidden sm:table-cell text-right' },
        ],
        hiddenColumns: [],
        // Removal has two sub-tabs, each with its own filters and selection:
        // 'titles' (unwatched titles) and 'requests' (request cleanup).
        removalView: 'titles',
        // --- Request cleanup (Removal > Requests) ---
        scen: null,
        scenLoading: false,
        scenRule: 'all',
        scenQuery: '',
        scenSelected: [],
        scenSort: 'file_size',
        scenSortDir: 'desc',
        rulesOpen: false,
        scenRules: null,
        scenPreview: null,
        scenPreviewLoading: false,
        scenColumns: [
            { key: 'title', label: 'Title', cls: 'w-[30%]' },
            { key: 'rule', label: 'Why', cls: 'hidden sm:table-cell' },
            { key: 'requesters', label: 'Requested by', cls: 'hidden md:table-cell' },
            { key: 'last_played', label: 'Last watched', cls: 'hidden sm:table-cell' },
            { key: 'file_size', label: 'Size', cls: 'hidden sm:table-cell text-right' },
        ],
        columnMenuOpen: false,
        toasts: [],
        connectionStatus: {
            tautulli: null,
            radarr: null,
            sonarr: null,
            overseerr: null,
        },

        // --- Removal-filter derived controls (friendly UI <-> raw config) ---
        get mediaType() {
            const m = this.config?.media?.process_movies;
            const t = this.config?.media?.process_tv_shows;
            if (m && t) return 'both';
            if (m) return 'movies';
            if (t) return 'tv';
            return 'none';
        },
        setMediaType(type) {
            if (!this.config?.media) return;
            this.config.media.process_movies = (type === 'both' || type === 'movies');
            this.config.media.process_tv_shows = (type === 'both' || type === 'tv');
            this.schedulePreview();
        },
        get minSizeGB() {
            const b = this.config?.media?.filters?.min_file_size_to_keep || 0;
            return b ? Math.round((b / (1024 ** 3)) * 100) / 100 : 0;
        },
        set minSizeGB(v) {
            if (this.config?.media?.filters) {
                this.config.media.filters.min_file_size_to_keep = Math.round((v || 0) * (1024 ** 3));
            }
        },

        // --- Local persistence: survive a plain page reload without re-fetching
        // everything. State is restored instantly and only refreshed on demand. ---
        // Bump when the shape of cached data changes, so a reload after an update
        // doesn't show lists saved by the previous version (e.g. without posters).
        _cacheVersion: 3,
        _persist(key, value) {
            try { localStorage.setItem(`mc${this._cacheVersion}_${key}`, JSON.stringify(value)); } catch (e) { /* quota/private mode */ }
        },
        _restore(key, fallback) {
            try {
                const v = localStorage.getItem(`mc${this._cacheVersion}_${key}`);
                return v === null ? fallback : JSON.parse(v);
            } catch (e) { return fallback; }
        },
        // Human-friendly "x ago" for the freshness hints.
        timeAgo(ms) {
            if (!ms) return '';
            const s = Math.floor((Date.now() - ms) / 1000);
            if (s < 45) return 'just now';
            const m = Math.floor(s / 60);
            if (m < 60) return `${Math.max(1, m)}m ago`;
            const h = Math.floor(m / 60);
            if (h < 24) return `${h}h ago`;
            return `${Math.floor(h / 24)}d ago`;
        },

        async init() {
            // Drop caches written by older versions.
            try { Object.keys(localStorage).filter(k => /^mc\d*_/.test(k) && !k.startsWith(`mc${this._cacheVersion}_`)).forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ }
            // Restore persisted state from the last session (instant, no re-fetch).
            this.currentTab = this._restore('currentTab', 'dashboard');
            this.removalView = this._restore('removalView', 'titles');
            if (this.currentTab === 'requests') { this.currentTab = 'removal'; this.removalView = 'requests'; }   // old top-level tab
            if (!['titles', 'requests'].includes(this.removalView)) this.removalView = 'titles';
            this.connectionStatus = this._restore('connectionStatus', this.connectionStatus);
            this.analysis = this._restore('analysis', null);
            this.analysisAt = this._restore('analysisAt', null);
            this.candidates = this._restore('candidates', null);
            this.candidatesAt = this._restore('candidatesAt', null);
            // Column choices are a preference, not cached data: kept outside the
            // versioned cache so a cache bump doesn't reset them.
            try { this.hiddenColumns = JSON.parse(localStorage.getItem('mediacleanup_hiddenColumns')) ?? this.defaultHiddenColumns(); } catch (e) { this.hiddenColumns = this.defaultHiddenColumns(); }
            this.$watch('hiddenColumns', (v) => { try { localStorage.setItem('mediacleanup_hiddenColumns', JSON.stringify(v)); } catch (e) { /* ignore */ } });

            // Keep the persisted copies in sync as state changes.
            this.$watch('currentTab', (v) => this._persist('currentTab', v));
            this.$watch('removalView', (v) => this._persist('removalView', v));
            this.$watch('analysis', (v) => this._persist('analysis', v));
            this.$watch('candidates', (v) => this._persist('candidates', v));
            this.$watch('selectedCandidates', (v) => { if (!v.length) this.selectionOpen = false; });

            // Lazy-load removal candidates the first time the tab is opened (unless
            // a cached list was just restored).
            this.$watch('currentTab', (tab) => {
                if (tab === 'removed' && !this.historyLoading) this.loadHistory();
                if (tab === 'dashboard' && !this.scen && !this.scenLoading) this.loadScenarios(false, true);
                this.loadRemovalView();
            });
            this.$watch('removalView', () => {
                this.selectionOpen = false;
                this.loadRemovalView();
            });

            await this.loadConfig();
            // Cheap checks that keep the dashboard honest on every visit.
            this.testAllConnections();
            this.loadHistorySummary();
            // Pick a removal back up if the page was reloaded while one was running.
            fetch('/api/remove/status').then(r => r.json()).then(d => {
                if (d.data?.running) { this.removalJob = d.data; this.followRemoval(); }
            }).catch(() => {});

            // Only auto-run the analysis if we have nothing cached; otherwise the
            // restored data stands until the user hits Refresh.
            if (!this.analysis) {
                await this.runAnalysis(false);
            }
            this.loadRemovalView();
            if (this.currentTab === 'removed') this.loadHistory();
            // The dashboard's request tile: fill it in the background, quietly.
            if (this.currentTab === 'dashboard' && !this.scen && !this.scenLoading) this.loadScenarios(false, true);
        },

        // Lazy-load whichever Removal sub-tab is showing, the first time it's opened.
        loadRemovalView() {
            if (this.currentTab !== 'removal') return;
            if (this.removalView === 'titles' && this.candidates === null && !this.loadingCandidates) this.loadCandidates();
            if (this.removalView === 'requests' && !this.scen && !this.scenLoading) this.loadScenarios();
        },
        // The removal selection bar belongs to the sub-tab that's showing.
        removalSelectionCount() {
            if (this.currentTab !== 'removal') return 0;
            return this.removalView === 'requests' ? this.scenSelected.length : this.selectedCandidates.length;
        },
        // Header filter button: opens the filters of the Removal sub-tab you're on.
        openViewFilters() {
            if (this.removalView === 'requests') this.openRules();
            else this.openFilters();
        },

        // --- Request cleanup ---
        async loadScenarios(refresh = false, quiet = false) {
            this.scenLoading = true;
            try {
                const response = await fetch('/api/scenarios' + (refresh ? '?refresh=true' : ''));
                const data = await response.json();
                if (!response.ok) throw new Error(data.detail || 'Request failed');
                this.scen = data.data;
                this.scenRules = JSON.parse(JSON.stringify(data.data.settings));
                const ids = new Set((this.scen.candidates || []).map(c => c.id));
                this.scenSelected = this.scenSelected.filter(id => ids.has(id));
            } catch (error) {
                console.error('Error loading request cleanup:', error);
                if (!quiet) this.showError(`Failed to load request cleanup: ${error.message}`);
            } finally {
                this.scenLoading = false;
            }
        },
        // Saved rules (not the friends-list-adjusted copy the server judged with).
        savedRules() {
            // scen.settings has every key (defaults filled in); config.scenarios is what's saved.
            const base = JSON.parse(JSON.stringify(this.scen?.settings || {}));
            for (const [k, v] of Object.entries(this.config?.scenarios || {})) {
                base[k] = (v && typeof v === 'object') ? { ...(base[k] || {}), ...v } : v;
            }
            return base;
        },
        openRules() {
            this.scenRules = this.savedRules();
            this.rulesOpen = true;
            this.refreshRulesPreview();
        },
        closeRules() {
            this.rulesOpen = false;
        },
        async refreshRulesPreview() {
            if (!this.scenRules || !this.scen?.configured) return;
            this.scenPreviewLoading = true;
            try {
                const response = await fetch('/api/scenarios/preview', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ scenarios: this.scenRules }),
                });
                const data = await response.json();
                if (data.success) this.scenPreview = data.data;
            } catch (error) {
                console.error('Error previewing rules:', error);
            } finally {
                this.scenPreviewLoading = false;
            }
        },
        async saveScenarioRules() {
            this.config.scenarios = JSON.parse(JSON.stringify(this.scenRules));
            if (!await this.persistConfig()) return this.showError('Failed to save rules');
            this.rulesOpen = false;
            this.showSuccess('Rules saved');
            await this.loadScenarios();
        },
        // One-line summary of the saved rules for the sub-tab's filter bar.
        rulesSummary() {
            if (!this.scen?.settings) return [];
            const r = this.savedRules();
            const out = [];
            if (r.requester_finished?.enabled) out.push(`requester finished (${r.requester_finished.finished_pct}%+, ${r.requester_finished.days_since_last_play}d ago)`);
            if (r.never_started?.enabled) out.push(`never started after ${r.never_started.days_available}d`);
            if (r.requester_gone?.enabled) out.push('requester left');
            if (r.apply_protected_keywords === false) out.push('protected keywords off');
            return out;
        },
        scenRuleLabel(rule) {
            return { requester_finished: 'Requester finished', never_started: 'Never started', requester_gone: 'Requester left', mixed: 'Several reasons' }[rule] || rule;
        },
        scenRuleClass(rule) {
            return {
                requester_finished: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
                never_started: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
                requester_gone: 'bg-rose-100 text-rose-800 dark:bg-rose-900/30 dark:text-rose-300',
            }[rule] || 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300';
        },
        scenRuleDot(rule) {
            return { requester_finished: 'bg-emerald-500', never_started: 'bg-amber-500', requester_gone: 'bg-rose-500' }[rule] || 'bg-gray-400';
        },
        scenRuleTabs() {
            const s = this.scen?.summary || {};
            const all = Object.values(s).reduce((t, v) => ({ count: t.count + v.count, bytes: t.bytes + v.bytes }), { count: 0, bytes: 0 });
            const tabs = [{ key: 'all', label: 'All', ...all }];
            for (const key of ['requester_finished', 'never_started', 'requester_gone', 'mixed']) {
                if (s[key] && (s[key].count || key !== 'mixed')) tabs.push({ key, label: this.scenRuleLabel(key), ...s[key] });
            }
            return tabs;
        },
        scenWhat(item) {
            if (item.library_type === 'movie') return 'Movie';
            if (item.library_type === 'season') return `Season ${item.season}`;
            const s = item.seasons || [];
            return 'Whole series' + (s.length ? ` · ${s.length} season${s.length === 1 ? '' : 's'}` : '');
        },
        scenTypeClass(item) {
            return item.library_type === 'movie' ? 'bg-sky-100 text-sky-800 dark:bg-sky-900/30 dark:text-sky-300'
                : item.library_type === 'show' ? 'bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-900/30 dark:text-fuchsia-300'
                : 'bg-violet-100 text-violet-800 dark:bg-violet-900/30 dark:text-violet-300';
        },
        scenTotal() {
            return (this.scen?.candidates || []).reduce((t, c) => t + (c.file_size || 0), 0);
        },
        scenFiltered() {
            let list = this.scen?.candidates || [];
            if (this.scenRule !== 'all') list = list.filter(c => c.rule === this.scenRule);
            const q = this.scenQuery.trim().toLowerCase();
            if (q) list = list.filter(c => c.title.toLowerCase().includes(q) || (c.requesters || []).some(r => r.toLowerCase().includes(q)));
            const key = this.scenSort, dir = this.scenSortDir === 'asc' ? 1 : -1;
            const val = c => key === 'requesters' ? (c.requesters || []).join(', ').toLowerCase()
                : key === 'title' ? `${c.title.toLowerCase()} ${String(c.season ?? '').padStart(3, '0')}` : c[key];
            return [...list].sort((a, b) => {
                const x = val(a), y = val(b);
                if (x == null) return 1;
                if (y == null) return -1;
                return x < y ? -dir : x > y ? dir : 0;
            });
        },
        scenSortBy(key) {
            if (this.scenSort === key) this.scenSortDir = this.scenSortDir === 'asc' ? 'desc' : 'asc';
            else { this.scenSort = key; this.scenSortDir = ['file_size', 'last_played'].includes(key) ? 'desc' : 'asc'; }
        },
        scenIsSelected(id) {
            return this.scenSelected.includes(id);
        },
        scenToggle(id) {
            const i = this.scenSelected.indexOf(id);
            if (i !== -1) return this.scenSelected.splice(i, 1);
            if (this.scenSelected.length >= this.selectionLimit()) return this._limitNotice();
            this.scenSelected.push(id);
        },
        scenToggleAll() {
            const list = this.scenFiltered(), limit = this.selectionLimit();
            if (this.scenSelected.length && this.scenSelected.length >= Math.min(list.length, limit)) {
                this.scenSelected = [];
            } else {
                this.scenSelected = list.slice(0, limit).map(c => c.id);
                if (list.length > limit) this._limitNotice();
            }
        },
        scenSelectedItems() {
            const byId = new Map((this.scen?.candidates || []).map(c => [c.id, c]));
            return this.scenSelected.map(id => byId.get(id)).filter(Boolean).sort((a, b) => (b.file_size || 0) - (a.file_size || 0));
        },
        scenSelectedBytes() {
            return this.scenSelectedItems().reduce((t, c) => t + (c.file_size || 0), 0);
        },
        scenLabel(c) {
            return this.titleWithYear(c) + (c.library_type === 'season' ? ` — Season ${c.season}` : c.library_type === 'show' ? ' — whole series' : '');
        },
        async reviewScenarioRemoval() {
            const items = this.scenSelectedItems();
            const n = items.length;
            if (!n) return;
            const bytes = this.scenSelectedBytes();
            const dry = this.config?.safety?.dry_run;
            const seasons = items.filter(c => c.library_type === 'season').length;
            const big = n > 25 || bytes > 500 * 1024 ** 3;
            const ok = await this.askConfirm({
                title: `${dry ? 'Simulate removing' : 'Remove'} ${n} item${n === 1 ? '' : 's'}?`,
                message: dry
                    ? 'Dry run is set in config.yaml: this only logs what would be removed.'
                    : 'Movies and whole series are deleted from Radarr/Sonarr with their files. A single season is unmonitored and its files deleted; the rest of the show stays. '
                      + 'Plex rescans and Seerr is updated afterwards so they can be requested again. Everything is recorded under Removed and can be re-added.',
                details: [['Items', String(n)], ['Size', this.formatFileSize(bytes)], ...(seasons ? [['Single seasons', String(seasons)]] : [])],
                list: items.map(c => [this.scenLabel(c), this.formatFileSize(c.file_size), c.id]),
                listTitle: n > 1 ? 'Selection, largest first' : 'Selection',
                requireText: big && !dry ? String(n) : '',
                confirmLabel: dry ? 'Simulate' : `Remove ${n}`,
                tone: dry ? 'primary' : 'danger',
            });
            if (!ok) return;
            const started = await this.startRemoval({
                ids: items.map(c => c.id),
                titles: Object.fromEntries(items.map(c => [c.id, this.scenLabel(c)])),
                reasons: Object.fromEntries(items.map(c => [c.id, `${this.scenRuleLabel(c.rule)} · ${c.reason}`])),
                source: 'scenarios',
            });
            if (started) this.scenSelected = [];
        },

        async loadHistorySummary() {
            try {
                const data = await (await fetch('/api/history/summary')).json();
                if (data.success) this.historySummary = data.data;
            } catch (e) { /* dashboard tile just shows a dash */ }
        },

        // --- Removal history ("Removed" tab) ---
        async loadHistory() {
            this.historyLoading = true;
            try {
                const response = await fetch('/api/history');
                const data = await response.json();
                if (data.success) {
                    this.history = data.data.removals;
                    this.loadHistorySummary();
                    this.historyBatches = data.data.batches;
                    // Resume polling for anything still re-adding (e.g. after a reload).
                    this.history.filter(r => r.readd_status === 'running').forEach(r => this.pollReadd(r));
                    this.scheduleHistoryRefresh();
                }
            } catch (error) {
                console.error('Error loading history:', error);
                this.showError('Failed to load removal history');
            } finally {
                this.historyLoading = false;
            }
        },
        // While re-adds are downloading, refresh every 30s so progress / "Restored"
        // shows up on its own. Stops once nothing is in flight or the tab is left.
        scheduleHistoryRefresh() {
            clearTimeout(this._historyTimer);
            const inFlight = (this.history || []).filter(r => ['grabbed', 'searching', 'partial'].includes(r.readd_status));
            if (!inFlight.length) return;
            // Imports from the download client finish in seconds - check back sooner.
            const soon = inFlight.some(r => /imported it/.test(r.readd_detail || ''));
            this._historyTimer = setTimeout(() => {
                if (this.currentTab === 'removed' && !document.hidden) this.loadHistory();
                else this.scheduleHistoryRefresh();
            }, soon ? 5000 : 30000);
        },
        // 'removed' (still gone, incl. failed re-adds) | 'readding' (in flight) | 'restored'
        itemStatus(r) {
            if (r.readd_status === 'restored') return 'restored';
            if (['running', 'grabbed', 'searching', 'partial'].includes(r.readd_status)) return 'readding';
            return 'removed';
        },
        statusCount(status) {
            return (this.history || []).filter(r =>
                (status === 'all' || this.itemStatus(r) === status) &&
                (this.historyType === 'all' || r.media_type === this.historyType)).length;
        },
        filteredHistory() {
            if (!this.history) return [];
            const q = this.historyQuery.trim().toLowerCase();
            return this.history.filter(r =>
                (this.historyStatus === 'all' || this.itemStatus(r) === this.historyStatus) &&
                (this.historyType === 'all' || r.media_type === this.historyType) &&
                (!q || r.title.toLowerCase().includes(q) || String(r.year || '').includes(q) ||
                    r.releases.some(x => (x.title || '').toLowerCase().includes(q) || (x.indexer || '').toLowerCase().includes(q))));
        },
        // Filtered items grouped by removal batch, newest batch first.
        historyGroups() {
            const byBatch = {};
            for (const r of this.filteredHistory()) (byBatch[r.batch_id] = byBatch[r.batch_id] || []).push(r);
            return this.historyBatches
                .filter(b => byBatch[b.id])
                .map(b => ({ ...b, rows: byBatch[b.id], shown_bytes: byBatch[b.id].reduce((t, r) => t + (r.size_bytes || 0), 0) }));
        },
        // Totals for the selected status + type (not the search box).
        historyTotals() {
            const rows = (this.history || []).filter(r =>
                (this.historyStatus === 'all' || this.itemStatus(r) === this.historyStatus) &&
                (this.historyType === 'all' || r.media_type === this.historyType));
            const labels = {
                removed: ['Items removed', 'Space freed'], readding: ['Re-adding', 'Size'],
                restored: ['Restored', 'Size'], all: ['Items', 'Total size'],
            }[this.historyStatus];
            return {
                items: rows.length, bytes: rows.reduce((t, r) => t + (r.size_bytes || 0), 0),
                batches: new Set(rows.map(r => r.batch_id)).size, itemsLabel: labels[0], bytesLabel: labels[1],
            };
        },
        toggleHistoryRow(id) {
            this.historyExpanded[id] = !this.historyExpanded[id];
        },
        formatDateTime(iso) {
            if (!iso) return '';
            return new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        },
        seasonLabel(seasons) {
            if (!seasons || !seasons.length) return '';
            return seasons.length === 1 ? `S${String(seasons[0]).padStart(2, '0')}` : `S${seasons.join(', S')}`;
        },
        // Releases for a show: collapse per-episode grabs into one line per season.
        releaseGroups(item) {
            if (item.media_type !== 'show') return item.releases.map(r => ({ label: '', releases: [r] }));
            const groups = {};
            for (const r of item.releases) {
                const key = this.seasonLabel(r.seasons) || 'Other';
                (groups[key] = groups[key] || []).push(r);
            }
            return Object.entries(groups).map(([label, releases]) => ({ label, releases }));
        },
        readdLabel(item) {
            if (item.readd_status === 'restored') return 'Restored ' + new Date(item.restored_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
            if (item.readd_status === 'running') return 'Re-adding…';
            return item.readd_progress || {
                grabbed: 'Waiting for download', partial: 'Partly re-added', searching: 'Searching for a release',
            }[item.readd_status] || '';
        },
        // Themed confirmation dialog. Resolves true/false.
        // `list` shows extra rows (e.g. the biggest items); `requireText` makes the
        // user type it before the confirm button enables.
        askConfirm({ title, message = '', details = [], list = [], listTitle = '', requireText = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'primary' }) {
            this.dialog = { open: true, title, message, details, list, listTitle, requireText, typed: '', confirmLabel, cancelLabel, tone };
            this.$nextTick(() => (requireText ? this.$refs.dialogInput : this.$refs.dialogConfirm)?.focus());
            return new Promise(resolve => { this._dialogResolve = resolve; });
        },
        dialogReady() {
            return !this.dialog.requireText || this.dialog.typed.trim() === this.dialog.requireText;
        },
        closeDialog(result) {
            if (result && !this.dialogReady()) return;
            this.dialog.open = false;
            const resolve = this._dialogResolve;
            this._dialogResolve = null;
            if (resolve) resolve(result);
        },
        async readdItem(item) {
            const what = item.media_type === 'movie' ? 'Radarr' : 'Sonarr';
            const rels = item.releases;
            const indexers = [...new Set(rels.map(r => r.indexer).filter(Boolean))];
            const details = [['Size', this.formatFileSize(item.size_bytes)]];
            if (rels.length === 1) details.push(['Release', rels[0].title, true]);
            else if (rels.length > 1) details.push(['Releases', `${rels.length} (${this.seasonLabel([...new Set(rels.flatMap(r => r.seasons || []))].sort((a, b) => a - b)) || 'various'})`]);
            if (indexers.length) details.push(['From', indexers.join(', ')]);
            const ok = await this.askConfirm({
                title: `Re-add ${item.title}${item.year ? ` (${item.year})` : ''}?`,
                message: rels.length
                    ? `Adds it back to ${what} with its original profile and folder, then downloads the same release again. If that release can't be found, ${what} searches for the best available one.`
                    : `Adds it back to ${what} with its original profile and folder. No original release is on record, so ${what} searches for the best available one.`,
                details,
                confirmLabel: 'Re-add & download',
            });
            if (!ok) return;
            try {
                const response = await fetch(`/api/history/${item.id}/readd`, { method: 'POST' });
                const data = await response.json();
                if (!response.ok) throw new Error(data.detail || 'Request failed');
                item.readd_status = 'running';
                item.readd_detail = 'Re-adding...';
                this.historyExpanded[item.id] = true;
                this.showSuccess(`Re-adding ${item.title} - follow it under Re-adding`);
                this.pollReadd(item);
            } catch (error) {
                this.showError(`Re-add failed: ${error.message}`);
            }
        },
        async pollReadd(item) {
            for (;;) {
                await new Promise(r => setTimeout(r, 3000));
                try {
                    const response = await fetch(`/api/history/${item.id}/status`);
                    const data = await response.json();
                    Object.assign(item, data.data);
                } catch (error) { continue; }
                if (item.readd_status !== 'running') break;
            }
            // Re-check right away: an import from the download client is already done,
            // and a push shows real queue progress instead of a placeholder.
            if (item.readd_status !== 'failed') await this.loadHistory();
            if (item.readd_status === 'failed') this.showError(`Re-add of ${item.title} failed`);
            else if (/imported it/.test(item.readd_detail || '')) this.showSuccess(`${item.title}: imported from the download client`);
            else if (item.readd_status === 'grabbed') this.showSuccess(`${item.title}: original release sent to the download client`);
            else this.showWarning(`${item.title}: re-added, ${item.readd_status === 'partial' ? 'some seasons' : 'release'} being searched for`);
        },
        async copyText(text, what) {
            // navigator.clipboard needs a secure context (https/localhost); over plain
            // http on the LAN fall back to a hidden textarea + execCommand.
            try {
                if (navigator.clipboard && window.isSecureContext) {
                    await navigator.clipboard.writeText(text);
                } else {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    ta.setAttribute('readonly', '');
                    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
                    document.body.appendChild(ta);
                    ta.select();
                    const ok = document.execCommand('copy');
                    document.body.removeChild(ta);
                    if (!ok) throw new Error('copy failed');
                }
                this.showSuccess(`${what} copied`);
            } catch (e) {
                this.showError(`Couldn't copy ${what.toLowerCase()}`);
            }
        },

        async loadConfig() {
            this.loading = true;
            try {
                const response = await fetch('/api/config');
                const data = await response.json();
                if (data.success) {
                    this.config = data.data;
                    this.normalizeConfig();
                }
            } catch (error) {
                console.error('Error loading config:', error);
                this.showError('Failed to load configuration');
            } finally {
                this.loading = false;
            }
        },
        
        // Ensure the config has the shape the settings UI binds to, migrating the
        // legacy require_zero_play_count flag into the max_play_count threshold.
        normalizeConfig() {
            const media = this.config?.media;
            if (!media) return;
            if (media.max_play_count === undefined || media.max_play_count === null) {
                media.max_play_count = media.require_zero_play_count ? 1 : 0;
            }
            this.config.overseerr = this.config.overseerr || { enabled: false, url: 'http://localhost:5055', api_key: '' };
            media.filters = media.filters || {};
            if (!Array.isArray(media.filters.protected_keywords)) media.filters.protected_keywords = [];
            if (!Array.isArray(media.filters.protected_genres)) media.filters.protected_genres = [];
        },

        // --- Pill list helpers (protected keywords / genres) ---
        addPill(listName, value) {
            const v = (value || '').trim();
            if (!v) return false;
            const list = this.config.media.filters[listName];
            if (!list.some(x => x.toLowerCase() === v.toLowerCase())) {
                list.push(v);
                this.schedulePreview();
            }
            return true;
        },
        removePill(listName, idx) {
            this.config.media.filters[listName].splice(idx, 1);
            this.schedulePreview();
        },
        // Library genres not already protected, for the click-to-add suggestions.
        genreSuggestions() {
            const all = this.previewData?.available_genres || [];
            const chosen = (this.config?.media?.filters?.protected_genres || []).map(g => g.toLowerCase());
            return all.filter(g => !chosen.includes(g.toLowerCase()));
        },

        // Effective minimum library age for a NEVER-watched title: both the
        // added-date gate and the unwatched gate measure from the added date, so
        // the larger of the two wins.
        neverWatchedFloor() {
            const a = Number(this.config?.media?.min_days_since_added) || 0;
            const u = Number(this.config?.media?.days_unwatched) || 0;
            return Math.max(a, u);
        },

        // --- Live filter-impact preview ---
        schedulePreview() {
            if (!this.filtersOpen) return;
            clearTimeout(this._previewTimer);
            this._previewTimer = setTimeout(() => this.refreshPreview(), 450);
        },
        async refreshPreview() {
            if (!this.config?.media) return;
            this.previewLoading = true;
            try {
                const response = await fetch('/api/preview', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ media: this.config.media }),
                });
                const data = await response.json();
                if (data.success) this.previewData = data.data;
            } catch (error) {
                console.error('Error building preview:', error);
            } finally {
                this.previewLoading = false;
            }
        },

        async saveConfig() {
            this.loading = true;
            try {
                const response = await fetch('/api/config', {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ config: this.config }),
                });
                const data = await response.json();
                if (data.success) {
                    this.showSuccess('Configuration saved successfully');
                    // Refresh analysis with new config
                    await this.runAnalysis(false);
                }
            } catch (error) {
                console.error('Error saving config:', error);
                this.showError('Failed to save configuration');
            } finally {
                this.loading = false;
            }
        },

        async runAnalysis(includeThresholds, refresh = false) {
            this.loading = true;
            // refresh=true forces Tautulli to rebuild media info from Plex first
            // (drops deleted items). It's noticeably slower, so surface that state.
            this.refreshing = refresh;
            try {
                const response = await fetch('/api/analyze', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({
                        summary_only: false,
                        test_thresholds: includeThresholds,
                        refresh: refresh
                    }),
                });
                const data = await response.json();
                if (data.success) {
                    this.analysis = data.data;
                    this.analysisAt = Date.now();
                    this._persist('analysisAt', this.analysisAt);
                }
            } catch (error) {
                console.error('Error running analysis:', error);
                this.showError('Failed to run analysis');
            } finally {
                this.loading = false;
                this.refreshing = false;
            }
        },

        async saveSettings() {
            // The threshold field supersedes the legacy flag; drop it to avoid two
            // competing keys lingering in the saved config.
            if (this.config?.media) delete this.config.media.require_zero_play_count;
            await this.saveConfig();               // persists + re-runs analysis (dashboard)
            if (this.candidates) await this.loadCandidates();  // keep the removal list in sync
            this.settingsOpen = false;
        },

        // Open the Removal Filters drawer and prime the live preview.
        openFilters() {
            this.filtersOpen = true;
            this.refreshPreview();
        },

        // Just persist config.yaml — no dependent refreshes. Returns success bool.
        async persistConfig() {
            try {
                const response = await fetch('/api/config', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ config: this.config }),
                });
                const data = await response.json();
                return !!data.success;
            } catch (error) {
                console.error('Error saving config:', error);
                return false;
            }
        },

        async saveFilters() {
            if (this.config?.media) delete this.config.media.require_zero_play_count;
            const ok = await this.persistConfig();
            if (!ok) {
                this.showError('Failed to save filters');
                return;
            }
            // Close the drawer as soon as the config is persisted, then refresh the
            // dependent views in the background (the removal list shows its own
            // "updating" state) so the user isn't stuck staring at the filter panel.
            this.filtersOpen = false;
            this.showSuccess('Filters saved');
            this.runAnalysis(false);
            if (this.candidates || this.currentTab === 'removal') this.loadCandidates();
        },

        async applyFilters() {
            this.loading = true;
            try {
                const response = await fetch('/api/config', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ config: this.config }),
                });
                const data = await response.json();
                if (data.success) {
                    this.showSuccess('Filters applied');
                    await this.loadCandidates();
                } else {
                    this.showError('Failed to apply filters');
                }
            } catch (error) {
                console.error('Error applying filters:', error);
                this.showError('Failed to apply filters');
            } finally {
                this.loading = false;
            }
        },

        async testConnection(service) {
            try {
                const response = await fetch(`/api/test/${service}`);
                const data = await response.json();
                this.connectionStatus[service] = data;
            } catch (error) {
                this.connectionStatus[service] = { success: false, message: 'Request failed' };
            }
            this._persist('connectionStatus', this.connectionStatus);
        },

        async testAllConnections() {
            await Promise.all([
                this.testConnection('tautulli'),
                this.testConnection('radarr'),
                this.testConnection('sonarr'),
                ...(this.config?.overseerr?.enabled ? [this.testConnection('overseerr')] : []),
            ]);
        },

        async loadCandidates() {
            this.loading = true;
            this.loadingCandidates = true;
            try {
                const response = await fetch('/api/candidates');
                const data = await response.json();
                if (data.success) {
                    this.candidates = data.data;
                    this.candidatesAt = Date.now();
                    this._persist('candidatesAt', this.candidatesAt);
                    this.selectedCandidates = [];
                }
            } catch (error) {
                console.error('Error loading candidates:', error);
                this.showError('Failed to load removal candidates');
            } finally {
                this.loading = false;
                this.loadingCandidates = false;
            }
        },
        
        // Size stats for the candidate list, memoized on the list itself so the
        // per-row size bars don't rescan 2,000+ items on every render.
        candidateStats() {
            const list = this.candidates || [];
            if (this._statsFor !== list) {
                let total = 0, max = 0;
                const byId = new Map(), items = new Map();
                for (const c of list) {
                    const size = c.file_size || 0;
                    total += size;
                    if (size > max) max = size;
                    byId.set(c.id, size);
                    items.set(c.id, c);
                }
                this._statsFor = list;
                this._stats = { total, max, byId, items };
            }
            return this._stats;
        },
        sizePct(bytes) {
            const max = this.candidateStats().max;
            return max ? Math.max(2, (bytes || 0) / max * 100) : 0;
        },
        // Selected candidates, biggest first (for the selection bar and confirm dialog).
        selectedItems() {
            const items = this.candidateStats().items;
            return this.selectedCandidates.map(id => items.get(id)).filter(Boolean)
                .sort((a, b) => (b.file_size || 0) - (a.file_size || 0));
        },
        titleWithYear(c) {
            return c.title + (c.year && !String(c.title).includes(`(${c.year})`) ? ` (${c.year})` : '');
        },
        selectedBytes() {
            const byId = this.candidateStats().byId;
            return this.selectedCandidates.reduce((t, id) => t + (byId.get(id) || 0), 0);
        },
        async reviewRemoval() {
            const n = this.selectedCandidates.length;
            if (!n) return;
            const bytes = this.selectedBytes();
            const dry = this.config?.safety?.dry_run;
            // Big removals get a second look: the largest titles, and the count typed back.
            const big = n > 25 || bytes > 500 * 1024 ** 3;
            const list = this.selectedItems().map(c => [this.titleWithYear(c), this.formatFileSize(c.file_size), c.id]);
            const ok = await this.askConfirm({
                title: `${dry ? 'Simulate removing' : 'Remove'} ${n} item${n === 1 ? '' : 's'}?`,
                message: dry
                    ? 'Dry run is set in config.yaml: this only logs what would be removed.'
                    : 'Deletes them from Radarr/Sonarr along with their files. Each one is recorded under Removed so it can be re-added.',
                details: [['Items', String(n)], ['Size', this.formatFileSize(bytes)]],
                list,
                listTitle: n > 1 ? 'Selection, largest first' : 'Selection',
                requireText: big && !dry ? String(n) : '',
                confirmLabel: dry ? 'Simulate' : `Remove ${n}`,
                tone: dry ? 'primary' : 'danger',
            });
            if (ok) await this.executeRemoval();
        },
        // Max items per removal (Settings → Safety). Enforced while selecting, not
        // just by the backend at the end.
        // --- Removal table columns ---
        colOn(key) {
            return !this.hiddenColumns.includes(key);
        },
        shownColumns() {
            return this.removalColumns.filter(c => this.colOn(c.key));
        },
        toggleColumn(key) {
            if (this.colOn(key)) {
                this.hiddenColumns = [...this.hiddenColumns, key];
                // Sorting by a column you can't see is confusing: fall back to title.
                if (this.sortColumn === key) { this.sortColumn = 'title'; this.sortDirection = 'asc'; }
            } else {
                this.hiddenColumns = this.hiddenColumns.filter(k => k !== key);
            }
        },
        defaultHiddenColumns() {
            return this.removalColumns.filter(c => c.hidden).map(c => c.key);
        },
        columnsAreDefault() {
            const d = this.defaultHiddenColumns();
            return d.length === this.hiddenColumns.length && d.every(k => this.hiddenColumns.includes(k));
        },
        resetColumns() {
            this.hiddenColumns = this.defaultHiddenColumns();
        },
        // "8 mo ago" for the Added column (epoch seconds).
        formatAge(epoch) {
            if (!epoch) return '';
            const d = Math.floor((Date.now() / 1000 - epoch) / 86400);
            if (d < 1) return 'Today';
            if (d < 30) return `${d}d ago`;
            if (d < 365) return `${Math.floor(d / 30)} mo ago`;
            return `${(d / 365).toFixed(1).replace(/\.0$/, '')} yr ago`;
        },
        formatDay(epoch) {
            return epoch ? new Date(epoch * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
        },
        // Phone layout has no columns: the visible ones go on the subtitle line instead.
        mobileMeta(item) {
            const parts = [];
            for (const c of this.shownColumns()) {
                if (c.key === 'last_played') parts.push(item.last_played ? 'watched ' + this.formatDate(item.last_played) : 'never watched');
                else if (c.key === 'play_count' && item.play_count) parts.push(`${item.play_count} plays`);
                else if (c.key === 'added_at' && item.added_at) parts.push('added ' + this.formatAge(item.added_at));
                else if (c.key === 'quality' && item.quality) parts.push(item.quality.label);
                else if (c.key === 'file_size') parts.push(this.formatFileSize(item.file_size));
            }
            return parts.length ? ' · ' + parts.join(' · ') : '';
        },

        selectionLimit() {
            return Number(this.config?.safety?.max_items_per_run) || Infinity;
        },
        atSelectionLimit() {
            return this.selectedCandidates.length >= this.selectionLimit();
        },
        _limitNotice() {
            this.showWarning(`One removal can include up to ${this.selectionLimit()} items (Settings → Safety → max items per run).`, 6000);
        },
        toggleSelectAll() {
            const filtered = this.filteredCandidates();
            const limit = this.selectionLimit();
            if (this.selectedCandidates.length && this.selectedCandidates.length >= Math.min(filtered.length, limit)) {
                this.selectedCandidates = [];
            } else {
                // Takes the first N in the current sort order (sort by size for the biggest N).
                this.selectedCandidates = filtered.slice(0, limit).map(c => c.id);
                if (filtered.length > limit) this._limitNotice();
            }
        },
        
        isSelected(ratingKey) {
            return this.selectedCandidates.includes(ratingKey);
        },
        
        toggleSelection(ratingKey) {
            const index = this.selectedCandidates.indexOf(ratingKey);
            if (index === -1) {
                if (this.atSelectionLimit()) return this._limitNotice();
                this.selectedCandidates.push(ratingKey);
            } else {
                this.selectedCandidates.splice(index, 1);
            }
        },
        
        sortBy(column) {
            if (this.sortColumn === column) {
                this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
            } else {
                this.sortColumn = column;
                this.sortDirection = 'asc';
            }
        },
        
        formatFileSize(bytes) {
            if (!bytes || bytes === 0) return 'N/A';
            
            const units = ['B', 'KB', 'MB', 'GB', 'TB'];
            let size = bytes;
            let unitIndex = 0;
            
            while (size >= 1024 && unitIndex < units.length - 1) {
                size /= 1024;
                unitIndex++;
            }
            
            return `${size.toFixed(2)} ${units[unitIndex]}`;
        },
        
        formatDate(timestamp) {
            if (!timestamp) return 'Never';
            
            // Tautulli timestamps are Unix epoch seconds
            const date = new Date(timestamp * 1000);
            const now = new Date();
            const diffMs = now - date;
            const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
            
            // Show relative time for recent watches
            if (diffDays === 0) return 'Today';
            if (diffDays === 1) return 'Yesterday';
            if (diffDays < 7) return `${diffDays} days ago`;
            if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`;
            if (diffDays < 365) return `${Math.floor(diffDays / 30)} months ago`;
            
            // Show actual date for older watches
            return date.toLocaleDateString();
        },
        
        filteredCandidates() {
            if (!this.candidates) return [];
            
            let filtered = this.candidates;
            
            // Apply search filter
            if (this.searchQuery) {
                const query = this.searchQuery.toLowerCase();
                filtered = filtered.filter(item => 
                    item.title.toLowerCase().includes(query) ||
                    (item.year && item.year.toString().includes(query))
                );
            }
            
            // Apply sorting
            const sorted = [...filtered].sort((a, b) => {
                let aVal = this.sortColumn === 'quality' ? a.quality?.rank : a[this.sortColumn];
                let bVal = this.sortColumn === 'quality' ? b.quality?.rank : b[this.sortColumn];
                
                // Handle nulls
                if (aVal === null || aVal === undefined) return 1;
                if (bVal === null || bVal === undefined) return -1;
                
                // String comparison
                if (typeof aVal === 'string') {
                    aVal = aVal.toLowerCase();
                    bVal = bVal.toLowerCase();
                }
                
                if (aVal < bVal) return this.sortDirection === 'asc' ? -1 : 1;
                if (aVal > bVal) return this.sortDirection === 'asc' ? 1 : -1;
                return 0;
            });
            
            return sorted;
        },
        
        async executeRemoval() {
            // SAFETY: Never fall back to removing all items - require explicit selection
            if (this.selectedCandidates.length === 0) {
                this.showError('Please select at least one item to remove. Use checkboxes to select items.');
                return;
            }
            const ids = [...this.selectedCandidates];
            // Titles for the progress panel (the candidate list refreshes underneath it).
            const items = this.candidateStats().items;
            const titles = Object.fromEntries(ids.map(id => [id, items.get(id) ? this.titleWithYear(items.get(id)) : id]));
            if (await this.startRemoval({ ids, titles })) this.selectedCandidates = [];
        },
        // Start a background removal job and follow it. Returns true once it started.
        async startRemoval({ ids, titles = {}, reasons = null, source = 'app' }) {
            this.removalTitles = titles;
            try {
                const response = await fetch('/api/remove', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ confirm: true, ids, reasons, source }),
                });
                const data = await response.json();
                if (!response.ok) {
                    // e.g. over max items per run, or another removal running
                    this.showError(data.detail || 'Removal was refused');
                    return false;
                }
                this.followRemoval();
                return true;
            } catch (error) {
                console.error('Error starting removal:', error);
                this.showError('Failed to start removal');
                return false;
            }
        },

        // Poll the background removal job until it finishes, then refresh everything.
        async followRemoval() {
            if (this._followingRemoval) return;
            this._followingRemoval = true;
            try {
                for (;;) {
                    try {
                        const data = await (await fetch('/api/remove/status')).json();
                        this.removalJob = data.data;
                    } catch (e) { /* transient - keep polling */ }
                    if (!this.removalJob?.running) break;
                    await new Promise(r => setTimeout(r, 700));
                }
                const job = this.removalJob || {};
                const ok = (job.done || 0) - (job.failed?.length || 0);
                if (job.dry_run) this.showWarning(`Dry run: ${ok} item(s) would have been removed`);
                else if (job.failed?.length) this.showError(`Removed ${ok} of ${job.total}. ${job.failed.length} failed - see the container log.`);
                else this.showSuccess(`Removed ${ok} item(s)`);
                if (this.history) this.loadHistory(); else this.loadHistorySummary();
                this.runAnalysis(false);
                if (this.scen) this.loadScenarios(true);
                await this.loadCandidates();
                // Leave the finished summary up briefly before the panel goes away.
                setTimeout(() => { if (!this.removalJob?.running) this.removalJob = null; }, 4000);
            } finally {
                this._followingRemoval = false;
            }
        },
        removalLabel(handle) {
            return (this.removalTitles || {})[handle] || handle || '';
        },

        getTotalUnwatched() {
            if (!this.analysis?.age_distribution) return 1;
            return Object.values(this.analysis.age_distribution).reduce((a, b) => a + b, 0) || 1;
        },

        // Share of a watch bucket ('shows'|'movies') for the dashboard mix bar.
        watchPct(kind, bucket) {
            const w = this.analysis?.watch_status?.[kind];
            if (!w) return 0;
            const tot = (w.never_watched || 0) + (w.lightly_watched || 0) + (w.moderately_watched || 0) + (w.heavily_watched || 0);
            return tot ? ((w[bucket] || 0) / tot * 100) : 0;
        },

        // Reclaimable space as a % of the managed library (for the capacity meter).
        reclaimPct() {
            const i = this.analysis?.current_config_impact;
            if (!i || !i.total_library_size) return 0;
            return Math.min(100, (i.potential_savings || 0) / i.total_library_size * 100);
        },

        showSuccess(message) {
            this.addToast(message, 'success');
        },

        showError(message) {
            this.addToast(message, 'error');
        },
        
        showWarning(message, duration) {
            this.addToast(message, 'warning', duration);
        },
        
        addToast(message, type = 'info', customDuration = null) {
            const id = Date.now();
            this.toasts.push({ id, message, type });
            
            // Auto-remove after specified duration or defaults (8s for warnings, 5s for others)
            const duration = customDuration || (type === 'warning' ? 8000 : 5000);
            setTimeout(() => {
                this.removeToast(id);
            }, duration);
        },
        
        removeToast(id) {
            const index = this.toasts.findIndex(t => t.id === id);
            if (index !== -1) {
                this.toasts.splice(index, 1);
            }
        }
    };
}

// Register the component with Alpine
Alpine.plugin(tooltip);
Alpine.data('appData', appData);

// Start Alpine (will automatically process x-data elements)
Alpine.start();

console.log('✅ Media Cleanup UI loaded with Alpine.js');
