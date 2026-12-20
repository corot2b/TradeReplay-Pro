// Backframe Trading Journal View & Controller
// Inspired by MandoTrade/trading-journal-template + full Voice Note Studio + IndexedDB media storage.

import {
  QUICK_ASSETS, DIRECTIONS, OUTCOMES, RATINGS, SESSION_TAGS, EMOTIONS,
  DEFAULT_SETUP_TAGS, DEFAULT_MISTAKE_TAGS, JOURNAL_TEMPLATES,
  normalizeEntry, computeJournalStats, groupBreakdown, computeDataQuality,
  filterJournalEntries, buildJournalDraft, applyJournalTemplate,
  validateJournalEntry, mergeJournalBackup, buildCalendarMonth, monthLabel,
  formatDuration, formatMoney, formatShortDate, todayDateString, unique,
} from './journal-core.js';
import {
  VoiceNoteRecorder, saveAudioBlob, getAudioBlob, deleteAudioBlob,
  saveScreenshot, getScreenshot, deleteScreenshot, deleteEntryMedia,
  compressImageFile, exportMediaBundle, importMediaBundle,
} from './journal-media.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const J_ICO = {
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  next: '<path d="M9 6l6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
};
const jIcon = (name, size = 14) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${J_ICO[name] || ''}</svg>`;

function renderEquitySvg(points = []) {
  if (!points.length) {
    return `<div class="bfj-equity-empty"><strong>No closed trades logged yet</strong><span>Log a trade with P&amp;L to plot your journal equity curve, drawdown, and streaks.</span></div>`;
  }
  const vals = [0, ...points.map((p) => p.equity)];
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = Math.max(1, max - min);
  const W = 680;
  const H = 200;
  const padX = 10;
  const padY = 18;
  const stepX = vals.length > 1 ? (W - padX * 2) / (vals.length - 1) : 0;
  const toY = (v) => padY + ((max - v) / span) * (H - padY * 2);
  const coords = vals.map((v, i) => [padX + i * stepX, toY(v)]);
  const line = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const zeroY = toY(0);
  const area = `${line} L${coords[coords.length - 1][0].toFixed(1)},${zeroY.toFixed(1)} L${coords[0][0].toFixed(1)},${zeroY.toFixed(1)} Z`;
  const finalVal = vals[vals.length - 1];
  const color = finalVal >= 0 ? 'var(--up)' : 'var(--down)';
  const last = coords[coords.length - 1];
  return `
    <svg class="bfj-equity-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Journal equity curve">
      <line x1="${padX}" y1="${zeroY.toFixed(1)}" x2="${W - padX}" y2="${zeroY.toFixed(1)}" stroke="var(--border)" stroke-dasharray="4 4"/>
      <path d="${area}" fill="${color}" fill-opacity="0.12"/>
      <path d="${line}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="4" fill="${color}"/>
    </svg>`;
}

const BREAKDOWN_DIMS = [
  { id: 'setupTag', label: 'Setups' },
  { id: 'mistakeTag', label: 'Mistakes' },
  { id: 'emotion', label: 'Emotions' },
  { id: 'sessionTag', label: 'Sessions' },
  { id: 'direction', label: 'Direction' },
  { id: 'pair', label: 'Markets' },
  { id: 'rating', label: 'Ratings' },
  { id: 'playbook', label: 'Playbooks' },
  { id: 'weekday', label: 'Weekday' },
];

export class JournalController {
  constructor({ getEntries, saveEntries, getStrategies, askConfirmFn }) {
    this.getEntries = getEntries;
    this.saveEntries = saveEntries;
    this.getStrategies = getStrategies || (() => []);
    this.askConfirmFn = askConfirmFn;

    this.tab = 'overview'; // overview | log | calendar | breakdowns | editor
    this.bdDim = 'setupTag';
    this.filters = { search: '', outcome: 'all', direction: 'all', session: 'all', media: 'all', sort: 'newest', date: '' };
    const now = new Date();
    this.calYear = now.getFullYear();
    this.calMonth = now.getMonth();

    this.draft = null;
    this.editingId = null;
    this.notice = null; // { kind: 'ok'|'error', text }
    this.shotUrls = new Map(); // id -> dataUrl cache
    this.audioUrls = new Map(); // id -> objectUrl cache
    this.audioEls = new Map(); // id -> HTMLAudioElement
    this.playingId = null;
    this.audioSpeed = 1;

    this.recorder = null;
    this.recMode = null; // 'quick' | 'editor'
    this.recSeconds = 0;
    this.recLevels = Array(20).fill(0.15);
    this.recTranscript = '';
    this.host = null;
  }

  emptyDraft(prefillPair = '') {
    return normalizeEntry({
      id: `j-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date: todayDateString(),
      pair: prefillPair,
      direction: 'Long',
      outcome: '',
      pnl: '',
      rr: '',
      rating: '',
      sessionTag: '',
      playbook: '',
      emotion: '',
      followedPlanScore: null,
      entryTime: '',
      exitTime: '',
      setupTags: [],
      mistakeTags: [],
      note: '',
      transcript: '',
      voiceNotes: [],
      screenshots: [],
      reviewStatus: 'draft',
      draftSections: null,
    });
  }

  openEditor(entryId = null, prefillPair = '') {
    this._stopRecorderSilent();
    if (entryId) {
      const found = (this.getEntries() || []).find((x) => String(x.id) === String(entryId));
      this.draft = found ? normalizeEntry(structuredClone(found)) : this.emptyDraft(prefillPair);
      this.editingId = found ? String(found.id) : null;
    } else {
      this.draft = this.emptyDraft(prefillPair);
      this.editingId = null;
    }
    this.tab = 'editor';
    this.notice = null;
    this.render();
    if (this.draft.screenshots.length) this._hydrateScreenshots();
  }

  _stopRecorderSilent() {
    if (this.recorder) {
      this.recorder.cancel();
      this.recorder = null;
    }
    this.recMode = null;
    this.recSeconds = 0;
    this.recTranscript = '';
  }

  stopAudio() {
    if (this.playingId && this.audioEls.has(this.playingId)) {
      const el = this.audioEls.get(this.playingId);
      try { el.pause(); } catch {}
    }
    this.playingId = null;
  }

  destroy() {
    this._stopRecorderSilent();
    this.stopAudio();
    for (const url of this.audioUrls.values()) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    this.audioUrls.clear();
    this.audioEls.clear();
  }

  setNotice(kind, text) {
    this.notice = text ? { kind, text } : null;
    if (this.host) this._renderNotice();
  }

  _renderNotice() {
    if (!this.host) return;
    const slot = this.host.querySelector('[data-bfj-notice]');
    if (!slot) return;
    if (!this.notice) { slot.innerHTML = ''; return; }
    slot.innerHTML = `<div class="bfj-status-line ${this.notice.kind === 'error' ? 'is-error' : 'is-ok'}"><span>${esc(this.notice.text)}</span><button type="button" class="bfj-ico-btn" data-bfj-act="clear-notice" aria-label="Dismiss">${jIcon('close', 13)}</button></div>`;
  }

  mount(host, { prefillPair = '' } = {}) {
    this.host = host;
    if (prefillPair) {
      this.openEditor(null, prefillPair);
      return;
    }
    this.render();
  }

  render() {
    if (!this.host) return;
    const entries = (this.getEntries() || []).map(normalizeEntry);
    const stats = computeJournalStats(entries);
    const isEditor = this.tab === 'editor' && this.draft;

    this.host.innerHTML = `
      <div class="bfj-root">
        <header class="bfj-head">
          <div class="bfj-head-left">
            <span class="bfj-kicker">Local-first · Voice &amp; chart proof</span>
            <h1 class="bfj-title">Trade Journal</h1>
            <p class="bfj-subtitle">Review execution, psychology, voice memos, and setups with zero cloud lock-in.</p>
          </div>
          <div class="bfj-head-actions">
            ${isEditor ? `<button type="button" class="bfj-btn" data-bfj-act="back-log">${jIcon('back', 14)}<span>Back to Journal</span></button>` : `
              <button type="button" class="bfj-btn" data-bfj-act="import">${jIcon('upload', 14)}<span>Import</span></button>
              <button type="button" class="bfj-btn" data-bfj-act="export">${jIcon('download', 14)}<span>Export</span></button>
              <button type="button" class="bfj-btn is-primary" data-bfj-act="new">${jIcon('plus', 14)}<span>New Entry</span></button>
            `}
            <input type="file" accept="application/json,.json" hidden data-bfj-import-input>
          </div>
        </header>

        <div data-bfj-notice></div>

        ${isEditor ? '' : `
          <nav class="bfj-tabs" role="tablist" aria-label="Journal views">
            <button type="button" role="tab" class="bfj-tab ${this.tab === 'overview' ? 'is-active' : ''}" data-bfj-tab="overview">Overview</button>
            <button type="button" role="tab" class="bfj-tab ${this.tab === 'log' ? 'is-active' : ''}" data-bfj-tab="log">Log <span class="bfj-tab-count">${entries.length}</span></button>
            <button type="button" role="tab" class="bfj-tab ${this.tab === 'calendar' ? 'is-active' : ''}" data-bfj-tab="calendar">Calendar</button>
            <button type="button" role="tab" class="bfj-tab ${this.tab === 'breakdowns' ? 'is-active' : ''}" data-bfj-tab="breakdowns">Breakdowns</button>
          </nav>
        `}

        <div data-bfj-body>
          ${isEditor ? this._renderEditorHtml()
            : this.tab === 'log' ? this._renderLogHtml(entries)
            : this.tab === 'calendar' ? this._renderCalendarHtml(stats)
            : this.tab === 'breakdowns' ? this._renderBreakdownsHtml(entries)
            : this._renderOverviewHtml(entries, stats)}
        </div>
      </div>`;

    this._renderNotice();
    this._bindEvents();
    if (isEditor) this._hydrateScreenshots();
  }

  _waveHtml(live = false) {
    return `<div class="bfj-wave ${live ? 'is-live' : ''}" data-bfj-wave>${this.recLevels.map((v) => `<i style="height:${Math.round(5 + v * 22)}px"></i>`).join('')}</div>`;
  }

  _renderOverviewHtml(entries, stats) {
    const quality = computeDataQuality(entries);
    const recent = entries.slice(0, 6);
    const isQuickRec = this.recMode === 'quick';
    const pf = stats.profitFactor === Infinity ? '∞' : stats.profitFactor.toFixed(2);
    const wr = stats.decidedTrades ? `${stats.winRate.toFixed(1)}%` : '—';

    return `
      <section class="bfj-kpi-row" aria-label="Journal metrics">
        <div class="bfj-kpi">
          <span class="bfj-kpi-lbl">Net P&amp;L</span>
          <strong class="bfj-kpi-val ${stats.netPnl > 0 ? 'is-up' : stats.netPnl < 0 ? 'is-down' : ''}">${formatMoney(stats.netPnl, { signed: true })}</strong>
          <span class="bfj-kpi-sub">${stats.totalTrades} closed trades · ${stats.tradingDays} days</span>
        </div>
        <div class="bfj-kpi">
          <span class="bfj-kpi-lbl">Win Rate</span>
          <strong class="bfj-kpi-val">${wr}</strong>
          <span class="bfj-kpi-sub">${stats.wins}W · ${stats.losses}L · ${stats.breakeven}BE</span>
        </div>
        <div class="bfj-kpi">
          <span class="bfj-kpi-lbl">Expectancy</span>
          <strong class="bfj-kpi-val ${stats.expectancy > 0 ? 'is-up' : stats.expectancy < 0 ? 'is-down' : ''}">${stats.totalTrades ? formatMoney(stats.expectancy, { signed: true }) : '—'}</strong>
          <span class="bfj-kpi-sub">Avg RR ${stats.avgRR ? `${stats.avgRR.toFixed(2)}R` : '—'}</span>
        </div>
        <div class="bfj-kpi">
          <span class="bfj-kpi-lbl">Profit Factor</span>
          <strong class="bfj-kpi-val">${stats.totalTrades ? pf : '—'}</strong>
          <span class="bfj-kpi-sub">Max DD ${formatMoney(stats.maxDrawdown)}</span>
        </div>
        <div class="bfj-kpi">
          <span class="bfj-kpi-lbl">Voice &amp; Proof</span>
          <strong class="bfj-kpi-val">${stats.voiceCount}<small style="font-size:13px;color:var(--muted)"> / ${stats.shotCount}</small></strong>
          <span class="bfj-kpi-sub">${stats.voiceCount} voice · ${stats.shotCount} screenshots</span>
        </div>
      </section>

      <section class="bfj-voice-strip ${isQuickRec ? 'is-recording' : ''}" aria-label="Quick voice note">
        <div class="bfj-voice-strip-info">
          <button type="button" class="bfj-mic-circle ${isQuickRec ? 'is-recording' : ''}" data-bfj-act="${isQuickRec ? 'stop-quick-rec' : 'start-quick-rec'}" aria-label="${isQuickRec ? 'Stop recording' : 'Record voice journal note'}">
            ${jIcon(isQuickRec ? 'stop' : 'mic', 17)}
          </button>
          <div class="bfj-voice-copy">
            <strong>${isQuickRec ? 'Recording voice memo…' : 'Quick Voice Memo'}</strong>
            <span data-bfj-rec-caption>${esc(isQuickRec ? (this.recTranscript || 'Speak freely — live transcript saves automatically.') : 'Tap the mic right after a trade. Audio saves locally in your browser with transcript.')}</span>
          </div>
        </div>
        ${isQuickRec ? `${this._waveHtml(true)}<span class="bfj-rec-timer" data-bfj-rec-timer>${formatDuration(this.recSeconds)}</span>` : ''}
        <div class="bfj-voice-controls">
          ${isQuickRec ? `
            <button type="button" class="bfj-btn is-sm" data-bfj-act="cancel-rec">Cancel</button>
            <button type="button" class="bfj-btn is-sm is-rec" data-bfj-act="stop-quick-rec">${jIcon('stop', 12)}<span>Save Memo</span></button>
          ` : `
            <button type="button" class="bfj-btn is-sm" data-bfj-act="start-quick-rec">${jIcon('mic', 13)}<span>Record Now</span></button>
            <button type="button" class="bfj-btn is-sm" data-bfj-act="new">${jIcon('plus', 13)}<span>Full Trade Review</span></button>
          `}
        </div>
      </section>

      <div class="bfj-overview-grid">
        <section>
          <div class="bfj-panel-head">
            <h2>Equity curve</h2>
            <span>${stats.totalTrades ? `Streak: ${stats.currentStreak > 0 ? `+${stats.currentStreak}W` : stats.currentStreak < 0 ? `${stats.currentStreak}L` : '0'}` : 'Waiting for trades'}</span>
          </div>
          <div class="bfj-equity-wrap">${renderEquitySvg(stats.equity)}</div>
        </section>

        <section>
          <div class="bfj-panel-head">
            <h3>Journal quality</h3>
            <span>${stats.reviewedCount}/${entries.length} reviewed</span>
          </div>
          <div class="bfj-quality-list">
            ${quality.map((q) => `
              <div class="bfj-q-item">
                <div class="bfj-q-top"><strong>${esc(q.label)}</strong><span>${Math.round(q.pct)}% · ${esc(q.detail)}</span></div>
                <div class="bfj-q-track"><b style="width:${Math.round(q.pct)}%"></b></div>
              </div>`).join('')}
          </div>
        </section>
      </div>

      <section>
        <div class="bfj-panel-head">
          <h2>Recent entries</h2>
          <button type="button" class="bfj-btn is-sm" data-bfj-tab="log">View all ${entries.length}</button>
        </div>
        ${recent.length ? this._renderLedgerRows(recent) : `<div class="bfj-empty">No journal entries yet. Record a voice memo or log your first trade review.</div>`}
      </section>`;
  }

  _renderLogHtml(entries) {
    const filtered = filterJournalEntries(entries, this.filters);
    return `
      <div class="bfj-toolbar">
        <label class="bfj-search">${jIcon('search', 14)}<input type="search" placeholder="Search pairs, notes, transcripts, setups…" value="${esc(this.filters.search)}" data-bfj-filter="search"></label>
        <div class="bfj-filters">
          ${this.filters.date ? `<button type="button" class="bfj-btn is-sm" data-bfj-act="clear-date">${esc(formatShortDate(this.filters.date))} ×</button>` : ''}
          <select class="bfj-select" data-bfj-filter="outcome" aria-label="Filter by outcome">
            <option value="all">All outcomes</option>
            ${['Win', 'Loss', 'BE', 'Missed', 'No Trade', 'Note'].map((o) => `<option value="${o}" ${this.filters.outcome === o ? 'selected' : ''}>${o}</option>`).join('')}
          </select>
          <select class="bfj-select" data-bfj-filter="direction" aria-label="Filter by direction">
            <option value="all">All directions</option>
            ${DIRECTIONS.map((d) => `<option value="${d}" ${this.filters.direction === d ? 'selected' : ''}>${d}</option>`).join('')}
          </select>
          <select class="bfj-select" data-bfj-filter="media" aria-label="Filter by media">
            <option value="all" ${this.filters.media === 'all' ? 'selected' : ''}>All entries</option>
            <option value="voice" ${this.filters.media === 'voice' ? 'selected' : ''}>With voice notes</option>
            <option value="shots" ${this.filters.media === 'shots' ? 'selected' : ''}>With screenshots</option>
            <option value="unreviewed" ${this.filters.media === 'unreviewed' ? 'selected' : ''}>Needs review</option>
          </select>
          <select class="bfj-select" data-bfj-filter="sort" aria-label="Sort entries">
            <option value="newest" ${this.filters.sort === 'newest' ? 'selected' : ''}>Newest</option>
            <option value="oldest" ${this.filters.sort === 'oldest' ? 'selected' : ''}>Oldest</option>
            <option value="pnl-desc" ${this.filters.sort === 'pnl-desc' ? 'selected' : ''}>Highest P&amp;L</option>
            <option value="pnl-asc" ${this.filters.sort === 'pnl-asc' ? 'selected' : ''}>Lowest P&amp;L</option>
            <option value="rr-desc" ${this.filters.sort === 'rr-desc' ? 'selected' : ''}>Highest RR</option>
          </select>
        </div>
      </div>

      <div>
        <div class="bfj-ledger-cols">
          <span>Entry &amp; tags</span>
          <span>Date</span>
          <span>Session</span>
          <span class="num">RR / Rating</span>
          <span class="num">Net P&amp;L</span>
          <span class="num">Voice &amp; Actions</span>
        </div>
        ${filtered.length ? this._renderLedgerRows(filtered) : `<div class="bfj-empty">No entries match your filters.</div>`}
      </div>`;
  }

  _renderLedgerRows(rows) {
    return rows.map((e) => {
      const outcomeCls = e.computedOutcome === 'Win' ? 'is-win' : e.computedOutcome === 'Loss' ? 'is-loss' : '';
      const firstVoice = e.voiceNotes[0];
      const tagSummary = [...e.setupTags.slice(0, 2), ...e.mistakeTags.slice(0, 1)].join(' · ');
      const excerpt = (e.note || e.transcript || firstVoice?.transcript || '').replace(/\s+/g, ' ').slice(0, 96);
      const isPlaying = firstVoice && this.playingId === firstVoice.id;
      return `
        <div class="bfj-ledger-row">
          <div class="bfj-row-main" data-bfj-edit="${esc(e.id)}">
            <span class="bfj-row-title">${esc(e.title)}</span>
            <span class="bfj-row-meta">
              <span class="${outcomeCls}">${esc(e.computedOutcome)}</span>
              ${e.direction ? `<span>· ${esc(e.direction)}</span>` : ''}
              ${e.emotion ? `<span>· ${esc(e.emotion)}</span>` : ''}
              ${tagSummary ? `<span class="is-accent">· ${esc(tagSummary)}</span>` : ''}
              ${e.screenshots.length ? `<span>· ${e.screenshots.length} shot${e.screenshots.length > 1 ? 's' : ''}</span>` : ''}
            </span>
            ${excerpt ? `<span class="bfj-row-excerpt">${esc(excerpt)}</span>` : ''}
          </div>
          <div class="bfj-ledger-cell">${esc(formatShortDate(e.date, e.at))}<small>${esc(e.reviewStatus === 'reviewed' ? 'Reviewed' : 'Draft')}</small></div>
          <div class="bfj-ledger-cell">${esc(e.sessionTag || '—')}<small>${esc(e.playbook || '')}</small></div>
          <div class="bfj-ledger-num">${e.rr ? `${esc(e.rr)}R` : '—'}<small>${esc(e.rating || '')}</small></div>
          <div class="bfj-ledger-num ${e.pnlValue > 0 ? 'is-up' : e.pnlValue < 0 ? 'is-down' : ''}">${e.pnlValue !== null ? formatMoney(e.pnlValue, { signed: true }) : '—'}</div>
          <div class="bfj-ledger-acts">
            ${firstVoice ? `<button type="button" class="bfj-voice-chip ${isPlaying ? 'is-playing' : ''}" data-bfj-play="${esc(firstVoice.id)}" title="${isPlaying ? 'Pause voice memo' : 'Play voice memo'}">${jIcon(isPlaying ? 'pause' : 'play', 11)}<span>${formatDuration(firstVoice.durationSec)}</span></button>` : ''}
            <button type="button" class="bfj-ico-btn" data-bfj-edit="${esc(e.id)}" title="Open & edit" aria-label="Edit entry">${jIcon('edit', 14)}</button>
            <button type="button" class="bfj-ico-btn is-danger" data-bfj-del="${esc(e.id)}" title="Delete entry" aria-label="Delete entry">${jIcon('trash', 14)}</button>
          </div>
        </div>`;
    }).join('');
  }

  _renderCalendarHtml(stats) {
    const cells = buildCalendarMonth(this.calYear, this.calMonth, stats.byDay);
    const monthPrefix = `${this.calYear}-${String(this.calMonth + 1).padStart(2, '0')}`;
    const monthDays = Object.values(stats.byDay).filter((d) => d.date.startsWith(monthPrefix));
    const monthPnl = monthDays.reduce((s, d) => s + d.netPnl, 0);
    const monthTrades = monthDays.reduce((s, d) => s + d.trades, 0);

    return `
      <div class="bfj-cal-head">
        <div class="bfj-cal-nav">
          <button type="button" class="bfj-ico-btn" data-bfj-act="cal-prev" aria-label="Previous month">${jIcon('back', 16)}</button>
          <h2>${esc(monthLabel(this.calYear, this.calMonth))}</h2>
          <button type="button" class="bfj-ico-btn" data-bfj-act="cal-next" aria-label="Next month">${jIcon('next', 16)}</button>
        </div>
        <div style="font-size:13px;color:var(--muted)">
          Month P&amp;L: <strong class="${monthPnl > 0 ? 'is-up' : monthPnl < 0 ? 'is-down' : ''}" style="font-family:var(--mono);color:${monthPnl > 0 ? 'var(--up)' : monthPnl < 0 ? 'var(--down)' : 'var(--text-strong)'}">${formatMoney(monthPnl, { signed: true })}</strong> · ${monthTrades} trades · ${monthDays.length} active days
        </div>
      </div>
      <div class="bfj-cal-dow">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<span>${d}</span>`).join('')}</div>
      <div class="bfj-cal-grid">
        ${cells.map((c) => {
          if (!c) return '<div class="bfj-cal-cell is-empty"></div>';
          const cls = c.stat ? (c.stat.netPnl > 0 ? 'is-win' : c.stat.netPnl < 0 ? 'is-loss' : 'is-be') : '';
          return `
            <button type="button" class="bfj-cal-cell ${cls}" data-bfj-cal-date="${c.date}">
              <span class="bfj-cal-day">${c.day}</span>
              ${c.stat ? `<span class="bfj-cal-pnl">${formatMoney(c.stat.netPnl, { signed: true })}</span><span class="bfj-cal-sub">${c.stat.trades} trade${c.stat.trades > 1 ? 's' : ''} · ${c.stat.wins}W/${c.stat.losses}L</span>` : ''}
            </button>`;
        }).join('')}
      </div>`;
  }

  _renderBreakdownsHtml(entries) {
    const groups = groupBreakdown(entries, this.bdDim);
    const maxAbs = Math.max(1, ...groups.map((g) => Math.abs(g.stats.netPnl)));
    return `
      <div class="bfj-bd-tabs">
        ${BREAKDOWN_DIMS.map((d) => `<button type="button" class="bfj-bd-pill ${this.bdDim === d.id ? 'is-active' : ''}" data-bfj-bd="${d.id}">${esc(d.label)}</button>`).join('')}
      </div>
      ${groups.length ? `
        <div class="bfj-bd-list">
          ${groups.map((g) => {
            const pct = Math.max(4, Math.round((Math.abs(g.stats.netPnl) / maxAbs) * 100));
            const cls = g.stats.netPnl > 0 ? 'is-up' : g.stats.netPnl < 0 ? 'is-down' : '';
            return `
              <div class="bfj-bd-row">
                <span class="bfj-bd-label">${esc(g.label)}</span>
                <div class="bfj-bd-bar"><b class="${cls}" style="width:${pct}%"></b></div>
                <span class="bfj-bd-stat">${g.trades} trd</span>
                <span class="bfj-bd-stat">${g.stats.decidedTrades ? `${g.stats.winRate.toFixed(0)}%` : '—'}</span>
                <span class="bfj-bd-stat ${cls}">${formatMoney(g.stats.netPnl, { signed: true })}</span>
              </div>`;
          }).join('')}
        </div>` : `<div class="bfj-empty">Log trades with P&amp;L and tags to unlock performance breakdowns.</div>`}`;
  }

  _renderEditorHtml() {
    const d = this.draft;
    const strategies = (this.getStrategies() || []).map((s) => s?.name).filter(Boolean);
    const isRec = this.recMode === 'editor';
    const isPaused = isRec && this.recorder?.state === 'paused';

    return `
      <div class="bfj-editor">
        <div class="bfj-ed-col">
          <section class="bfj-ed-section">
            <h3>Trade details</h3>
            <div class="bfj-field-grid">
              <label class="bfj-field">Pair / Symbol<input data-bfj-inp="pair" placeholder="e.g. BTCUSDT" value="${esc(d.pair)}"></label>
              <label class="bfj-field">Date<input type="date" data-bfj-inp="date" value="${esc(d.date)}"></label>
              <label class="bfj-field">Direction
                <select data-bfj-inp="direction">
                  <option value="">Unspecified</option>
                  ${DIRECTIONS.map((v) => `<option value="${v}" ${d.direction === v ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </label>
              <label class="bfj-field">Outcome
                <select data-bfj-inp="outcome">
                  <option value="">Auto from P&amp;L / Note</option>
                  ${OUTCOMES.map((v) => `<option value="${v}" ${d.outcome === v ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </label>
              <label class="bfj-field">P&amp;L ($)<input data-bfj-inp="pnl" placeholder="e.g. 420 or -150" value="${esc(d.pnl)}"></label>
              <label class="bfj-field">Risk : Reward (R)<input data-bfj-inp="rr" placeholder="e.g. 2.5" value="${esc(d.rr)}"></label>
              <label class="bfj-field">Entry Time<input type="time" data-bfj-inp="entryTime" value="${esc(d.entryTime)}"></label>
              <label class="bfj-field">Exit Time<input type="time" data-bfj-inp="exitTime" value="${esc(d.exitTime)}"></label>
              <label class="bfj-field">Rating
                <select data-bfj-inp="rating">
                  <option value="">Unrated</option>
                  ${RATINGS.map((v) => `<option value="${v}" ${d.rating === v ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </label>
              <label class="bfj-field">Session
                <select data-bfj-inp="sessionTag">
                  <option value="">None</option>
                  ${SESSION_TAGS.map((v) => `<option value="${v}" ${d.sessionTag === v ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </label>
              <label class="bfj-field">Emotion
                <select data-bfj-inp="emotion">
                  <option value="">None</option>
                  ${EMOTIONS.map((v) => `<option value="${v}" ${d.emotion === v ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
              </label>
              <label class="bfj-field">Playbook / Strategy
                <select data-bfj-inp="playbook">
                  <option value="">None</option>
                  ${unique([...strategies, d.playbook]).map((v) => `<option value="${esc(v)}" ${d.playbook === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}
                </select>
              </label>
            </div>
            <div class="bfj-chip-group">
              ${QUICK_ASSETS.map((a) => `<button type="button" class="bfj-chip ${d.pair === a ? 'is-on' : ''}" data-bfj-pair="${a}">${a}</button>`).join('')}
            </div>
          </section>

          <section class="bfj-ed-section">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
              <h3>Messy note &amp; templates</h3>
              <div class="bfj-chip-group">
                ${JOURNAL_TEMPLATES.map((t) => `<button type="button" class="bfj-chip" data-bfj-tpl="${t.id}">+ ${esc(t.label)}</button>`).join('')}
              </div>
            </div>
            <label class="bfj-field">
              <textarea rows="6" data-bfj-inp="note" placeholder="Write raw thoughts: HTF bias, liquidity sweep, entry trigger, stop management, emotions, what worked, and what to fix…">${esc(d.note)}</textarea>
            </label>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <button type="button" class="bfj-btn is-sm" data-bfj-act="gen-draft">${jIcon('spark', 13)}<span>Generate Structured Review</span></button>
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--muted);cursor:pointer;margin-left:auto">
                <input type="checkbox" data-bfj-inp="reviewed" ${d.reviewStatus === 'reviewed' ? 'checked' : ''}> Mark as reviewed
              </label>
            </div>
          </section>

          <section class="bfj-ed-section">
            <h3>Setup tags</h3>
            <div class="bfj-chip-group">
              ${unique([...DEFAULT_SETUP_TAGS, ...d.setupTags]).map((t) => `<button type="button" class="bfj-chip ${d.setupTags.includes(t) ? 'is-on' : ''}" data-bfj-tag-setup="${esc(t)}">${esc(t)}</button>`).join('')}
            </div>
            <h3 style="margin-top:8px">Mistake tags</h3>
            <div class="bfj-chip-group">
              ${unique([...DEFAULT_MISTAKE_TAGS, ...d.mistakeTags]).map((t) => `<button type="button" class="bfj-chip is-mistake ${d.mistakeTags.includes(t) ? 'is-on' : ''}" data-bfj-tag-mistake="${esc(t)}">${esc(t)}</button>`).join('')}
            </div>
          </section>

          ${d.draftSections ? `
            <section class="bfj-ed-section">
              <h3>Structured review draft</h3>
              <div class="bfj-draft-grid">
                ${Object.entries(d.draftSections).map(([title, body]) => `
                  <div class="bfj-draft-block"><h4>${esc(title)}</h4><pre>${esc(body)}</pre></div>
                `).join('')}
              </div>
            </section>` : ''}
        </div>

        <aside class="bfj-ed-col">
          <section class="bfj-ed-section">
            <h3>Voice Note Studio</h3>
            <div class="bfj-voice-strip ${isRec ? 'is-recording' : ''}" style="padding:14px">
              <div class="bfj-voice-strip-info" style="flex:1 1 100%">
                <button type="button" class="bfj-mic-circle ${isRec ? 'is-recording' : ''}" data-bfj-act="${isRec ? 'stop-ed-rec' : 'start-ed-rec'}" aria-label="${isRec ? 'Stop recording' : 'Start voice note'}">
                  ${jIcon(isRec ? 'stop' : 'mic', 17)}
                </button>
                <div class="bfj-voice-copy">
                  <strong>${isRec ? (isPaused ? 'Paused' : 'Recording…') : 'Record voice memo'}</strong>
                  <span data-bfj-rec-caption>${esc(isRec ? (this.recTranscript || 'Listening for speech…') : 'Audio + live transcript saved locally')}</span>
                </div>
                ${isRec ? `<span class="bfj-rec-timer" data-bfj-rec-timer>${formatDuration(this.recSeconds)}</span>` : ''}
              </div>
              ${isRec ? this._waveHtml(!isPaused) : ''}
              <div class="bfj-voice-controls" style="width:100%">
                ${isRec ? `
                  <button type="button" class="bfj-btn is-sm" data-bfj-act="${isPaused ? 'resume-rec' : 'pause-rec'}">${jIcon(isPaused ? 'play' : 'pause', 12)}<span>${isPaused ? 'Resume' : 'Pause'}</span></button>
                  <button type="button" class="bfj-btn is-sm is-rec" data-bfj-act="stop-ed-rec">${jIcon('stop', 12)}<span>Stop &amp; Attach</span></button>
                  <button type="button" class="bfj-btn is-sm" data-bfj-act="cancel-rec">Discard</button>
                ` : `
                  <button type="button" class="bfj-btn is-sm is-primary" data-bfj-act="start-ed-rec">${jIcon('mic', 12)}<span>Start Recording</span></button>
                  <button type="button" class="bfj-btn is-sm" data-bfj-act="upload-audio">${jIcon('upload', 12)}<span>Upload Audio</span></button>
                  <input type="file" accept="audio/*" hidden data-bfj-audio-input>
                `}
              </div>
            </div>

            <div class="bfj-audio-list">
              ${d.voiceNotes.length ? d.voiceNotes.map((v) => {
                const isPlaying = this.playingId === v.id;
                return `
                  <div class="bfj-audio-card" data-bfj-audio-card="${esc(v.id)}">
                    <div class="bfj-audio-top">
                      <button type="button" class="bfj-audio-play" data-bfj-play="${esc(v.id)}" aria-label="${isPlaying ? 'Pause' : 'Play'}">${jIcon(isPlaying ? 'pause' : 'play', 12)}</button>
                      <input type="range" class="bfj-audio-seek" min="0" max="100" value="0" data-bfj-seek="${esc(v.id)}" aria-label="Seek audio">
                      <span class="bfj-audio-time" data-bfj-time="${esc(v.id)}">0:00 / ${formatDuration(v.durationSec)}</span>
                      <button type="button" class="bfj-ico-btn" data-bfj-act="speed" title="Playback speed">${this.audioSpeed}x</button>
                      <button type="button" class="bfj-ico-btn is-danger" data-bfj-del-voice="${esc(v.id)}" title="Remove voice note" aria-label="Remove voice note">${jIcon('trash', 13)}</button>
                    </div>
                    ${v.transcript ? `<div class="bfj-audio-transcript">${esc(v.transcript)}</div><button type="button" class="bfj-btn is-sm" style="align-self:flex-start" data-bfj-append-tx="${esc(v.id)}">Append transcript to note</button>` : ''}
                  </div>`;
              }).join('') : `<span style="font-size:12px;color:var(--muted)">No voice notes attached yet.</span>`}
            </div>
          </section>

          <section class="bfj-ed-section">
            <h3>Chart screenshots</h3>
            <div class="bfj-dropzone" data-bfj-dropzone>
              ${jIcon('image', 18)}
              <div style="margin-top:6px">Drop screenshots here, click to browse, or press <strong>Ctrl+V</strong> to paste</div>
              <input type="file" accept="image/*" multiple hidden data-bfj-shot-input>
            </div>
            <div class="bfj-shots-grid">
              ${d.screenshots.map((s) => `
                <div class="bfj-shot">
                  <img alt="${esc(s.name)}" data-bfj-shot-img="${esc(s.id)}">
                  <button type="button" class="bfj-shot-del" data-bfj-del-shot="${esc(s.id)}" aria-label="Remove screenshot">×</button>
                </div>`).join('')}
            </div>
          </section>

          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="bfj-btn is-primary" style="flex:1" data-bfj-act="save">${jIcon('check', 14)}<span>Save Entry</span></button>
            ${this.editingId ? `<button type="button" class="bfj-btn is-danger" data-bfj-act="delete-current">${jIcon('trash', 14)}<span>Delete</span></button>` : ''}
          </div>
        </aside>
      </div>`;
  }

  async _hydrateScreenshots() {
    if (!this.host || !this.draft) return;
    for (const s of this.draft.screenshots || []) {
      const img = this.host.querySelector(`[data-bfj-shot-img="${CSS.escape(s.id)}"]`);
      if (!img) continue;
      let url = this.shotUrls.get(s.id);
      if (!url) {
        const rec = await getScreenshot(s.id);
        if (rec?.dataUrl) { url = rec.dataUrl; this.shotUrls.set(s.id, url); }
      }
      if (url) img.src = url;
    }
  }

  async _toggleAudio(id) {
    if (this.playingId === id) {
      this.stopAudio();
      this._syncPlayButtons();
      return;
    }
    this.stopAudio();
    let el = this.audioEls.get(id);
    if (!el) {
      let url = this.audioUrls.get(id);
      if (!url) {
        const rec = await getAudioBlob(id);
        if (!rec?.blob) { this.setNotice('error', 'Audio recording not found in local storage.'); return; }
        url = URL.createObjectURL(rec.blob);
        this.audioUrls.set(id, url);
      }
      el = new Audio(url);
      el.playbackRate = this.audioSpeed;
      el.addEventListener('timeupdate', () => {
        if (!this.host) return;
        const seek = this.host.querySelector(`[data-bfj-seek="${CSS.escape(id)}"]`);
        const lbl = this.host.querySelector(`[data-bfj-time="${CSS.escape(id)}"]`);
        if (seek && el.duration) seek.value = String(Math.round((el.currentTime / el.duration) * 100));
        if (lbl) lbl.textContent = `${formatDuration(el.currentTime)} / ${formatDuration(el.duration || 0)}`;
      });
      el.addEventListener('ended', () => {
        this.playingId = null;
        this._syncPlayButtons();
      });
      this.audioEls.set(id, el);
    }
    el.playbackRate = this.audioSpeed;
    this.playingId = id;
    try {
      await el.play();
    } catch {
      this.playingId = null;
      this.setNotice('error', 'Could not play audio in this browser.');
    }
    this._syncPlayButtons();
  }

  _syncPlayButtons() {
    if (!this.host) return;
    this.host.querySelectorAll('[data-bfj-play]').forEach((btn) => {
      const id = btn.dataset.bfjPlay;
      const on = id === this.playingId;
      btn.classList.toggle('is-playing', on);
      const svg = btn.querySelector('svg');
      if (svg) svg.innerHTML = J_ICO[on ? 'pause' : 'play'];
    });
  }

  async _startRecording(mode) {
    if (this.recorder) return;
    this.recMode = mode;
    this.recSeconds = 0;
    this.recTranscript = '';
    this.recLevels = Array(20).fill(0.15);
    this.recorder = new VoiceNoteRecorder({
      onLevel: (bars) => {
        this.recLevels = bars;
        const wave = this.host?.querySelector('[data-bfj-wave]');
        if (wave) {
          const kids = wave.querySelectorAll('i');
          bars.forEach((v, i) => { if (kids[i]) kids[i].style.height = `${Math.round(5 + v * 22)}px`; });
        }
      },
      onTick: (sec) => {
        this.recSeconds = sec;
        const t = this.host?.querySelector('[data-bfj-rec-timer]');
        if (t) t.textContent = formatDuration(sec);
      },
      onTranscript: (text) => {
        this.recTranscript = text;
        const cap = this.host?.querySelector('[data-bfj-rec-caption]');
        if (cap && text) cap.textContent = text;
      },
      onError: (msg) => this.setNotice('error', msg),
    });
    try {
      await this.recorder.start();
      this.setNotice(null, '');
      this.render();
    } catch (err) {
      this._stopRecorderSilent();
      this.setNotice('error', err?.name === 'NotAllowedError'
        ? 'Microphone permission denied. Allow mic access or upload an audio file instead.'
        : (err?.message || 'Could not start voice recording.'));
      this.render();
    }
  }

  async _stopRecordingAndAttach() {
    if (!this.recorder) return;
    const mode = this.recMode;
    const result = await this.recorder.stop();
    this.recorder = null;
    this.recMode = null;
    if (!result || !result.blob || result.blob.size === 0) {
      this.setNotice('error', 'No audio captured. Try recording again.');
      this.render();
      return;
    }
    const id = `vn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const meta = { mime: result.mime, durationSec: result.durationSec, name: `Voice memo ${formatDuration(result.durationSec)}`, transcript: result.transcript, at: Date.now() };
    await saveAudioBlob(id, result.blob, meta);

    if (mode === 'quick') {
      const quickEntry = normalizeEntry({
        id: `j-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        pair: 'Voice Memo',
        date: todayDateString(),
        note: result.transcript || '',
        transcript: result.transcript || '',
        voiceNotes: [{ id, ...meta }],
      });
      const next = [quickEntry, ...(this.getEntries() || [])];
      this.saveEntries(next);
      this.setNotice('ok', `Saved voice memo (${formatDuration(result.durationSec)}).`);
      this.render();
      return;
    }

    if (this.draft) {
      this.draft.voiceNotes.push({ id, ...meta });
      if (result.transcript && !this.draft.note) {
        this.draft.note = result.transcript;
      }
      this.draft.transcript = unique([this.draft.transcript, result.transcript]).join('\n');
    }
    this.setNotice('ok', `Attached voice memo (${formatDuration(result.durationSec)}).`);
    this.render();
  }

  async _addAudioFile(file) {
    if (!file || !this.draft) return;
    const id = `vn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const durationSec = await new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const a = new Audio(url);
      a.addEventListener('loadedmetadata', () => { const d = Number(a.duration) || 0; URL.revokeObjectURL(url); resolve(d); });
      a.addEventListener('error', () => { URL.revokeObjectURL(url); resolve(0); });
    });
    const meta = { mime: file.type || 'audio/mpeg', durationSec, name: file.name || 'Audio upload', transcript: '', at: Date.now() };
    await saveAudioBlob(id, file, meta);
    this.draft.voiceNotes.push({ id, ...meta });
    this.setNotice('ok', `Attached audio file "${file.name}".`);
    this.render();
  }

  async _addImageFiles(files) {
    if (!files?.length || !this.draft) return;
    let added = 0;
    for (const file of files) {
      if (!String(file.type || '').startsWith('image/')) continue;
      try {
        const comp = await compressImageFile(file);
        const id = `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        await saveScreenshot(id, comp.dataUrl, comp);
        this.shotUrls.set(id, comp.dataUrl);
        this.draft.screenshots.push({ id, name: comp.name, type: comp.type, caption: '', at: Date.now() });
        added += 1;
      } catch {}
    }
    if (added) {
      this.setNotice('ok', `Attached ${added} screenshot${added > 1 ? 's' : ''}.`);
      this.render();
    }
  }

  _saveDraft() {
    if (!this.draft) return;
    const errors = validateJournalEntry(this.draft);
    if (errors.length) {
      this.setNotice('error', errors.join(' '));
      return;
    }
    const clean = normalizeEntry({ ...this.draft, updatedAt: Date.now() });
    const list = [...(this.getEntries() || [])];
    const idx = list.findIndex((x) => String(x.id) === String(clean.id));
    if (idx >= 0) list[idx] = clean;
    else list.unshift(clean);
    this.saveEntries(list);
    this.editingId = clean.id;
    this.draft = null;
    this.tab = 'log';
    this.setNotice('ok', `Saved "${clean.title}".`);
    this.render();
  }

  async _deleteEntry(id) {
    const entry = (this.getEntries() || []).find((x) => String(x.id) === String(id));
    if (!entry) return;
    if (this.askConfirmFn) {
      const ok = await this.askConfirmFn({
        title: 'Delete journal entry?',
        message: 'This also removes any voice notes and screenshots attached to this entry.',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
    }
    if (this.playingId && (entry.voiceNotes || []).some((v) => v.id === this.playingId)) this.stopAudio();
    await deleteEntryMedia(entry);
    const next = (this.getEntries() || []).filter((x) => String(x.id) !== String(id));
    this.saveEntries(next);
    if (this.draft?.id === id) { this.draft = null; this.tab = 'log'; }
    this.setNotice('ok', 'Journal entry deleted.');
    this.render();
  }

  async _exportBackup() {
    const entries = (this.getEntries() || []).map(normalizeEntry);
    const media = await exportMediaBundle(entries);
    const payload = {
      app: 'Backframe Journal',
      version: 1,
      exportedAt: new Date().toISOString(),
      entries,
      media,
    };
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `backframe-journal-${todayDateString()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const audioCount = Object.keys(media.audio).length;
    const shotCount = Object.keys(media.screenshots).length;
    this.setNotice('ok', `Exported ${entries.length} entries, ${audioCount} voice notes, and ${shotCount} screenshots.`);
  }

  async _importBackup(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const incoming = Array.isArray(data) ? data : (Array.isArray(data.entries) ? data.entries : null);
      if (!incoming) throw new Error('Invalid backup format.');
      if (data.media) await importMediaBundle(data.media);
      const { merged, added, updated } = mergeJournalBackup(this.getEntries() || [], incoming.map(normalizeEntry));
      this.saveEntries(merged);
      this.setNotice('ok', `Imported backup: ${added} added, ${updated} updated (zero duplicates).`);
      this.render();
    } catch (err) {
      this.setNotice('error', err?.message || 'Could not import backup file.');
    }
  }

  _bindEvents() {
    const root = this.host;
    if (!root) return;

    root.querySelectorAll('[data-bfj-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._stopRecorderSilent();
        this.tab = btn.dataset.bfjTab;
        this.draft = null;
        this.notice = null;
        this.render();
      });
    });

    root.querySelectorAll('[data-bfj-bd]').forEach((btn) => {
      btn.addEventListener('click', () => { this.bdDim = btn.dataset.bfjBd; this.render(); });
    });

    root.querySelectorAll('[data-bfj-filter]').forEach((el) => {
      const key = el.dataset.bfjFilter;
      el.addEventListener(el.tagName === 'INPUT' ? 'input' : 'change', () => {
        this.filters[key] = el.value;
        if (el.tagName === 'INPUT') {
          const pos = el.selectionStart;
          this.render();
          const next = root.querySelector(`[data-bfj-filter="${key}"]`);
          if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
        } else {
          this.render();
        }
      });
    });

    root.querySelectorAll('[data-bfj-cal-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filters.date = btn.dataset.bfjCalDate;
        this.tab = 'log';
        this.render();
      });
    });

    root.querySelectorAll('[data-bfj-edit]').forEach((el) => {
      el.addEventListener('click', () => this.openEditor(el.dataset.bfjEdit));
    });
    root.querySelectorAll('[data-bfj-del]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); this._deleteEntry(btn.dataset.bfjDel); });
    });
    root.querySelectorAll('[data-bfj-play]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); this._toggleAudio(btn.dataset.bfjPlay); });
    });
    root.querySelectorAll('[data-bfj-seek]').forEach((rng) => {
      rng.addEventListener('input', () => {
        const el = this.audioEls.get(rng.dataset.bfjSeek);
        if (el && el.duration) el.currentTime = (Number(rng.value) / 100) * el.duration;
      });
    });

    root.querySelectorAll('[data-bfj-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.bfjAct;
        if (act === 'clear-notice') this.setNotice(null, '');
        else if (act === 'new') this.openEditor(null);
        else if (act === 'back-log') { this._stopRecorderSilent(); this.draft = null; this.notice = null; this.tab = 'log'; this.render(); }
        else if (act === 'clear-date') { this.filters.date = ''; this.render(); }
        else if (act === 'cal-prev') { this.calMonth -= 1; if (this.calMonth < 0) { this.calMonth = 11; this.calYear -= 1; } this.render(); }
        else if (act === 'cal-next') { this.calMonth += 1; if (this.calMonth > 11) { this.calMonth = 0; this.calYear += 1; } this.render(); }
        else if (act === 'start-quick-rec') this._startRecording('quick');
        else if (act === 'stop-quick-rec' || act === 'stop-ed-rec') this._stopRecordingAndAttach();
        else if (act === 'start-ed-rec') this._startRecording('editor');
        else if (act === 'pause-rec') { this.recorder?.pause(); this.render(); }
        else if (act === 'resume-rec') { this.recorder?.resume(); this.render(); }
        else if (act === 'cancel-rec') { this._stopRecorderSilent(); this.render(); }
        else if (act === 'upload-audio') root.querySelector('[data-bfj-audio-input]')?.click();
        else if (act === 'speed') {
          this.audioSpeed = this.audioSpeed === 1 ? 1.5 : this.audioSpeed === 1.5 ? 2 : 1;
          for (const el of this.audioEls.values()) el.playbackRate = this.audioSpeed;
          this.render();
        } else if (act === 'gen-draft' && this.draft) {
          const built = buildJournalDraft(this.draft);
          this.draft.draftSections = built.sections;
          this.draft.setupTags = unique([...this.draft.setupTags, ...built.detectedSetupTags]);
          this.draft.mistakeTags = unique([...this.draft.mistakeTags, ...built.detectedMistakeTags]);
          this.setNotice('ok', 'Generated structured review draft and auto-detected tags.');
          this.render();
        } else if (act === 'save') this._saveDraft();
        else if (act === 'delete-current' && this.editingId) this._deleteEntry(this.editingId);
        else if (act === 'export') this._exportBackup();
        else if (act === 'import') root.querySelector('[data-bfj-import-input]')?.click();
      });
    });

    root.querySelector('[data-bfj-import-input]')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) this._importBackup(f);
      e.target.value = '';
    });
    root.querySelector('[data-bfj-audio-input]')?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) this._addAudioFile(f);
      e.target.value = '';
    });

    // Editor inputs
    if (this.draft) {
      root.querySelectorAll('[data-bfj-inp]').forEach((el) => {
        const key = el.dataset.bfjInp;
        el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
          if (key === 'reviewed') this.draft.reviewStatus = el.checked ? 'reviewed' : 'draft';
          else this.draft[key] = el.value;
        });
      });
      root.querySelectorAll('[data-bfj-pair]').forEach((btn) => {
        btn.addEventListener('click', () => { this.draft.pair = btn.dataset.bfjPair; this.render(); });
      });
      root.querySelectorAll('[data-bfj-tpl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.draft.note = applyJournalTemplate(this.draft.note, btn.dataset.bfjTpl);
          this.render();
        });
      });
      root.querySelectorAll('[data-bfj-tag-setup]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const t = btn.dataset.bfjTagSetup;
          this.draft.setupTags = this.draft.setupTags.includes(t)
            ? this.draft.setupTags.filter((x) => x !== t)
            : [...this.draft.setupTags, t];
          this.render();
        });
      });
      root.querySelectorAll('[data-bfj-tag-mistake]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const t = btn.dataset.bfjTagMistake;
          this.draft.mistakeTags = this.draft.mistakeTags.includes(t)
            ? this.draft.mistakeTags.filter((x) => x !== t)
            : [...this.draft.mistakeTags, t];
          this.render();
        });
      });
      root.querySelectorAll('[data-bfj-del-voice]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.bfjDelVoice;
          if (this.playingId === id) this.stopAudio();
          await deleteAudioBlob(id);
          this.draft.voiceNotes = this.draft.voiceNotes.filter((v) => v.id !== id);
          this.render();
        });
      });
      root.querySelectorAll('[data-bfj-append-tx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const vn = this.draft.voiceNotes.find((v) => v.id === btn.dataset.bfjAppendTx);
          if (!vn?.transcript) return;
          this.draft.note = this.draft.note ? `${this.draft.note}\n\n${vn.transcript}` : vn.transcript;
          this.render();
        });
      });
      root.querySelectorAll('[data-bfj-del-shot]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.bfjDelShot;
          await deleteScreenshot(id);
          this.shotUrls.delete(id);
          this.draft.screenshots = this.draft.screenshots.filter((s) => s.id !== id);
          this.render();
        });
      });
      root.querySelectorAll('[data-bfj-shot-img]').forEach((img) => {
        img.addEventListener('click', () => {
          if (!img.src) return;
          const lb = document.createElement('div');
          lb.className = 'bfj-lightbox';
          lb.innerHTML = `<button type="button" class="bfj-lightbox-close" aria-label="Close">×</button><img src="${img.src}" alt="Chart screenshot">`;
          lb.addEventListener('click', () => lb.remove());
          document.body.appendChild(lb);
        });
      });
      const dz = root.querySelector('[data-bfj-dropzone]');
      const shotInp = root.querySelector('[data-bfj-shot-input]');
      if (dz && shotInp) {
        dz.addEventListener('click', () => shotInp.click());
        shotInp.addEventListener('change', (e) => { if (e.target.files?.length) this._addImageFiles(e.target.files); e.target.value = ''; });
        dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('is-drag'); });
        dz.addEventListener('dragleave', () => dz.classList.remove('is-drag'));
        dz.addEventListener('drop', (e) => {
          e.preventDefault();
          dz.classList.remove('is-drag');
          if (e.dataTransfer?.files?.length) this._addImageFiles(e.dataTransfer.files);
        });
      }
      // Paste screenshots directly with Ctrl+V
      const edWrap = root.querySelector('.bfj-editor');
      if (edWrap) {
        edWrap.addEventListener('paste', (e) => {
          const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
          if (files.length) this._addImageFiles(files);
        });
      }
    }
  }
}
