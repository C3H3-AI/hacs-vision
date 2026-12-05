import { LitElement, html, css } from 'lit';
import { api } from '../api.js';
import { t, setLang, getLang, getAvailableLanguages, TRANSLATION_LANGUAGES, DEFAULT_TRANSLATION_LANGS } from '../i18n.js';
import { getCommonStyles } from '../shared/styles.js';
import { ConfirmDialog } from '../shared/confirm-dialog.js';
import { showToast } from '../shared/toast.js';

class ConfigView extends LitElement {
  static properties = {
    hass: { type: Object },
    _settings: { type: Object, state: true },
    _saving: { type: Boolean, state: true },
    _version: { type: String, state: true },
    _importing: { type: Boolean, state: true },
    _exporting: { type: Boolean, state: true },
    _depLoading: { type: Boolean, state: true },
    _depResults: { type: Object, state: true },
    _githubUser: { type: String, state: true },
    _githubAvatar: { type: String, state: true },
    _githubTokenInput: { type: String, state: true },
    _githubVerifying: { type: Boolean, state: true },
    _githubVerifyMsg: { type: String, state: true },
    _githubVerifyOk: { type: Boolean, state: true },
    _starredRepos: { type: Array, state: true },
    _starredLoading: { type: Boolean, state: true },
    _starredSyncing: { type: Boolean, state: true },
    _starredSyncResult: { type: String, state: true },
    _auRunning: { type: Boolean, state: true },
    _auScheduled: { type: Boolean, state: true },
    _installedRepos: { type: Array, state: true },
    _installedLoaded: { type: Boolean, state: true },
    _auFilter: { type: String, state: true },
    _auPage: { type: Number, state: true },
    _showAuDialog: { type: Boolean, state: true },
    _auDialogWhitelist: { type: Array, state: true },
    _starredFilter: { type: String, state: true },
    _selectedStarred: { type: Object, state: true },
    _orgInput: { type: String, state: true },
    _orgRepos: { type: Array, state: true },
    _orgLoading: { type: Boolean, state: true },
    _orgFilter: { type: String, state: true },
    _selectedOrgRepos: { type: Object, state: true },
    _orgSyncResult: { type: String, state: true },
    _checkUpdatesRunning: { type: Boolean, state: true },
    _orgSyncing: { type: Boolean, state: true },
    // Re-render trigger on language change
    langVersion: { type: Number },
  };

  // Categories HACS can actually install — the detector can also return
  // "addon", which HACS cannot install, so the candidate filter checks this.
  static _INSTALLABLE_CATEGORIES = ['integration', 'plugin', 'theme', 'python_script', 'appdaemon', 'netdaemon', 'template'];

  static _LOGIN_CACHE_KEY = 'hacs_vision_github_login';

  /** Save login info to localStorage so page reloads don't immediately show logged-out UI */
  static _saveLoginCache(user, avatar) {
    try {
      localStorage.setItem(ConfigView._LOGIN_CACHE_KEY, JSON.stringify({
        user,
        avatar: avatar || '',
        timestamp: Date.now(),
        ttl: 86400000, // 24h cache TTL
      }));
    } catch(e) { /* ignore quota errors */ }
  }

  /** Read cached login info — returns { user, avatar } or null */
  static _getLoginCache() {
    try {
      const raw = localStorage.getItem(ConfigView._LOGIN_CACHE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data.user || Date.now() - data.timestamp > (data.ttl || 86400000)) {
        localStorage.removeItem(ConfigView._LOGIN_CACHE_KEY);
        return null;
      }
      return { user: data.user, avatar: data.avatar || '' };
    } catch(e) { return null; }
  }

  /** Clear cached login info */
  static _clearLoginCache() {
    try { localStorage.removeItem(ConfigView._LOGIN_CACHE_KEY); } catch(e) {}
  }

  constructor() {
    super();
    this._settings = {};
    this._saving = false;
    this.__unsubAutoUpdateState = null;
    this._version = '';
    this._importing = false;
    this._exporting = false;
    this._depLoading = false;
    this._depResults = null;
    this._githubUser = '';
    this._githubAvatar = '';
    this._githubTokenInput = '';
    this._githubVerifying = false;
    this._githubVerifyMsg = '';
    this._githubVerifyOk = false;
    this._githubOAuthing = false;
    this._githubOAuthCode = '';
    this._githubOAuthDeviceCode = '';
    this._syncFavToStarring = false;
    this._syncFavToStarResult = '';
    this._syncStarToFaving = false;
    this._syncStarToFavResult = '';
    this._starredRepos = [];
    this._starredLoading = false;
    this._starredSyncing = false;
    this._starredSyncResult = '';
    this._starredSyncFailed = false;
    this._auRunning = false;
    this._auScheduled = false;
    this._installedRepos = [];
    this._installedLoaded = false;
    this._auFilter = '';
    this._auPage = 1;
    this._showAuDialog = false;
    this._auDialogWhitelist = [];
    this._starredFilter = '';
    this._selectedStarred = {};
    this._orgInput = '';
    this._orgRepos = [];
    this._orgLoading = false;
    this._orgFilter = '';
    this._selectedOrgRepos = {};
    this._orgSyncResult = '';
    this._orgSyncFailed = false;
    this._orgSyncing = false;
    this._checkUpdatesRunning = false;
    this._oauthAttempts = 0;
  }

  get _filteredStarredCount() {
    const candidates = this._starredRepos.filter(r => r.category && ConfigView._INSTALLABLE_CATEGORIES.includes(r.category) && !r.in_hacs);
    if (!this._starredFilter) return candidates.length;
    return candidates.filter(r => r.full_name.toLowerCase().includes(this._starredFilter.toLowerCase())).length;
  }

  get _orgFilteredCount() {
    return this._filteredSortedOrgRepos.length;
  }

  connectedCallback() {
    super.connectedCallback();
    this._load();
    this._subscribeAutoUpdateState();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.__unsubAutoUpdateState) {
      this.__unsubAutoUpdateState();
      this.__unsubAutoUpdateState = null;
    }
  }

  async _subscribeAutoUpdateState() {
    if (!this.hass?.connection) {
      // hass may not be available yet; retry after a tick
      await new Promise(r => setTimeout(r, 0));
      if (!this.hass?.connection) return;
    }
    try {
      const unsub = await this.hass.connection.subscribeEvents(
        (event) => {
          this._auRunning = event.data.running;
          this._auScheduled = event.data.scheduled;
        },
        'hacs_vision_auto_update_state'
      );
      this.__unsubAutoUpdateState = unsub;
    } catch(e) {
      console.debug('Auto-update state subscription failed:', e);
    }
  }

  async _load() {
    try {
      this._settings = (await api.getSettings()) || {};
      // Apply saved language override after loading settings
      if (this._settings.language) {
        setLang(this._settings.language);
      }
    } catch(e) {
      console.error('Settings load failed:', e);
      this._settings = {};
    }
    try {
      const data = await api.getVersion();
      this._version = data?.version || '';
    } catch(e) { console.debug('Version fetch failed (optional):', e); }
    // Load installed repos for auto-update whitelist
    try {
      const installed = await api.getInstalled();
      this._installedRepos = (installed?.installed || installed?.repositories || [])
        .filter(r => r.full_name)
        .map(r => ({ full_name: r.full_name, category: r.category || 'integration', name: r.name || r.full_name.split('/')[1] }))
        .sort((a, b) => a.full_name.localeCompare(b.full_name));
    } catch(e) {
      console.debug('Installed repos fetch failed:', e);
      this._installedRepos = [];
    }
    this._installedLoaded = true;
    // Step 1: Check frontend cache first — show immediately if cached
    const cached = ConfigView._getLoginCache();
    if (cached) {
      this._githubUser = cached.user;
      this._githubAvatar = cached.avatar;
    }
    // Step 2: Verify with backend (async, non-blocking)
    try {
      const user = await api.getGitHubUser();
      if (user?.login) {
        // Server confirms login — update cache and UI
        ConfigView._saveLoginCache(user.login, user.avatar_url || '');
        if (!cached || cached.user !== user.login) {
          this._githubUser = user.login;
          this._githubAvatar = user.avatar_url || '';
        }
      } else if (cached) {
        // Server says not logged in, but we have cache — keep showing logged-in state
        // The user might need to re-auth, but we don't flash the login UI
      }
    } catch(e) {
      if (!cached) {
        // No cache and server error — truly not logged in
        ConfigView._clearLoginCache();
      }
      // If we have cache, stay logged-in — server check failed (network blip, etc.)
      if (cached) {
        console.debug('GitHub user check failed but cache present; keeping logged-in UI');
      }
    }
  }

  async _toggleImmediate(key, val) {
    this._settings = { ...this._settings, [key]: val };
    await this._save();
    if (key === 'hide_hacs_panel') {
      this._toggleSidebarHacs(!val);
    }
  }

  _toggleSidebarHacs(visible) {
    // Find HACS sidebar item and toggle visibility immediately
    const hacsItem = document.querySelector('ha-sidebar-item a[href*="hacs"], ha-sidebar-item a[href*="HACS"]');
    if (hacsItem) {
      const item = hacsItem.closest('ha-sidebar-item');
      if (item) item.style.display = visible ? '' : 'none';
      return;
    }
    // Fallback: search sidebar for HACS text
    document.querySelectorAll('ha-sidebar-item').forEach(el => {
      if (el.textContent.toLowerCase().includes('hacs')) {
        el.style.display = visible ? '' : 'none';
      }
    });
  }

  async _save() {
    // Serialize saves: toggles fire rapid full-object writes, and parallel
    // read-modify-write on the backend storage would lose updates.
    this._saveQueue = (this._saveQueue || Promise.resolve()).then(async () => {
      this._saving = true;
      try {
        await api.updateSettings(this._settings);
        showToast(t('settingsSaved'), 'success');
      } catch(e) {
        showToast(`${t('settingsSaveFailed')}: ${e.message}`, 'error');
      }
      this._saving = false;
    });
    await this._saveQueue;
  }

  async _onAutoUpdateEnabled(val) {
    this._settings = { ...this._settings, auto_update_enabled: val };
    await this._save();
    await this._reloadAutoUpdateSettings();
  }

  async _onMirrorTokenInjection(val) {
    this._settings = { ...this._settings, mirror_token_injection: val };
    await this._save();
  }

  _onAutoUpdateNotify(val) {
    this._set('auto_update_notify', val);
  }

  _onAutoUpdateRestartTime(val) {
    this._set('auto_update_restart_time', val);
  }

  async _onAutoUpdateInterval(val) {
    this._settings = { ...this._settings, auto_update_interval: parseInt(val) || 21600 };
    await this._save();
    await this._reloadAutoUpdateSettings();
  }

  get _auFilteredInstalled() {
    const q = (this._auFilter || '').trim().toLowerCase();
    if (!q) return this._installedRepos;
    return this._installedRepos.filter(r => r.full_name.toLowerCase().includes(q));
  }

  get _auCandidateRepos() {
    const whitelist = new Set(this._settings.auto_update_repos || []);
    const q = (this._auFilter || '').trim().toLowerCase();
    let list = this._installedRepos;
    if (q) list = list.filter(r => r.full_name.toLowerCase().includes(q));
    return list.filter(r => !whitelist.has(r.full_name));
  }

  get _auTotalPages() {
    return Math.max(1, Math.ceil(this._auCandidateRepos.length / 15));
  }

  get _auPagedCandidates() {
    const start = (this._auPage - 1) * 15;
    return this._auCandidateRepos.slice(start, start + 15);
  }

  _onAuFilterInput(e) {
    this._auFilter = e.target.value;
    this._auPage = 1;
    this.requestUpdate();
  }

  _auPrevPage() {
    if (this._auPage > 1) { this._auPage--; this.requestUpdate(); }
  }

  _auNextPage() {
    if (this._auPage < this._auTotalPages) { this._auPage++; this.requestUpdate(); }
  }

  async _auToggleRepo(fullName) {
    const whitelist = [...(this._settings.auto_update_repos || [])];
    const idx = whitelist.indexOf(fullName);
    if (idx >= 0) {
      whitelist.splice(idx, 1);
    } else {
      whitelist.push(fullName);
    }
    this._settings = { ...this._settings, auto_update_repos: whitelist };
    await this._save();
    await this._reloadAutoUpdateSettings();
  }

  async _auSelectAll() {
    const names = this._auFilteredInstalled.map(r => r.full_name);
    const current = new Set(this._settings.auto_update_repos || []);
    names.forEach(n => current.add(n));
    this._settings = { ...this._settings, auto_update_repos: [...current] };
    await this._save();
    await this._reloadAutoUpdateSettings();
  }

  async _auDeselectAll() {
    const names = new Set(this._auFilteredInstalled.map(r => r.full_name));
    const current = (this._settings.auto_update_repos || []).filter(n => !names.has(n));
    this._settings = { ...this._settings, auto_update_repos: current };
    await this._save();
    await this._reloadAutoUpdateSettings();
  }

  // Dialog-specific getters (operate on _auDialogWhitelist copy)
  get _dialogCandidates() {
    const whitelist = new Set(this._auDialogWhitelist || []);
    const q = (this._auFilter || '').trim().toLowerCase();
    let list = this._installedRepos;
    if (q) list = list.filter(r => r.full_name.toLowerCase().includes(q));
    return list.filter(r => !whitelist.has(r.full_name));
  }

  get _dialogTotalPages() {
    return Math.max(1, Math.ceil(this._dialogCandidates.length / 15));
  }

  get _dialogPagedCandidates() {
    const start = (this._auPage - 1) * 15;
    return this._dialogCandidates.slice(start, start + 15);
  }

  _openAuDialog() {
    this._auDialogWhitelist = [...(this._settings.auto_update_repos || [])];
    this._auFilter = '';
    this._auPage = 1;
    this._showAuDialog = true;
  }

  _closeAuDialog() {
    this._showAuDialog = false;
    this._auFilter = '';
    this._auDialogWhitelist = [];
  }

  async _saveAuDialog() {
    this._settings = { ...this._settings, auto_update_repos: this._auDialogWhitelist };
    this._saving = true;
    try {
      await api.updateSettings(this._settings);
      showToast(t('whitelistSaved'), 'success');
      await this._reloadAutoUpdateSettings();
    } catch(e) {
      showToast(`${t('whitelistSaveFailed')}: ${e.message}`, 'error');
    }
    this._saving = false;
    this._closeAuDialog();
  }

  _dialogAuToggleRepo(fullName) {
    const list = [...this._auDialogWhitelist];
    const idx = list.indexOf(fullName);
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.push(fullName);
    }
    this._auDialogWhitelist = list;
    this.requestUpdate();
  }

  _dialogAuSelectAll() {
    // Match the visible (filtered) list — the old version swept in repos the
    // user couldn't see because the search filter was active.
    const names = new Set(this._dialogCandidates.map(r => r.full_name));
    const current = new Set(this._auDialogWhitelist);
    names.forEach(n => current.add(n));
    this._auDialogWhitelist = [...current];
    this.requestUpdate();
  }

  _dialogAuDeselectAll() {
    const names = new Set(this._dialogCandidates.map(r => r.full_name));
    this._auDialogWhitelist = (this._auDialogWhitelist || []).filter(n => !names.has(n));
    this.requestUpdate();
  }

  async _triggerAutoUpdate() {
    try {
      this._auRunning = true;
      const result = await api.triggerAutoUpdate();
      if (result?.queued) {
        showToast(t('updateQueued'), 'info');
      } else {
        showToast(t('autoUpdateTriggered'), 'info');
      }
    } catch(e) {
      showToast(`${t('autoUpdateTriggerFailed')}: ${e.message}`, 'error');
    }
    this._auRunning = false;
  }

  async _reloadAutoUpdateSettings() {
    try {
      await api.reloadAutoUpdateSettings();
      showToast(t('autoUpdateReloaded'), 'success');
    } catch(e) {
      showToast(`${t('autoUpdateReloadFailed')}: ${e.message}`, 'error');
    }
  }

  async _set(key, val) {
    this._settings = { ...this._settings, [key]: val };
    await this._save();
  }

  async _onLanguageChange(newLang) {
    setLang(newLang);
    this._settings = { ...this._settings, language: newLang };
    await this._save();
  }

  /** Enumerate conversation.* agents (LLM translators) from HA states. */
  get _translationAgents() {
    if (!this.hass?.states) return [];
    const agents = [];
    for (const [entityId, stateObj] of Object.entries(this.hass.states)) {
      if (!entityId.startsWith('conversation.')) continue;
      if (entityId === 'conversation.home_assistant') continue; // built-in command router, not an LLM
      const name = stateObj?.attributes?.friendly_name || entityId;
      agents.push({ id: entityId, name });
    }
    return agents.sort((a, b) => a.name.localeCompare(b.name));
  }

  async _onTranslationAgentChange(value) {
    await this._set('translation_agent', value || null);
    showToast(t('settingsSaved'), 'success');
  }

  _onTranslationLangsChange() {
    const selected = [];
    for (const opt of TRANSLATION_LANGUAGES) {
      const el = this.shadowRoot.querySelector(`input[data-lang="${opt.code}"]`);
      if (el && el.checked) selected.push(opt.code);
    }
    // Persist even if empty (empty = fall back to default in the popup)
    this._set('translation_langs', selected);
  }

  async _reloadCore() {
    try {
      showToast(t('reloadingHA'), 'info');
      const result = await api.reloadHA();
      if (result.success) {
        showToast(t('reloadSuccess'), 'success');
      } else {
        showToast(`${t('coreReloadFailed')}: ${result.error}`, 'error');
      }
    } catch(e) {
      showToast(`${t('coreReloadFailed')}: ${e.message}`, 'error');
    }
  }

  async _checkDependencies() {
    this._depLoading = true;
    try {
      const result = await api.checkDependencies();
      this._depResults = result;
      if (result.all_ok) showToast(t('depOk'), 'success');
      else showToast(`${t('depMissing')} (${result.issues_count})`, 'error');
    } catch(e) {
      this._depResults = null;
      showToast(`${t('checkFailed')}: ${e.message}`, 'error');
    }
    this._depLoading = false;
  }

  static styles = [getCommonStyles(), css`
    :host { display: block; color: var(--primary-text-color); }
    .container {
      margin: 0 auto; padding: 14px;
      background: var(--card-background-color, #fff);
      border: 1px solid var(--divider-color, #e0e0e0);
      border-radius: 14px;
    }

    .config-grid {
      display: grid; grid-template-columns: 1fr; gap: 14px;
      align-items: start;
    }
    @media (min-width: 1024px) {
      .config-grid { grid-template-columns: 1fr 1fr 1fr; }
    }
    .config-col {
      display: flex; flex-direction: column; gap: 14px;
    }

    .section {
      background: var(--card-background-color, #fff);
      border: 1px solid var(--divider-color, #e0e0e0);
      border-radius: 14px; padding: 16px;
    }
    .section-title {
      font-size: 14px; font-weight: 700; color: var(--primary-text-color, #212121);
      margin-bottom: 14px; display: flex; align-items: center; gap: 6px;
    }
    .section-title .icon { width: 18px; height: 18px; flex-shrink: 0; }

    .setting-row {
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 0; border-bottom: 1px solid var(--divider-color, #e0e0e0);
    }
    .setting-row:last-of-type { border-bottom: none; }
    .setting-info { flex: 1; min-width: 0; }
    .setting-info .label { font-size: 13px; font-weight: 500; color: var(--primary-text-color, #212121); }
    .setting-info .desc { font-size: 11px; color: var(--secondary-text-color, #727272); margin-top: 2px; }
    .setting-control { flex-shrink: 0; margin-left: 12px; }
    .setting-control select, .setting-control input {
      padding: 6px 10px; border-radius: 8px; font-size: 13px;
      border: 1px solid var(--divider-color, #e0e0e0);
      background: var(--secondary-background-color, #f5f5f5);
      color: var(--primary-text-color); min-width: 100px;
    }
    .setting-control select:focus, .setting-control input:focus {
      border-color: var(--primary-color, #03a9f4); outline: none;
    }
    .setting-row.stacked {
      display: block;
    }
    .setting-row.stacked .setting-control {
      width: 100%; margin: 10px 0 0; box-sizing: border-box;
    }
    .readme-lang-options {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(105px, 1fr));
      gap: 10px 14px; align-items: center;
    }
    .lang-check { display: inline-flex; align-items: center; gap: 5px; min-width: 0; cursor: pointer; font-size: 13px; }
    .lang-check input { min-width: auto; margin: 0; cursor: pointer; }

    /* Toggle switch */
    .toggle {
      position: relative; display: inline-block; width: 44px; height: 24px; flex-shrink: 0;
    }
    .toggle input { opacity: 0; width: 0; height: 0; position: absolute; }
    .toggle .slider {
      position: absolute; cursor: pointer; inset: 0;
      background: var(--secondary-background-color, #bdbdbd);
      border-radius: 24px; transition: 0.3s;
    }
    .toggle .slider::before {
      content: ''; position: absolute; width: 18px; height: 18px;
      left: 3px; bottom: 3px; background: #fff; border-radius: 50%; transition: 0.3s;
    }
    .toggle input:checked + .slider { background: var(--primary-color, #03a9f4); }
    .toggle input:checked + .slider::before { transform: translateX(20px); }

    .action-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
      gap: 8px;
    }
    .action-grid .btn {
      min-width: 0; width: 100%; white-space: normal; line-height: 1.25;
      display: flex; align-items: center; justify-content: center; gap: 5px;
      padding: 8px 10px; font-size: 12px;
    }
    .action-grid .btn svg { width: 16px; height: 16px; flex-shrink: 0; }

    .backup-row {
      display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    }
    .backup-row .file-input {
      position: relative; overflow: hidden; display: inline-flex;
    }
    .backup-row .file-input input[type=file] {
      position: absolute; top: 0; left: 0; width: 100%; height: 100%;
      opacity: 0; cursor: pointer;
    }

    .version {
      text-align: center; font-size: 12px; color: var(--secondary-text-color, #727272);
      padding: 12px 0 4px;
    }

    .au-textarea {
      width: 100%; box-sizing: border-box;
      padding: 8px; border-radius: 8px; font-size: 12px; font-family: monospace;
      border: 1px solid var(--divider-color, #e0e0e0);
      background: var(--secondary-background-color, #f5f5f5);
      color: var(--primary-text-color); resize: vertical; min-height: 60px;
    }
    .au-textarea:focus {
      border-color: var(--primary-color, #03a9f4); outline: none;
    }

    /* Whitelist chips */
    .au-chips {
      display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 0 6px;
    }
    .au-chip {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 6px 3px 10px; border-radius: 14px;
      background: rgba(76,175,80,0.12); color: #2e7d32;
      font-size: 11px; line-height: 1.4;
    }
    .au-chip .remove {
      display: inline-flex; align-items: center; justify-content: center;
      width: 16px; height: 16px; border-radius: 50%; border: none;
      background: transparent; color: #2e7d32; cursor: pointer;
      font-size: 12px; line-height: 1; padding: 0; transition: background 0.15s;
    }
    .au-chip .remove:hover { background: rgba(76,175,80,0.25); }

    .au-candidate-item {
      display: flex; align-items: center; gap: 8px;
      padding: 6px 8px; border-radius: 6px; cursor: pointer;
      transition: background 0.15s;
    }
    .au-candidate-item:hover { background: var(--secondary-background-color, #f0f0f0); }
    .au-candidate-item .add-btn {
      width: 22px; height: 22px; border-radius: 50%; border: 1px solid var(--primary-color, #03a9f4);
      background: transparent; color: var(--primary-color, #03a9f4);
      cursor: pointer; display: flex; align-items: center; justify-content: center;
      font-size: 14px; font-weight: 700; flex-shrink: 0; padding: 0; line-height: 1; transition: all 0.15s;
    }
    .au-candidate-item .add-btn:hover { background: var(--primary-color, #03a9f4); color: #fff; }

    /* Whitelist dialog modal */
    .au-dialog-overlay {
      position: fixed; inset: 0; z-index: 1000;
      display: grid; place-items: center;
      background: rgba(0,0,0,0.5);
      padding: 16px;
    }
    @media (max-width: 600px) {
      .au-dialog-overlay {
        padding: 0;
        align-items: flex-end;
      }
    }
    .au-dialog {
      background: var(--card-background-color, #fff);
      border-radius: 16px; width: 100%; max-width: 520px;
      max-height: 80vh; display: flex; flex-direction: column;
      box-shadow: 0 8px 40px rgba(0,0,0,0.2);
      color: var(--primary-text-color);
    }
    @media (max-width: 600px) {
      .au-dialog {
        max-width: 100%; max-height: 85vh;
        border-radius: 16px 16px 0 0;
        padding-bottom: env(safe-area-inset-bottom, 0);
      }
    }
    .au-dialog-header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 16px 16px 12px; border-bottom: 1px solid var(--divider-color, #e0e0e0);
      font-size: 15px; font-weight: 600;
    }
    .au-dialog-close {
      width: 28px; height: 28px; border-radius: 50%; border: none;
      background: transparent; color: var(--secondary-text-color, #727272);
      cursor: pointer; display: flex; align-items: center; justify-content: center;
      font-size: 16px; transition: background 0.15s;
    }
    .au-dialog-close:hover { background: var(--secondary-background-color, #f0f0f0); }
    .au-dialog-body {
      flex: 1; overflow-y: auto; padding: 12px 16px;
    }
    .au-dialog-footer {
      display: flex; justify-content: flex-end; gap: 8px;
      padding: 12px 16px 16px; border-top: 1px solid var(--divider-color, #e0e0e0);
    }
    .au-dialog-summary {
      font-size: 11px; color: var(--secondary-text-color); padding: 4px 0 8px;
    }
  `];

  render() {
    return html`
      <div class="container">

        <div class="config-grid">

        <!-- 列1：🔑 GitHub -->
        <div class="config-col">

        <!-- 🔑 GitHub 集成 -->
        <div class="section">
          <div class="section-title">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/></svg>
            ${t('githubSection')}
          </div>
          ${this._githubUser ? html`
            <div class="flex-row-wide">
              ${this._githubAvatar
                ? html`<img src="${this._githubAvatar}" style="width:28px;height:28px;border-radius:50%;border:1px solid var(--divider-color);flex-shrink:0;" @error=${e => e.target.style.display='none'}>`
                : html`<span style="width:28px;height:28px;border-radius:50%;background:var(--primary-color,#03a9f4);color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:600;flex-shrink:0;">${this._githubUser[0].toUpperCase()}</span>`}
              <span class="flex-row-wide" style="font-size:13px;">${t('hacsUser', { user: this._githubUser })}</span>
              <button class="btn btn-sm" @click=${this._githubLogout}>${t('logout') }</button>
            </div>
            <div class="flex-wrap" style="margin-top:8px;">
              <button class="btn btn-mid" @click=${this._syncFavToStar} ?disabled=${this._syncFavToStarring}>
                ${this._syncFavToStarring ? html`<svg class="mini-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;vertical-align:middle;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg> ${t('syncingShort')}`
                : this._syncFavToStarResult ? html`<span style="color:var(--primary-color,#03a9f4)">${this._syncFavToStarResult}</span>`
                : html`<svg class=\"mini-icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" style=\"width:14px;height:14px;vertical-align:middle;\"><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"/><polyline points=\"7 10 12 15 17 10\"/><line x1=\"12\" y1=\"15\" x2=\"12\" y2=\"3\"/></svg> ${t('syncFavToStar') }`}
              </button>
              <button class="btn btn-mid" @click=${this._syncStarToFav} ?disabled=${this._syncStarToFaving}>
                ${this._syncStarToFaving ? html`<svg class="mini-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;vertical-align:middle;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg> ${t('syncingShort')}`
                : this._syncStarToFavResult ? html`<span style="color:var(--primary-color,#03a9f4)">${this._syncStarToFavResult}</span>`
                : html`<svg class=\"mini-icon\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" style=\"width:14px;height:14px;vertical-align:middle;\"><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"/><polyline points=\"17 8 12 3 7 8\"/><line x1=\"12\" y1=\"3\" x2=\"12\" y2=\"15\"/></svg> ${t('syncStarToFav') }`}
              </button>
            </div>
          ` : html`
            <div class="setting-row">
              <div class="setting-info">
                <div class="label">${t('githubToken')}</div>
                <div class="desc">${t('githubTokenDesc') }</div>
              </div>
              <div class="setting-control flex-col">
                <input type="text" class="token-input" autocomplete="off" placeholder="ghp_xxxxxxxxxxxx" .value=${this._githubTokenInput || ''} @input=${e => this._githubTokenInput = e.target.value} />
                <div class="flex-end">
                  <button class="btn btn-md primary" @click=${this._importHacsToken}>${this._githubVerifying ? t('importing')  : t('importFromHacs') }</button>
                  <button class="btn btn-sm" @click=${this._githubVerifyToken} ?disabled=${this._githubVerifying}>${t('verifyAndSave') }</button>
                </div>
              </div>
            </div>
            <div class="divider"></div>
            <!-- OAuth 方式 -->
            <div class="setting-row">
              <div class="setting-info">
                <div class="label">${t('oauthLogin') }</div>
                <div class="desc">${t('oauthDesc') }</div>
              </div>
              <div class="setting-control">
                <button class="btn btn-md primary" @click=${this._githubOAuthStart} ?disabled=${this._githubOAuthing}>
                  ${this._githubOAuthing ? (this._githubOAuthCode ? html`<svg class="mini-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;vertical-align:middle;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg> ${t('oauthWaiting') }` : html`<svg class="mini-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;vertical-align:middle;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg> ${t('oauthStarting') }`)
                  : html`<svg class="mini-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;vertical-align:middle;"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg> ${t('oauthStart') }`}
                </button>
              </div>
            </div>
            ${this._githubOAuthCode ? html`
              <div style="background:var(--secondary-background-color);border-radius:10px;padding:14px;margin-top:8px;">
                <div class="oauth-step">${t('oauthStep1') }</div>
                <div class="oauth-text">${t('oauthVisit') } <a href="https://github.com/login/device" target="_blank" rel="noopener" style="color:var(--primary-color);">github.com/login/device</a></div>
                <div class="oauth-step" style="margin-bottom:6px;">${t('oauthStep2') }</div>
                <div class="oauth-text" style="margin-bottom:8px;">${t('oauthEnterCode') }</div>
                <div class="oauth-code">${this._githubOAuthCode}</div>
                <div class="oauth-status">
                  <svg class="mini-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:12px;height:12px;vertical-align:middle;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                  ${t('oauthWaitingDesc') }
                  <button class="btn btn-xs" style="margin-left:8px;" @click=${this._githubOAuthCancel}>${t('cancel')}</button>
                </div>
              </div>
            ` : ''}
          `}
          ${this._githubVerifyMsg ? html`<div class="msg-bar" style="color:${this._githubVerifyOk ? 'var(--primary-color,#03a9f4)' : '#f44336'};">${this._githubVerifyMsg}</div>` : ''}
        </div>

        ${this._githubUser ? html`
        <!-- ⭐ 星标仓库同步 -->
        <div class="section">
          <div class="section-title">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>
            ${t('syncStarred') }
          </div>
          <div class="section-desc">
            ${t('syncStarredDesc') }
          </div>
          ${this._starredLoading ? html`
            <div class="loading-box">
              <svg class="mini-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px;height:18px;vertical-align:middle;margin-right:6px;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
              ${t('loadingStarred')}
            </div>
          ` : this._starredRepos.length > 0 ? html`
            ${(() => {
              // Filter out non-installable entries: no HACS category detected
              // (can't be added), or already registered in HACS (no need).
              const candidates = this._starredRepos.filter(r => r.category && ConfigView._INSTALLABLE_CATEGORIES.includes(r.category) && !r.in_hacs);
              const hidden = this._starredRepos.length - candidates.length;
              if (candidates.length === 0) {
                return html`<div class="loading-box" style="font-size:12px;color:var(--secondary-text-color);">
                  ${t('noInstallableStarred', { n: this._starredRepos.length })}</div>`;
              }
              if (hidden > 0) {
                return html`<div style="font-size:11px;color:var(--secondary-text-color);margin-bottom:6px;">
                  ${t('hiddenNonInstallable', { n: hidden })}</div>`;
              }
              return '';
            })()}
            <div class="flex-row" style="margin-bottom:8px;">
              <label style="display:flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;">
                <input type="checkbox" .checked=${this._filteredStarredCount > 0 && Object.keys(this._selectedStarred).length === this._filteredStarredCount}
                  ?indeterminate=${Object.keys(this._selectedStarred).length > 0 && Object.keys(this._selectedStarred).length < this._filteredStarredCount}
                  @change=${e => this._toggleSelectAllStarred(e.target.checked)}>
                ${t('selectAll')}
              </label>
              <span style="font-size:13px;font-weight:600;">${t('starredCount', { n: this._starredRepos.length })}</span>
              <input type="text" class="search-input" placeholder="${t('filterPlaceholder')}" .value=${this._starredFilter}
                @input=${e => { this._starredFilter = e.target.value; this.requestUpdate(); }}
                style="flex:1;padding:6px 8px;border:1px solid var(--divider-color);border-radius:6px;font-size:12px;background:var(--card-background-color);color:var(--primary-text-color);">
              <button class="btn primary" style="font-size:11px;padding:4px 10px;" @click=${this._syncSelectedStarred} ?disabled=${this._starredSyncing || Object.keys(this._selectedStarred).length === 0}>
                ${this._starredSyncing ? t('syncingShort') : t('syncSelectedCount', { n: Object.keys(this._selectedStarred).length })}
              </button>
              <button class="btn btn-sm" @click=${this._refreshStarred}>
                ${t('refresh')}
              </button>
            </div>
            ${this._starredSyncResult ? html`<div class="result-msg" style="color:${this._starredSyncFailed ? '#f44336' : 'var(--primary-text-color)'};">${this._starredSyncResult}</div>` : ''}
            <div class="scroll-list">
              ${this._starredRepos.filter(r => r.category && ConfigView._INSTALLABLE_CATEGORIES.includes(r.category) && !r.in_hacs).filter(r => !this._starredFilter || r.full_name.toLowerCase().includes(this._starredFilter.toLowerCase())).map(r => html`
                <div class="list-item" @click=${() => this._toggleSelectStarred(r.full_name)}>
                  <input type="checkbox" .checked=${!!this._selectedStarred[r.full_name]}
                    @click=${(e) => { e.stopPropagation(); this._toggleSelectStarred(r.full_name); }}
                    style="cursor:pointer;">
                  <span style="flex:1;">
                    <strong>${r.full_name}</strong>
                    <span style="color:var(--secondary-text-color);margin-left:6px;">
                      ⭐${r.stars?.toLocaleString() || 0}
                      ${r.category ? html`<span style="margin-left:4px;padding:1px 5px;border-radius:4px;background:var(--primary-color);color:#fff;font-size:10px;">${r.category}</span>` : ''}
                    </span>
                    ${r.description ? html`<br><span style="color:var(--secondary-text-color);">${r.description.slice(0, 80)}</span>` : ''}
                  </span>
                </div>
              `)}
            </div>
          ` : html`
            <button class="btn btn-lg" @click=${this._loadStarredRepos}>
              ${t('loadStarred') }
            </button>
          `}
        </div>
        ` : ''}

        <!-- 👥 组织/用户仓库 -->
        <div class="section">
          <div class="section-title">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
            ${t('orgRepos')}
          </div>
          <div class="section-desc">
            ${t('orgReposDesc')}
          </div>
          <div class="flex-wrap" style="margin-bottom:10px;">
            <input type="text" class="search-input" placeholder="${t('gitHubOrgInput')}" .value=${this._orgInput}
              @input=${e => this._orgInput = e.target.value}
              @keydown=${e => e.key === 'Enter' && this._loadOrgRepos()}
              style="flex:1;padding:8px;border:1px solid var(--divider-color);border-radius:8px;font-size:13px;background:var(--card-background-color);color:var(--primary-text-color);">
            <button class="btn btn-lg primary" style="white-space:nowrap;" @click=${this._loadOrgRepos} ?disabled=${this._orgLoading}>
              ${this._orgLoading ? t('searching') : t('load')}
            </button>
          </div>
          ${this._orgLoading ? html`
            <div class="loading-box">
              <svg class="mini-icon spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px;height:18px;vertical-align:middle;margin-right:6px;"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
              ${t('loadingOrgRepos')}
            </div>
          ` : this._orgRepos.length > 0 ? html`
            <div class="flex-row" style="margin-bottom:8px;">
              <label style="display:flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;">
                <input type="checkbox" .checked=${this._orgFilteredCount > 0 && Object.keys(this._selectedOrgRepos).length === this._orgFilteredCount}
                  ?indeterminate=${Object.keys(this._selectedOrgRepos).length > 0 && Object.keys(this._selectedOrgRepos).length < this._orgFilteredCount}
                  @change=${e => this._toggleSelectAllOrgRepos(e.target.checked)}>
              ${t('selectAll')}
              </label>
              <span style="font-size:13px;font-weight:600;">${this._orgRepos.length} ${t('repositories')}</span>
              <input type="text" class="search-input" placeholder="${t('filterPlaceholder')}" .value=${this._orgFilter}
                @input=${e => { this._orgFilter = e.target.value; this.requestUpdate(); }}
                style="flex:1;padding:6px 8px;border:1px solid var(--divider-color);border-radius:6px;font-size:12px;background:var(--card-background-color);color:var(--primary-text-color);">
              <button class="btn primary" style="font-size:11px;padding:4px 10px;" @click=${this._syncSelectedOrgRepos} ?disabled=${this._orgSyncing || Object.keys(this._selectedOrgRepos).length === 0}>
                ${this._orgSyncing ? t('syncing') : `${t('syncSelected')} (${Object.keys(this._selectedOrgRepos).length})`}
              </button>
            </div>
            ${this._orgSyncResult ? html`<div class="result-msg" style="color:${this._orgSyncFailed ? '#f44336' : 'var(--primary-text-color)'};">${this._orgSyncResult}</div>` : ''}
            <div class="scroll-list">
              ${this._filteredSortedOrgRepos.map(r => html`
                <div class="list-item" @click=${() => this._toggleSelectOrgRepo(r.full_name)}>
                  <input type="checkbox" .checked=${!!this._selectedOrgRepos[r.full_name]}
                    @click=${(e) => { e.stopPropagation(); this._toggleSelectOrgRepo(r.full_name); }}
                    style="cursor:pointer;">
                  <span style="flex:1;">
                    <strong>${r.full_name}</strong>
                    <span style="color:var(--secondary-text-color);margin-left:6px;">
                      ⭐${r.stars?.toLocaleString() || 0}
                      ${r.category ? html`<span style="margin-left:4px;padding:1px 5px;border-radius:4px;background:var(--primary-color);color:#fff;font-size:10px;">${r.category}</span>` : ''}
                      ${r.language ? html`<span style="margin-left:4px;color:var(--secondary-text-color);font-size:10px;">${r.language}</span>` : ''}
                    </span>
                    ${r.description ? html`<br><span style="color:var(--secondary-text-color);">${r.description.slice(0, 80)}</span>` : ''}
                  </span>
                </div>
              `)}
            </div>
          ` : ''}
        </div>
        </div> <!-- /config-col: GitHub -->

        <!-- 列2：⚙️ 基本设置 -->
        <div class="config-col">
          <div class="section">
            <div class="section-title">
              <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
              ${t('settingsTitle')}
            </div>
            <div class="setting-row">
              <div class="setting-info">
                <div class="label">${t('settingsDefaultView')}</div>
              </div>
              <div class="setting-control">
                <select @change=${e => this._set('default_view', e.target.value)}
                  .value=${this._settings.default_view || 'browse'}>
                  <option value="browse">${t('tabBrowse')}</option>
                  <option value="updates">${t('tabUpdates')}</option>
                  <option value="management">${t('tabManagement')}</option>
                  <option value="integrations">${t('tabIntegrations')}</option>
                </select>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-info">
                <div class="label">${t('hideHacsPanel')}</div>
                <div class="desc">${t('hideHacsPanelDesc')}</div>
              </div>
              <div class="setting-control">
                <label class="toggle">
                  <input type="checkbox" .checked=${this._settings.hide_hacs_panel ?? false}
                    @change=${e => this._toggleImmediate('hide_hacs_panel', e.target.checked)}>
                  <span class="slider"></span>
                </label>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-info">
                <div class="label">${t('settingsLanguage')}</div>
              </div>
              <div class="setting-control">
                <select @change=${e => this._onLanguageChange(e.target.value)}>
                  ${getAvailableLanguages().map(lang => html`
                    <option value=${lang.code} ?selected=${getLang() === lang.code}>
                      ${lang.nativeLabel} (${lang.label})
                    </option>
                  `)}
                </select>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-info">
                <div class="label">${t('readmeTranslateAi')}</div>
                <div class="desc">${t('readmeTranslateAiDesc')}</div>
              </div>
              <div class="setting-control">
                <select @change=${e => this._onTranslationAgentChange(e.target.value)}
                  .value=${this._settings.translation_agent || ''}>
                  <option value="">${t('readmeTranslateAiNone')}</option>
                  ${this._translationAgents.map(agent => html`
                    <option value=${agent.id}>${agent.name}</option>
                  `)}
                </select>
              </div>
            </div>
            <div class="setting-row stacked">
              <div class="setting-info">
                <div class="label">${t('readmeTranslateLangs')}</div>
                <div class="desc">${t('readmeTranslateLangsDesc')}</div>
              </div>
              <div class="setting-control readme-lang-options">
                ${TRANSLATION_LANGUAGES.map(opt => html`
                  <label class="lang-check">
                    <input type="checkbox" data-lang=${opt.code}
                      .checked=${(this._settings.translation_langs || DEFAULT_TRANSLATION_LANGS).includes(opt.code)}
                      @change=${() => this._onTranslationLangsChange()}>
                    <span>${t(opt.key)}</span>
                  </label>
                `)}
              </div>
            </div>
          </div>

        <!-- 🪞 镜像源账号 -->
        <div class="section">
          <div class="section-title">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
            ${t('mirrorTokenSection')}
          </div>
          <div class="setting-row">
            <div class="setting-info">
              <div class="label">${t('mirrorTokenEnabled')}</div>
              <div class="desc">${t('mirrorTokenEnabledDesc')}</div>
            </div>
            <div class="setting-control">
              <label class="toggle">
                <input type="checkbox" .checked=${this._settings.mirror_token_injection ?? false}
                  @change=${e => this._onMirrorTokenInjection(e.target.checked)}>
                <span class="slider"></span>
              </label>
            </div>
          </div>
        </div>

        <!-- 🔄 自动更新 -->
        <div class="section">
          <div class="section-title">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 4v6h6M23 20v-6h-6"/><path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15"/></svg>
            ${t('autoUpdateSection')}
          </div>
          <div class="setting-row">
            <div class="setting-info">
              <div class="label">${t('autoUpdateEnabled')}</div>
              <div class="desc">${t('autoUpdateEnabledDesc')}</div>
            </div>
            <div class="setting-control">
              <label class="toggle">
                <input type="checkbox" .checked=${this._settings.auto_update_enabled ?? false}
                  @change=${e => this._onAutoUpdateEnabled(e.target.checked)}>
                <span class="slider"></span>
              </label>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-info">
              <div class="label">${t('autoUpdateInterval')}</div>
              <div class="desc">${t('autoUpdateIntervalDesc')}</div>
            </div>
            <div class="setting-control">
              <select @change=${e => this._onAutoUpdateInterval(e.target.value)}
                .value=${this._settings.auto_update_interval ?? 21600}>
                <option value="3600">${t('autoUpdateInterval1h')}</option>
                <option value="10800">${t('autoUpdateInterval3h')}</option>
                <option value="21600">${t('autoUpdateInterval6h')}</option>
                <option value="43200">${t('autoUpdateInterval12h')}</option>
                <option value="86400">${t('autoUpdateInterval24h')}</option>
              </select>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-info">
              <div class="label">${t('autoUpdateNotify')}</div>
              <div class="desc">${t('autoUpdateNotifyDesc')}</div>
            </div>
            <div class="setting-control">
              <label class="toggle">
                <input type="checkbox" .checked=${this._settings.auto_update_notify ?? true}
                  @change=${e => this._onAutoUpdateNotify(e.target.checked)}>
                <span class="slider"></span>
              </label>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-info">
              <div class="label">${t('autoUpdateRestartTime')}</div>
              <div class="desc">${t('autoUpdateRestartTimeDesc')}</div>
            </div>
            <div class="setting-control">
              <input type="time" .value=${this._settings.auto_update_restart_time || ''}
                @change=${e => this._onAutoUpdateRestartTime(e.target.value)}
                style="padding:4px 8px;border-radius:8px;font-size:13px;border:1px solid var(--divider-color);background:var(--secondary-background-color);color:var(--primary-text-color);">
            </div>
          </div>
          <div class="setting-row" style="border-bottom:none;">
            <div class="setting-info">
              <div class="label">${t('autoUpdateRepos')}</div>
              <div class="desc">${t('autoUpdateReposDesc')}</div>
            </div>
          </div>
          <!-- Chips + button to open dialog -->
          ${(() => {
            const list = this._settings.auto_update_repos || [];
            return list.length === 0 ? html`
              <div style="padding:6px 0 4px;font-size:11px;color:var(--secondary-text-color);font-style:italic;">
                ${t('noReposAdded')}
              </div>
            ` : html`
              <div class="au-chips">
              ${list.map(fn => html`
                <span class="au-chip">
                  ${fn}
                  <button class="remove" @click=${(e) => { e.stopPropagation(); this._auToggleRepo(fn); }}>✕</button>
                </span>
              `)}
              </div>
            `;
          })()}
          <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0 8px;">
            <span style="font-size:11px;color:var(--secondary-text-color);">
              ${t('selectedCount', { n: (this._settings.auto_update_repos || []).length, total: this._installedRepos.length })}
            </span>
            <button class="btn btn-md primary" @click=${this._openAuDialog} ?disabled=${!this._installedLoaded || this._installedRepos.length === 0}>
              ${t('autoUpdateRepos')}
            </button>
          </div>
          <div class="setting-row" style="border-bottom:none;">
            <div class="setting-info">
              <div class="label" style="font-size:11px;color:var(--secondary-text-color);">
                ${this._auRunning ? html`<span style="color:var(--primary-color);">⟳ ${t('autoUpdateRunning')}</span>`
                  : this._auScheduled ? html`<span style="color:#4caf50;">● ${t('autoUpdateScheduled')}</span>`
                  : html`<span style="color:#999;">○ ${t('autoUpdateStopped')}</span>`}
              </div>
            </div>
            <div class="setting-control" style="display:flex;gap:6px;">
              <button class="btn btn-sm primary" @click=${this._triggerAutoUpdate} ?disabled=${this._auRunning}>
                ${t('autoUpdateTrigger')}
              </button>
              <button class="btn btn-sm" @click=${this._reloadAutoUpdateSettings}>
                ${t('autoUpdateReload')}
              </button>
            </div>
          </div>
        </div>

        <!-- Dialog modal for whitelist settings -->
        ${this._showAuDialog ? html`
        <div class="au-dialog-overlay" @click=${this._closeAuDialog}>
          <div class="au-dialog" @click=${e => e.stopPropagation()}>
            <div class="au-dialog-header">
              <span>${t('autoUpdateRepos')}</span>
              <button class="au-dialog-close" @click=${this._closeAuDialog}>✕</button>
            </div>
            <div class="au-dialog-body">
              <!-- Chips in dialog -->
              ${(() => {
                const list = this._auDialogWhitelist || [];
                return list.length === 0 ? html`
                  <div style="padding:4px 0 6px;font-size:11px;color:var(--secondary-text-color);font-style:italic;">
                    ${t('noReposSelected')}
                  </div>
                ` : html`
                  <div class="au-chips" style="padding-top:2px;">
                  ${list.map(fn => html`
                    <span class="au-chip">
                      ${fn}
                      <button class="remove" @click=${(e) => { e.stopPropagation(); this._dialogAuToggleRepo(fn); }}>✕</button>
                    </span>
                  `)}
                  </div>
                `;
              })()}
              <!-- Search -->
              <div style="padding:4px 0;">
                <input type="text" class="search-input" placeholder="${t('searchToAdd')}"
                  .value=${this._auFilter}
                  @input=${this._onAuFilterInput}
                  style="width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--divider-color);border-radius:6px;font-size:12px;background:var(--card-background-color);color:var(--primary-text-color);">
              </div>
              <!-- Candidate list -->
              ${!this._installedLoaded ? html`
                <div style="padding:12px;text-align:center;font-size:12px;color:var(--secondary-text-color);">
                  ${t('loadingRepos')}
                </div>
              ` : this._installedRepos.length === 0 ? html`
                <div style="padding:12px;text-align:center;font-size:12px;color:var(--secondary-text-color);">
                  ${t('noInstalledRepos')}
                </div>
              ` : this._dialogCandidates.length === 0 ? html`
                <div style="padding:12px;text-align:center;font-size:12px;color:var(--secondary-text-color);">
                  ${t('allInWhitelist')}
                </div>
              ` : html`
              <div class="scroll-list" style="max-height:240px;overflow-y:auto;">
                ${this._dialogPagedCandidates.map(r => html`
                  <div class="au-candidate-item" @click=${() => this._dialogAuToggleRepo(r.full_name)}>
                    <button class="add-btn" @click=${(e) => { e.stopPropagation(); this._dialogAuToggleRepo(r.full_name); }}>+</button>
                    <span style="flex:1;font-size:12px;">
                      <strong>${r.full_name}</strong>
                      <span style="margin-left:4px;font-size:10px;padding:1px 5px;border-radius:3px;background:var(--primary-color);color:#fff;">${r.category}</span>
                    </span>
                  </div>
                `)}
              </div>
              ${this._dialogTotalPages > 1 ? html`
              <div style="display:flex;align-items:center;justify-content:center;gap:8px;padding:6px 0 0;font-size:12px;">
                <button class="btn btn-xs" @click=${this._auPrevPage} ?disabled=${this._auPage <= 1}>${t('prevPage')}</button>
                <span style="color:var(--secondary-text-color);">${this._auPage} / ${this._dialogTotalPages}</span>
                <button class="btn btn-xs" @click=${this._auNextPage} ?disabled=${this._auPage >= this._dialogTotalPages}>${t('nextPage')}</button>
              </div>
              ` : ''}
              `}
              <!-- Summary + select all -->
              <div class="au-dialog-summary">
                ${t('selectedCount', { n: (this._auDialogWhitelist || []).length, total: this._installedRepos.length })}
              </div>
              <div style="display:flex;gap:6px;padding:2px 0 4px;">
                <button class="btn btn-xs" @click=${this._dialogAuSelectAll}>${t('selectAll')}</button>
                <button class="btn btn-xs" @click=${this._dialogAuDeselectAll}>${t('deselectAll')}</button>
              </div>
            </div>
            <div class="au-dialog-footer">
              <button class="btn" @click=${this._closeAuDialog}>${t('cancel')}</button>
              <button class="btn primary" @click=${this._saveAuDialog}>${t('save')}</button>
            </div>
          </div>
        </div>
        ` : ''}

        </div>

        <!-- 列3：🛠️ 维护 + 数据 + 依赖 -->
        <div class="config-col">
          <div class="section">
            <div class="section-title">
              <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
              ${t('settingsMaintenance')}
            </div>
            <div class="action-grid">
              <button class="btn" @click=${this._checkUpdates} ?disabled=${this._checkUpdatesRunning}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg>
                ${t('checkUpdatesNotify')}
              </button>
              <button class="btn" style="color:#ff9800;border-color:#ff9800;" @click=${this._reloadCore}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 4v6h6M23 20v-6h-6"/><path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15"/></svg>
                ${t('reloadHA')}
              </button>
              <button class="btn danger" @click=${this._checkAndRestart}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                ${t('restartHA')}
              </button>
              <button class="btn" style="color:#ff9800;border-color:#ff9800;" @click=${this._clearPanelCache}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"/></svg>
                ${t('clearCache')}
              </button>
            </div>
          </div>

          <div class="section">
            <div class="section-title">
              <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              ${t('exportBackup')}
            </div>
            <div class="backup-row">
              <button class="btn primary" @click=${this._export} ?disabled=${this._exporting}>
                ${this._exporting
                  ? html`<span class="spinner-sm" style="display:inline-block;width:14px;height:14px;border-width:2px;margin:0;"></span> ${t('exporting')}`
                  : html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> ${t('exportBtn')}`}
              </button>
              <button class="btn file-input" ?disabled=${this._importing}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                ${this._importing ? html`${t('importing')}` : html`${t('importBackup')}`}
                <input type="file" accept=".json" @change=${e => this._import(e)} />
              </button>
              <span style="font-size:11px;color:var(--secondary-text-color,#727272);">${t('importDesc')}</span>
            </div>
          </div>

          <div class="section">
            <div class="section-title">
              <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              ${t('depCheck')}
            </div>
            <div class="setting-row">
              <div class="setting-info">
                <div class="label">${t('depDesc')}</div>
              </div>
              <div class="setting-control">
                <button class="btn" @click=${this._checkDependencies} ?disabled=${this._depLoading}>
                  ${this._depLoading ? '⟳' : '🔗'} ${t('checkDep')}
                </button>
              </div>
            </div>
            ${this._depResults?.dependencies?.filter(d => d.has_issues).length > 0 ? html`
              <div style="margin-top:8px;font-size:12px;color:var(--secondary-text-color);">
                ${this._depResults.dependencies.filter(d => d.has_issues).map(d => html`
                  <div style="padding:4px 0;display:flex;gap:6px;align-items:center;">
                    <span style="color:#f44336;">✕</span> <span>${d.name}</span>
                    ${d.missing_dependencies?.length ? html`<span style="color:var(--secondary-text-color);">— ${t('depMissing')}: ${d.missing_dependencies.join(', ')}</span>` : ''}
                  </div>
                `)}
              </div>
            ` : this._depResults?.all_ok ? html`
              <div style="margin-top:8px;font-size:12px;color:#4caf50;">✅ ${t('depOk')}</div>
            ` : ''}
          </div>
        </div>

        </div> <!-- /config-col: 维护 -->
        </div> <!-- config-grid -->

        <div class="version">HACS Vision${this._version ? ` v${this._version}` : ''}</div>
      </div>
    `;
  }

  async _githubVerifyToken() {
    if (!this._githubTokenInput?.trim()) {
      this._githubVerifyMsg = t('githubTokenRequired') ;
      this._githubVerifyOk = false;
      return;
    }
    this._githubVerifying = true;
    this._githubVerifyMsg = '';
    try {
      
      const result = await api.verifyGitHubToken(this._githubTokenInput.trim());
      if (result?.ok) {
        this._githubUser = result.user;
        this._githubAvatar = result.avatar_url || '';
        this._githubTokenInput = '';
        this._githubVerifyMsg = t('githubVerifyResult', { user: result.user, remaining: result.rate_limit_remaining });
        this._githubVerifyOk = true;
        ConfigView._saveLoginCache(result.user, result.avatar_url || '');
        showToast(t('githubLoginSuccess', { user: result.user }), 'success');
      } else {
        this._githubVerifyMsg = result?.error || t('verifying');
        this._githubVerifyOk = false;
      }
    } catch(e) {
      this._githubVerifyMsg = t('errorPrefix', { action: t('verifying'), err: e.message });
      this._githubVerifyOk = false;
    }
    this._githubVerifying = false;
  }

  async _githubLogout() {
    try {
      await api.verifyGitHubToken('');
      this._githubUser = '';
      this._githubAvatar = '';
      this._githubVerifyMsg = t('loggedOut');
      this._githubVerifyOk = false;
      ConfigView._clearLoginCache();
      this._starredRepos = [];
      this._syncFavToStarResult = '';
      this._syncStarToFavResult = '';
      this._githubOAuthCode = '';
      this._githubOAuthDeviceCode = '';
      this._githubOAuthing = false;
      showToast(t('logoutGithub'), 'info');
    } catch(e) { /* ignore */ }
  }

  async _githubOAuthStart() {
    this._githubOAuthing = true;
    this._githubOAuthCode = '';
    this._githubOAuthDeviceCode = '';
    this._githubVerifyMsg = '';
    try {
      const result = await api.post('github/oauth/start', {});
      if (result?.user_code) {
        this._githubOAuthCode = result.user_code;
        this._githubOAuthDeviceCode = result.device_code;
        this._pollOAuth();
      } else {
        this._githubVerifyMsg = result?.error ;
        this._githubOAuthing = false;
      }
    } catch(e) {
      this._githubVerifyMsg = `${t('oauthError')}: ${e.message}`;
      this._githubOAuthing = false;
    }
  }

  async _pollOAuth() {
    // Stop when the user cancelled or the device code expired (~15 min).
    if (!this._githubOAuthDeviceCode || !this._githubOAuthing) return;
    this._oauthAttempts = (this._oauthAttempts || 0) + 1;
    if (this._oauthAttempts > 200) {
      this._githubOAuthing = false;
      this._githubOAuthCode = '';
      this._githubOAuthDeviceCode = '';
      this._githubVerifyMsg = t('oauthError') + ': timeout';
      return;
    }
    try {
      const result = await api.post('github/oauth/poll', {
        device_code: this._githubOAuthDeviceCode
      });
      if (result?.ok) {
        this._githubUser = result.user;
        this._githubAvatar = result.avatar_url || '';
        this._githubOAuthCode = '';
        this._githubOAuthDeviceCode = '';
        this._githubOAuthing = false;
        this._githubVerifyMsg = `${t('githubLoginSuccess', { user: result.user })} (OAuth)`;
        this._githubVerifyOk = true;
        ConfigView._saveLoginCache(result.user, result.avatar_url || '');
        showToast(t('githubLoginSuccess', { user: result.user }), 'success');
      } else if (result?.status === 'pending') {
        setTimeout(() => this._pollOAuth(), 3000);
      } else {
        this._githubVerifyMsg = result?.error ;
        this._githubOAuthing = false;
        this._githubOAuthCode = '';
      }
    } catch(e) {
      if (this._githubOAuthing) setTimeout(() => this._pollOAuth(), 5000);
    }
  }

  async _githubOAuthCancel() {
    this._githubOAuthing = false;
    this._githubOAuthCode = '';
    this._githubOAuthDeviceCode = '';
    this._oauthAttempts = 0;
    this._githubVerifyMsg = '';
  }

  async _syncFavToStar() {
    this._syncFavToStarResult = '';
    this._syncFavToStarring = true;
    try {
      const resp = await api.getFavorites();
      const favs = Array.isArray(resp) ? resp : (resp?.favorites || []);
      const valid = favs.filter(f => typeof f === 'string' && f.includes('/'));
      // Verify first: favorites that are already starred on GitHub are skipped —
      // re-starring everything wasted API calls on every sync run.
      const starStates = await Promise.allSettled(
        valid.map(repoId => api.checkStarred(repoId).then(r => !!r?.starred).catch(() => null))
      );
      const toStar = [];
      let alreadyStarred = 0;
      valid.forEach((repoId, i) => {
        const st = starStates[i];
        if (st.status === 'fulfilled' && st.value === true) {
          alreadyStarred++;
        } else {
          toStar.push(repoId);  // unstarred, or status unknown (verification failed) → star it
        }
      });
      const results = toStar.length
        ? await Promise.allSettled(toStar.map(repoId => api.starRepo(repoId)))
        : [];
      const ok = results.filter(r => r.status === 'fulfilled').length;
      const fail = results.filter(r => r.status === 'rejected').length;
      const skippedPart = alreadyStarred > 0 ? ` · ${t('syncAlreadyStarred', { n: alreadyStarred })}` : '';
      this._syncFavToStarResult = fail > 0
        ? t('syncResultPartial', { ok, fail }) + skippedPart
        : t('syncResultSuccess', { n: ok }) + skippedPart;
      if (fail > 0) {
        showToast(t('noPermissionMsg', { n: fail }), 'warning');
      }
    } catch(e) {
      this._syncFavToStarResult = t('errorPrefix', { action: t('syncFavToStar'), err: e.message });
      showToast(t('errorPrefix', { action: t('syncFavToStar'), err: e.message }), 'error');
    }
    this._syncFavToStarring = false;
  }

  async _syncStarToFav() {
    this._syncStarToFavResult = '';
    this._syncStarToFaving = true;
    try {
      // Backend intersect: only repos present in the HACS catalog become
      // favorites, and favorites pointing at non-installable repos are dropped.
      const result = await api.syncStarsToFavorites();
      const added = result?.added?.length || 0;
      const removed = result?.removed?.length || 0;
      if (added > 0) {
        this._syncStarToFavResult = removed > 0
          ? `${t('syncFavToStarAdded', { n: added })} (${t('syncCleaned', { n: removed })})`
          : t('syncFavToStarAdded', { n: added });
      } else if (removed > 0) {
        this._syncStarToFavResult = `${t('syncFavToStarNone')} (${t('syncCleaned', { n: removed })})`;
      } else {
        this._syncStarToFavResult = t('syncFavToStarNone');
      }
    } catch(e) {
      this._syncStarToFavResult = t('errorPrefix', { action: t('syncStarToFav'), err: e.message });
      showToast(t('errorPrefix', { action: t('syncStarToFav'), err: e.message }), 'error');
    }
    this._syncStarToFaving = false;
  }

  async _loadStarredRepos() {
    this._starredLoading = true;
    this._starredSyncResult = '';
    this._selectedStarred = {};
    try {
      const result = await api.listStarred();
      if (result?.repos) {
        this._starredRepos = result.repos;
        if (result.repos.length === 0) {
          
          showToast(t('noStarredRepos'), 'info');
        }
      } else {
        showToast(result?.error || t('loadFailedSimple'), 'error');
      }
    } catch(e) {
      showToast(t('errorPrefix', { action: t('loadStarred'), err: e.message }), 'error');
    }
    this._starredLoading = false;
  }

  async _refreshStarred() {
    this._starredRepos = [];
    await this._loadStarredRepos();
  }

  _toggleSelectStarred(fullName) {
    if (this._selectedStarred[fullName]) {
      this._selectedStarred = { ...this._selectedStarred };
      delete this._selectedStarred[fullName];
    } else {
      this._selectedStarred = { ...this._selectedStarred, [fullName]: true };
    }
  }

  _toggleSelectAllStarred(checked) {
    const filtered = this._starredRepos
      .filter(r => r.category && ConfigView._INSTALLABLE_CATEGORIES.includes(r.category) && !r.in_hacs)
      .filter(r => !this._starredFilter || r.full_name.toLowerCase().includes(this._starredFilter.toLowerCase()));
    if (checked) {
      const sel = {};
      filtered.forEach(r => sel[r.full_name] = true);
      this._selectedStarred = sel;
    } else {
      this._selectedStarred = {};
    }
  }

  async _syncSelectedStarred() {
    const selectedNames = Object.keys(this._selectedStarred);
    if (selectedNames.length === 0) return;
    this._starredSyncing = true;
    this._starredSyncResult = '';
    try {
      const reposToSync = this._starredRepos
        .filter(r => this._selectedStarred[r.full_name] && r.category && ConfigView._INSTALLABLE_CATEGORIES.includes(r.category) && !r.in_hacs)
        .map(r => ({
          full_name: r.full_name,
          category: r.category,
        }));
      if (reposToSync.length === 0) {
        this._starredSyncResult = t('noSelectedRepos');
        this._starredSyncing = false;
        return;
      }
      const result = await api.syncStarred(reposToSync);
      const results = result?.results || [];
      const ok = results.filter(r => r.success).length;
      const skipped = results.filter(r => r.skipped).length;
      const fail = results.filter(r => !r.success && !r.skipped).length;
      const failPart = fail ? t('failPartSuffix', { fail }) : '';
      const skipPart = skipped ? t('syncSkipped', { n: skipped }) : '';
      this._starredSyncResult = t('syncDoneResult', { ok, failPart }) + skipPart;
      showToast(t('addStarredToCustomList', { n: ok }), fail ? 'warning' : 'success');
    } catch(e) {
      this._starredSyncResult = t('errorPrefix', { action: t('syncing'), err: e.message });
      this._starredSyncFailed = true;
      showToast(t('errorPrefix', { action: t('syncing'), err: e.message }), 'error');
    }
    this._starredSyncing = false;
  }

  get _filteredSortedOrgRepos() {
    const q = (this._orgFilter || '').trim().toLowerCase();
    if (!q) return this._orgRepos;
    return [...this._orgRepos]
      .filter(r => r.full_name.toLowerCase().includes(q))
      .sort((a, b) => {
        const na = a.full_name.toLowerCase();
        const nb = b.full_name.toLowerCase();
        if (na === q && nb !== q) return -1;
        if (nb === q && na !== q) return 1;
        if (na.startsWith(q) && !nb.startsWith(q)) return -1;
        if (nb.startsWith(q) && !na.startsWith(q)) return 1;
        return na.length - nb.length;
      });
  }

  async _importHacsToken() {
    this._githubVerifying = true;
    this._githubVerifyMsg = '';
    try {
      
      const result = await api.importHacsToken();
      if (result?.ok) {
        this._githubUser = result.user;
        this._githubAvatar = result.avatar_url || '';
        this._githubVerifyMsg = t('tokenImported') ;
        this._githubVerifyOk = true;
        ConfigView._saveLoginCache(result.user, result.avatar_url || '');
        showToast(t('githubLoginSuccess', { user: result.user }), 'success');
      } else {
        showToast(result?.error || t('tokenImportFailed'), 'warning');
      }
    } catch(e) {
      this._githubVerifying = false;
      showToast(t('errorPrefix', { action: t('importFromHacs'), err: e.message }), 'error');
    }
    this._githubVerifying = false;
  }

  async _loadOrgRepos() {
    const org = this._orgInput?.trim();
    if (!org) {
      showToast(t('orgInputRequired'), 'warning');
      return;
    }
    this._orgLoading = true;
    this._orgRepos = [];
    this._selectedOrgRepos = {};
    this._orgSyncResult = '';
    try {
      const result = await api.listOrgRepos(org);
      if (result?.repos) {
        this._orgRepos = result.repos;
        if (result.repos.length === 0) {
          
          showToast(t('noOrgRepos'), 'info');
        }
      } else {
        showToast(result?.error || t('loadFailedSimple'), 'error');
      }
    } catch(e) {
      showToast(t('errorPrefix', { action: t('load'), err: e.message }), 'error');
    }
    this._orgLoading = false;
  }

  _toggleSelectOrgRepo(fullName) {
    if (this._selectedOrgRepos[fullName]) {
      const updated = { ...this._selectedOrgRepos };
      delete updated[fullName];
      this._selectedOrgRepos = updated;
    } else {
      this._selectedOrgRepos = { ...this._selectedOrgRepos, [fullName]: true };
    }
  }

  _toggleSelectAllOrgRepos(checked) {
    const filtered = this._orgRepos.filter(r => !this._orgFilter || r.full_name.toLowerCase().includes(this._orgFilter.toLowerCase()));
    if (checked) {
      const sel = {};
      filtered.forEach(r => sel[r.full_name] = true);
      this._selectedOrgRepos = sel;
    } else {
      this._selectedOrgRepos = {};
    }
  }

  async _syncSelectedOrgRepos() {
    const selectedNames = Object.keys(this._selectedOrgRepos);
    if (selectedNames.length === 0) return;
    this._orgSyncing = true;
    this._orgSyncResult = '';
    try {
      const reposToSync = this._orgRepos
        .filter(r => this._selectedOrgRepos[r.full_name])
        .map(r => ({
          full_name: r.full_name,
          category: r.category || 'integration',
        }));
      if (reposToSync.length === 0) {
        this._orgSyncResult = t('noSelectedRepos');
        this._orgSyncFailed = false;
        this._orgSyncing = false;
        return;
      }
      const result = await api.syncStarred(reposToSync);
      const results = result?.results || [];
      const ok = results.filter(r => r.success).length;
      const fail = results.filter(r => !r.success).length;
      const failPart = fail ? t('failPartSuffix', { fail }) : '';
      this._orgSyncResult = t('syncDoneResult', { ok, failPart });
      showToast(t('addReposToCustomList', { n: ok }), fail ? 'warning' : 'success');
    } catch(e) {
      this._orgSyncResult = t('errorPrefix', { action: t('syncing'), err: e.message });
      this._orgSyncFailed = true;
      showToast(t('errorPrefix', { action: t('syncing'), err: e.message }), 'error');
    }
    this._orgSyncing = false;
    this._checkUpdatesRunning = false;
    this._oauthAttempts = 0;
  }

  async _export() {
    this._exporting = true;
    try {
      const data = await api.exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hacs_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(t('exportSuccess'), 'success');
    } catch(e) {
      showToast(`${t('exportFailed')}: ${e.message}`, 'error');
    }
    this._exporting = false;
  }

  async _import(e) {
    const file = e.target?.files?.[0];
    if (!file) return;
    const ok = await ConfirmDialog.show(this, {
      message: t('importDesc'),
      confirmText: t('importBackup'),
      danger: true,
    });
    if (!ok) return;
    this._importing = true;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const result = await api.importBackup(data);
      
      if (result.success) {
        showToast(t('importSuccess'), 'success');
        this._load();
      } else {
        showToast(`${t('importFailed')}: ${result.error}`, 'error');
      }
    } catch(e) {
      showToast(`${t('importFailed')}: ${e.message}`, 'error');
    }
    this._importing = false;
    e.target.value = '';
  }

  async _checkUpdates() {
    this._checkUpdatesRunning = true;
    try {
      const result = await api.checkUpdatesWithNotify();
      if (result.success) {
        if (result.updates_found > 0) {
          showToast(t('updatesChecked', { n: result.updates_found }), 'success');
        } else {
          showToast(t('noUpdatesFound'), 'info');
        }
        if (result.notified) showToast(t('notifySent'), 'success');
      } else {
        showToast(`${t('checkFailed')}: ${result.error || 'unknown'}`, 'error');
      }
    } catch(e) {
      showToast(t('errorPrefix', { action: t('checkUpdates'), err: e.message }), 'error');
    }
    this._checkUpdatesRunning = false;
  }

  async _checkAndRestart() {
    const ok = await ConfirmDialog.show(this, {
      message: t('restartConfirm'),
      confirmText: t('restartHA'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.restartHA();
      showToast(t('haRestarting'), 'info');
    } catch(e) {
      showToast(`${t('restartFailed')}: ${e.message}`, 'error');
    }
  }

  async _clearPanelCache() {
    const { ConfirmDialog } = await import('../shared/confirm-dialog.js');
    const ok = await ConfirmDialog.show(this, {
      message: t('clearCacheConfirm'),
      confirmText: t('confirm'),
      danger: false,
    });
    if (!ok) return;
    try {
      // Try Cache Storage API (only available in secure contexts/HTTPS)
      if (typeof caches !== 'undefined' || typeof window.caches !== 'undefined') {
        const cacheApi = typeof caches !== 'undefined' ? caches : window.caches;
        const keys = await cacheApi.keys();
        await Promise.all(keys.map(k => cacheApi.delete(k)));
      }
      // Clear only HACS Vision localStorage keys (not all localStorage)
      const hacsKeys = Object.keys(localStorage).filter(k => k.startsWith('hacs_vision'));
      hacsKeys.forEach(k => localStorage.removeItem(k));
      showToast(t('clearCacheDone'), 'success');
      // Cache-busting reload: add a timestamp param to force fresh load
      setTimeout(() => { location.href = location.pathname + '?_t=' + Date.now(); }, 1500);
    } catch(e) {
      showToast(`${t('clearCache')}: ${e.message}`, 'error');
    }
  }

}

if (!customElements.get('config-view')) customElements.define('config-view', ConfigView);
