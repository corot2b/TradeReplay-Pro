// The AI assistant panel: chat, concept drawings, memory, observation and suggestions.
//
// The panel is the only place that connects the model to the chart. It builds the context from
// the live ChartView, keeps the concept layer in step with the candles, and shows the model's
// state honestly: offline is offline, and no reply is ever synthesized.

import { esc, store as settings } from '../util.js';
import { buildChartContext, contextDigest } from './context.js';
import { computeConcepts, conceptSummary } from './concepts.js';
import { AIDrawingLayer, AI_CONCEPT_KINDS, conceptToDrawing, loadAISettings, saveAISettings } from './ai-drawings.js';
import { renderChartSnapshot } from './snapshot.js';
import * as api from './client.js';
import { memory } from './memory.js';
import { Voice } from './voice.js';
import { ObservationEngine, loadObservationSettings, saveObservationSettings } from './observation.js';
import { buildTradeAnalysis, parseStrategyRules, money } from './analysis.js';
import { renderSuggestionsHtml, bindSuggestions } from './suggestions.js';

const VOICE_KEY = 'aiVoiceMuted';
const EMPTY = '<div class="ai-empty">Nothing yet.</div>';

const mdLite = (text) => esc(text)
  .replace(/```([\s\S]*?)```/g, '<pre>$1</pre>')
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  .replace(/^### (.*)$/gm, '<h4>$1</h4>')
  .replace(/^## (.*)$/gm, '<h4>$1</h4>')
  .replace(/^# (.*)$/gm, '<h4>$1</h4>')
  .replace(/^\s*[-*] (.*)$/gm, '<li>$1</li>')
  .replace(/(<li>[\s\S]*?<\/li>)(?!\s*<li>)/g, '<ul>$1</ul>')
  .replace(/\n{2,}/g, '<br><br>')
  .replace(/\n/g, '<br>');

const ICON = {
  close: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  send: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M4 12l16-8-5 16-3.5-6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  mic: '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  speaker: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 9h3l4-3v12l-4-3H5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M15 9.5a3.5 3.5 0 0 1 0 5M17.5 7a7 7 0 0 1 0 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  brain: '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 4a3 3 0 0 0-3 3v10a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM9 8H7a2 2 0 0 0 0 4h2M15 8h2a2 2 0 0 1 0 4h-2M9 14H7a2 2 0 0 0 0 4h2M15 14h2a2 2 0 0 1 0 4h-2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  eye: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>',
  spark: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" fill="currentColor"/></svg>',
};

export class AssistantPanel {
  constructor(opts = {}) {
    this.getView = opts.getView || (() => null);
    this.getSessions = opts.getSessions || (() => []);
    this.getActiveSessionId = opts.getActiveSessionId || (() => null);
    this.getStrategy = opts.getStrategy || (() => null);
    this.getAccount = opts.getAccount || (() => null);
    this.onOpenDashboardSuggestions = opts.onOpenDashboardSuggestions || null;
    this.askConfirm = opts.askConfirm || (async () => true);

    this.root = null;
    this.panel = null;
    this.open = false;
    this.tab = 'chat';
    this.messages = [];
    this.conversationId = null;
    this.status = null;
    this.statusCheckedAt = 0;
    this.busy = false;
    this.abort = null;
    this.concepts = null;
    this.conceptsAt = 0;
    this.conceptsView = null;
    this.aiSettings = { hidden: false, kinds: {}, hiddenIds: [], acceptedIds: [] };
    this.layer = null;
    this.layerSeries = null;
    this.layerView = null;
    this.useImage = true;
    this.includeChart = true;
    this.voiceMuted = settings.get(VOICE_KEY, false);
    this.observation = new ObservationEngine({
      onAlert: (a, st) => this.onObservationAlert(a, st),
      onState: () => this.renderObservationState(),
    });
    this.observationSettings = this.observation.settings;
    this.observations = [];
    this.inspectId = null;
    this.analysis = null;
    this.analysisError = null;
    this.analysisLoading = false;
    this.analysisScope = 'session';
    this.narrative = null;
    this.narrativeLoading = false;
    this.memoryItems = [];
    this.memoryOpen = false;
    this.memoryEditingKey = null;
    this.refreshTimer = null;
    this.viewPoll = null;
    this.suggestionsTab = false;
    this.voice = new Voice({
      onText: (text, meta) => this.onSpeech(text, meta),
      onCommand: (cmd) => this.onVoiceCommand(cmd),
      onState: (state, detail) => this.onVoiceState(state, detail),
    });
  }

  // --- DOM ------------------------------------------------------------------

  mount(parent = document.body) {
    if (this.root) return;
    const el = document.createElement('div');
    el.className = 'ai-root';
    el.innerHTML = `
      <button type="button" class="ai-fab" data-ai="toggle" title="AI trading assistant (Alt+I)" aria-label="Open the AI trading assistant">
        <span class="ai-fab-mark">AI</span><span class="ai-fab-dot" hidden></span>
      </button>
      <aside class="ai-panel" role="dialog" aria-modal="false" aria-label="AI trading assistant" hidden>
        <header class="ai-head">
          <div class="ai-brand">
            <span class="ai-mark">AI</span>
            <div><b>Trading Assistant</b><small><span class="ai-state" data-ai="state">checking…</span></small></div>
          </div>
          <div class="ai-head-actions">
            <button type="button" class="ai-icon-btn" data-ai="memory" title="What the assistant remembers">${ICON.brain}</button>
            <button type="button" class="ai-icon-btn" data-ai="new-chat" title="New conversation">＋</button>
            <button type="button" class="ai-icon-btn" data-ai="close" title="Close">${ICON.close}</button>
          </div>
        </header>
        <nav class="ai-tabs" role="tablist">
          <button type="button" class="ai-tab on" data-ai-tab="chat" role="tab">Chat</button>
          <button type="button" class="ai-tab" data-ai-tab="concepts" role="tab">Concepts <span class="ai-count" data-ai="concept-count">0</span></button>
          <button type="button" class="ai-tab" data-ai-tab="observe" role="tab">Observe <span class="ai-live-dot" data-ai="obs-dot" hidden></span></button>
          <button type="button" class="ai-tab" data-ai-tab="suggestions" role="tab">Suggestions</button>
        </nav>
        <div class="ai-body">
          <section class="ai-tab-panel on" data-ai-panel="chat">
            <div class="ai-context-bar">
              <button type="button" class="ai-chip on" data-ai="use-chart" title="Send the visible chart facts with each question">Chart context</button>
              <button type="button" class="ai-chip on" data-ai="use-image" title="Send a rendered snapshot of the visible chart">Snapshot</button>
              <span class="ai-ctx-text" data-ai="ctx">no chart</span>
            </div>
            <div class="ai-log" data-ai="log" aria-live="polite"></div>
            <div class="ai-compose">
              <button type="button" class="ai-icon-btn ai-mic" data-ai="mic" title="Hold a conversation: click and speak">${ICON.mic}</button>
              <textarea data-ai="input" rows="1" placeholder="Ask about this chart…" aria-label="Message the assistant"></textarea>
              <button type="button" class="ai-icon-btn ai-send" data-ai="send" title="Send">${ICON.send}</button>
            </div>
            <div class="ai-quick">
              <button type="button" data-ai-quick="analyze">Analyse chart</button>
              <button type="button" data-ai-quick="concepts">Read concepts</button>
              <button type="button" data-ai-quick="why">Why this level?</button>
              <button type="button" data-ai-quick="t3">Review my last 3 trades</button>
            </div>
            <div class="ai-foot"><span>Facts from the candles on screen · never places orders</span><button type="button" class="ai-link" data-ai="mute">${this.voiceMuted ? 'Unmute voice' : 'Mute voice'}</button></div>
          </section>

          <section class="ai-tab-panel" data-ai-panel="concepts">
            <div class="ai-concepts-toolbar">
              <div><b>AI concepts</b><small data-ai="concept-sub">computed from candles, not predicted</small></div>
              <div class="ai-row-actions">
                <button type="button" class="btn-ghost ai-mini" data-ai="concept-refresh">Refresh</button>
                <button type="button" class="btn-ghost ai-mini" data-ai="concept-toggle">${this.aiSettings.hidden ? 'Show on chart' : 'Hide on chart'}</button>
              </div>
            </div>
            <div class="ai-kind-chips" data-ai="kinds"></div>
            <div class="ai-concept-list" data-ai="concept-list">${EMPTY}</div>
            <div class="ai-foot"><span>Gold = assistant drawing · click a box or tag on the chart to inspect it</span></div>
          </section>

          <section class="ai-tab-panel" data-ai-panel="observe">
            <div class="ai-observe-card">
              <div class="ai-observe-head">
                <span class="ai-live-dot" data-ai="obs-dot2" hidden></span>
                <b data-ai="obs-title">Observation is off</b>
                <button type="button" class="ai-switch" data-ai="obs-toggle" role="switch" aria-checked="false"><span></span></button>
              </div>
              <p class="ai-observe-note">Event-driven checks on trade close and replay start. No inference per candle. Alerts are deduplicated and saved.</p>
              <div class="ai-observe-stats">
                <div><span>Last check</span><b data-ai="obs-check">—</b></div>
                <div><span>Last event</span><b data-ai="obs-event">—</b></div>
                <div><span>Last alert</span><b data-ai="obs-alert">—</b></div>
              </div>
              <div class="ai-observe-controls">
                <label class="ai-check"><input type="checkbox" data-ai="obs-voice"> Speak alerts</label>
                <label class="ai-check"><input type="checkbox" data-ai="obs-notify"> Desktop notifications</label>
                <button type="button" class="btn-ghost ai-mini" data-ai="obs-check-now">Check now</button>
              </div>
              <div class="ai-observe-rules" data-ai="obs-rules"></div>
            </div>
            <div class="ai-obs-list-head"><b>Recent observations</b><button type="button" class="ai-link" data-ai="obs-clear">Clear history</button></div>
            <div class="ai-obs-list" data-ai="obs-list">${EMPTY}</div>
          </section>

          <section class="ai-tab-panel" data-ai-panel="suggestions">
            <div class="ai-sug-host" data-ai="suggestions">${EMPTY}</div>
          </section>
        </div>
      </aside>
      <div class="ai-inspect" data-ai="inspect" hidden></div>
      <div class="ai-memory-modal" data-ai="memory-modal" hidden></div>
    `;
    parent.append(el);
    this.root = el;
    this.panel = el.querySelector('.ai-panel');
    this.bind();
    this.renderChat();
    this.renderKindChips();
    this.renderObservationState();
    this.checkStatus();
  }

  bind() {
    const root = this.root;
    root.addEventListener('click', (e) => {
      const t = e.target.closest('[data-ai]');
      const tab = e.target.closest('[data-ai-tab]');
      const quick = e.target.closest('[data-ai-quick]');
      if (tab) { this.setTab(tab.dataset.aiTab); return; }
      if (quick) { this.quickAction(quick.dataset.aiQuick); return; }
      if (!t) {
        if (!e.target.closest('.ai-inspect')) this.hideInspect();
        return;
      }
      const act = t.dataset.ai;
      if (act === 'toggle') this.toggle();
      else if (act === 'close') this.hide();
      else if (act === 'memory') this.toggleMemory();
      else if (act === 'new-chat') this.newChat();
      else if (act === 'send') this.sendFromInput();
      else if (act === 'mic') this.toggleMic();
      else if (act === 'mute') this.toggleMute();
      else if (act === 'use-chart') this.toggleChip('includeChart', t);
      else if (act === 'use-image') this.toggleChip('useImage', t);
      else if (act === 'concept-refresh') this.refreshConcepts({ force: true });
      else if (act === 'concept-toggle') this.toggleLayer();
      else if (act === 'obs-toggle') this.toggleObservation();
      else if (act === 'obs-clear') this.clearObservations();
      else if (act === 'obs-check-now') this.checkObservationNow();
      else if (act === 'obs-explain') this.explainObservation(t.dataset.id);
      else if (act === 'obs-dismiss') this.dismissObservation(t.dataset.id);
      else if (act === 'concept-accept') this.acceptConcept(t.dataset.id);
      else if (act === 'concept-hide') this.hideConcept(t.dataset.id);
      else if (act === 'concept-explain') this.explainConcept(t.dataset.id);
      else if (act === 'kind') this.toggleKind(t.dataset.kind);
      else if (act === 'inspect-accept') this.acceptConcept(this.inspectId);
      else if (act === 'inspect-hide') this.hideConcept(this.inspectId);
      else if (act === 'inspect-explain') this.explainConcept(this.inspectId);
      else if (act === 'inspect-close') this.hideInspect();
      else if (act === 'memory-close') this.toggleMemory(false);
      else if (act === 'memory-save') this.saveMemoryForm();
      else if (act === 'memory-edit') this.editMemoryItem(t.dataset.key);
      else if (act === 'memory-del') this.deleteMemoryItem(t.dataset.key);
      else if (act === 'memory-clear') this.clearMemory();
      else if (act === 'retry') this.retryLast();
    });

    const input = root.querySelector('[data-ai="input"]');
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.sendFromInput(); }
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(120, input.scrollHeight)}px`;
    });

    root.querySelector('[data-ai="obs-voice"]').addEventListener('change', (e) => {
      this.observationSettings = { ...this.observationSettings, voice: e.target.checked };
      saveObservationSettings(this.observationSettings);
      this.observation.setSettings({ voice: e.target.checked });
    });
    root.querySelector('[data-ai="obs-notify"]').addEventListener('change', async (e) => {
      const on = e.target.checked;
      if (on && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') { e.target.checked = false; this.flash('Desktop notifications were not allowed.'); return; }
      }
      if (on && typeof Notification === 'undefined') { e.target.checked = false; this.flash('This browser has no notifications.'); return; }
      this.observationSettings = { ...this.observationSettings, notifications: on };
      saveObservationSettings(this.observationSettings);
    });

    document.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'i' || e.key === 'I')) {
        e.preventDefault();
        this.toggle();
      }
      if (e.key === 'Escape' && this.open) {
        if (!root.querySelector('[data-ai="inspect"]').hidden) this.hideInspect();
        else if (!root.querySelector('[data-ai="memory-modal"]').hidden) this.toggleMemory(false);
      }
    }, true);
  }

  // --- open / close / status -------------------------------------------------

  async toggle() { return this.open ? this.hide() : this.show(); }

  async show(tab = this.tab) {
    this.open = true;
    this.panel.hidden = false;
    this.root.classList.add('open');
    this.setTab(tab);
    await this.checkStatus(true);
    memory.load().then(() => { if (this.memoryOpen) this.renderMemory(); }).catch(() => {});
    this.refreshConcepts({ force: true });
    this.loadObservations();
    if (!this.viewPoll) {
      this.viewPoll = setInterval(() => {
        if (!this.open) return;
        this.ensureLayer();
        this.updateContextText();
        if (this.observation.active) this.checkObservationNow(true);
      }, 4000);
    }
    this.updateContextText();
    setTimeout(() => this.root.querySelector('[data-ai="input"]')?.focus(), 50);
  }

  hide() {
    this.open = false;
    this.panel.hidden = true;
    this.root.classList.remove('open');
    this.hideInspect();
  }

  setTab(tab) {
    this.tab = ['chat', 'concepts', 'observe', 'suggestions'].includes(tab) ? tab : 'chat';
    this.root.querySelectorAll('[data-ai-tab]').forEach((b) => b.classList.toggle('on', b.dataset.aiTab === this.tab));
    this.root.querySelectorAll('[data-ai-panel]').forEach((p) => p.classList.toggle('on', p.dataset.aiPanel === this.tab));
    if (this.tab === 'concepts') this.refreshConcepts();
    if (this.tab === 'observe') { this.loadObservations(); this.renderObservationState(); }
    if (this.tab === 'suggestions') {
      if (!this.analysis && !this.analysisLoading) this.refreshAnalysis();
      else this.renderSuggestions();
    }
    if (this.tab === 'chat') setTimeout(() => this.root.querySelector('[data-ai="input"]')?.focus(), 30);
  }

  async checkStatus(force = false) {
    if (!force && this.status && Date.now() - this.statusCheckedAt < 15000) {
      this.renderStatus();
      return this.status;
    }
    this.renderStatus('checking…');
    this.status = await api.getStatus({ force });
    this.statusCheckedAt = Date.now();
    this.renderStatus();
    return this.status;
  }

  renderStatus(override = null) {
    const el = this.root?.querySelector('[data-ai="state"]');
    if (!el) return;
    const st = this.status;
    if (override) { el.textContent = override; el.dataset.state = 'checking'; return; }
    if (!st) { el.textContent = 'checking…'; el.dataset.state = 'checking'; return; }
    if (st.ok) {
      el.textContent = `${st.provider || 'local'} · ${st.model || 'ready'}${st.capabilities?.image ? ' · vision' : ' · text'}`;
      el.dataset.state = 'online';
    } else {
      el.textContent = st.code === 'ai_disabled' ? 'not configured on this server' : 'model offline';
      el.dataset.state = 'offline';
      el.title = st.error || '';
    }
  }

  updateContextText() {
    const v = this.getView();
    const el = this.root?.querySelector('[data-ai="ctx"]');
    if (!el) return;
    if (!v?.bars?.length) { el.textContent = 'no chart'; el.dataset.state = 'off'; return; }
    el.textContent = `${v.ticker || v.state?.symbol || ''} ${v.tf?.id || ''} · ${v.bars.length} bars${v.replay ? ' · replay' : ''}`;
    el.dataset.state = 'on';
  }

  // --- chart layer -----------------------------------------------------------

  ensureLayer() {
    const v = this.getView();
    if (!v || v.destroyed || !v.main) return;
    this.bindChartPick(v);
    if (!this.layer) {
      this.layer = new AIDrawingLayer(
        () => ({ concepts: this.concepts, settings: this.aiSettings }),
        {},
      );
    }
    if (this.layerView === v && this.layerSeries === v.main && this.layer.chart) return;
    try { if (this.layerView?.main && this.layerSeries) this.layerSeries.detachPrimitive(this.layer); } catch { /* gone */ }
    try {
      v.main.attachPrimitive(this.layer);
      this.layerSeries = v.main;
      this.layerView = v;
      // The primitive's requestUpdate handle only exists once attached; ask for a paint on the
      // next frame so concepts computed just before attaching show without waiting for a pan.
      requestAnimationFrame(() => this.layer?.requestUpdate());
    } catch { /* chart rebuilding */ }
  }

  refreshConcepts({ force = false, silent = false } = {}) {
    const v = this.getView();
    if (!v?.bars?.length) {
      this.concepts = null;
      this.renderConceptList();
      return null;
    }
    const now = Date.now();
    if (!force && this.conceptsView === v && now - this.conceptsAt < 1200) return this.concepts;
    if (this.conceptsView !== v) {
      this.aiSettings = loadAISettings(v.state?.symbol);
      this.conceptsView = v;
    }
    const correlated = this.correlatedBars(v);
    try {
      this.concepts = computeConcepts(v.bars, {
        tfSec: v.tf?.sec,
        tzOffset: v.meta?.tzOffset || 0,
        symbol: v.ticker || v.state?.symbol,
        correlated,
        correlatedName: correlated?.symbol,
        swingLength: 10,
      });
    } catch (e) {
      this.concepts = null;
      if (!silent) this.flash(`Concept engine error: ${e.message}`);
    }
    this.conceptsAt = now;
    this.ensureLayer();
    this.layer?.requestUpdate();
    this.renderConceptList();
    this.renderKindChips();
    this.layer?.requestUpdate();
    return this.concepts;
  }

  /** A started compare series on the same chart, aligned by time, for SMT divergence. */
  correlatedBars(view) {
    try {
      for (const [symbol, entry] of view.compareEntries || []) {
        const bars = entry?.bars;
        if (!bars?.length || bars.length < 20) continue;
        return { symbol, bars };
      }
    } catch { /* no compares */ }
    return null;
  }

  toggleLayer() {
    this.aiSettings = { ...this.aiSettings, hidden: !this.aiSettings.hidden };
    saveAISettings(this.conceptsView?.state?.symbol, this.aiSettings);
    this.layer?.requestUpdate();
    const b = this.root.querySelector('[data-ai="concept-toggle"]');
    if (b) b.textContent = this.aiSettings.hidden ? 'Show on chart' : 'Hide on chart';
    this.renderKindChips();
  }

  toggleKind(kind) {
    const kinds = { ...(this.aiSettings.kinds || {}) };
    kinds[kind] = kinds[kind] === false ? true : false;
    this.aiSettings = { ...this.aiSettings, kinds };
    saveAISettings(this.conceptsView?.state?.symbol, this.aiSettings);
    this.layer?.requestUpdate();
    this.renderKindChips();
    this.renderConceptList();
  }

  conceptById(id) {
    return this.concepts?.list?.find((c) => c.id === id) || null;
  }

  acceptConcept(id) {
    const c = this.conceptById(id);
    const v = this.conceptsView || this.getView();
    if (!c || !v) return;
    if (this.aiSettings.acceptedIds.includes(c.id)) { this.flash('That concept is already in your drawings.'); return; }
    const drawing = conceptToDrawing(c);
    const added = v.drawings?.addExternal(drawing);
    if (!added) { this.flash('Could not add it to your drawings.'); return; }
    this.aiSettings = { ...this.aiSettings, acceptedIds: [...this.aiSettings.acceptedIds, c.id].slice(-4000) };
    saveAISettings(v.state?.symbol, this.aiSettings);
    this.flash('Added with an AI tag. Edit or delete it like any drawing.');
    this.hideInspect();
  }

  hideConcept(id) {
    if (!id) return;
    if (!this.aiSettings.hiddenIds.includes(id)) {
      this.aiSettings = { ...this.aiSettings, hiddenIds: [...this.aiSettings.hiddenIds, id].slice(-4000) };
      saveAISettings(this.conceptsView?.state?.symbol, this.aiSettings);
    }
    this.layer?.requestUpdate();
    this.renderConceptList();
    this.hideInspect();
  }

  explainConcept(id) {
    const c = this.conceptById(id);
    if (!c) return;
    this.hideInspect();
    const v = this.getView();
    const when = c.utcFrom ? new Date(c.utcFrom * 1000).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : '';
    this.show('chat');
    this.ask(`Explain this concept on the chart in plain language, using only the supplied facts: ${c.label}. Status ${c.status}. Zone ${c.bottom?.toFixed?.(4)}–${c.top?.toFixed?.(4)}. ${c.detail}. Time ${when} on ${v?.ticker || v?.state?.symbol || 'this chart'} ${v?.tf?.label || ''}. Say what would confirm it and what would invalidate it.`);
  }

  // --- concept rendering -----------------------------------------------------

  renderKindChips() {
    const host = this.root?.querySelector('[data-ai="kinds"]');
    if (!host) return;
    host.innerHTML = AI_CONCEPT_KINDS.map((k) => {
      const on = (this.aiSettings.kinds || {})[k.key] !== false;
      return `<button type="button" class="ai-kind ${on ? 'on' : ''}" data-ai="kind" data-kind="${k.key}" aria-pressed="${on}">${esc(k.label)}</button>`;
    }).join('');
  }

  renderConceptList() {
    const host = this.root?.querySelector('[data-ai="concept-list"]');
    const count = this.root?.querySelector('[data-ai="concept-count"]');
    const sub = this.root?.querySelector('[data-ai="concept-sub"]');
    if (count) count.textContent = String(this.concepts?.list?.length || 0);
    if (sub) {
      sub.textContent = this.concepts
        ? `${this.concepts.list.length} live concepts · bias ${this.concepts.bias}${this.concepts.dealingRange ? ` · price in ${this.concepts.dealingRange.current}` : ''}`
        : 'computed from candles, not predicted';
    }
    if (!host) return;
    const list = this.concepts?.list || [];
    if (!list.length) { host.innerHTML = '<div class="ai-empty">Open a chart with candles; concepts are computed on demand.</div>'; return; }
    const visible = list.filter((c) => !(this.aiSettings.hiddenIds || []).includes(c.id));
    const group = new Map();
    for (const c of visible) {
      const key = c.kind;
      if (!group.has(key)) group.set(key, []);
      group.get(key).push(c);
    }
    const rows = [];
    for (const [kind, items] of group) {
      const label = AI_CONCEPT_KINDS.find((k) => k.key === kind)?.label || kind;
      const on = (this.aiSettings.kinds || {})[kind] !== false;
      rows.push(`<div class="ai-concept-group"><div class="ai-concept-group-head"><b>${esc(label)}</b><span>${items.length}${on ? '' : ' · hidden'}</span></div>
        ${items.slice(-8).reverse().map((c) => `<div class="ai-concept-row ${on ? '' : 'off'}" data-id="${esc(c.id)}">
          <span class="ai-concept-dot" style="--c:${c.dir > 0 ? '#3FB68B' : c.dir < 0 ? '#E0574F' : '#9A958A'}"></span>
          <div class="ai-concept-main"><b>${esc(c.label)}</b><small>${esc(c.status)} · ${c.price != null ? c.price.toFixed(4) : ''} · ${c.utcTo ? new Date(c.utcTo * 1000).toISOString().slice(5, 16).replace('T', ' ') : ''}</small></div>
          <div class="ai-concept-btns">
            <button type="button" class="ai-icon-btn" data-ai="concept-explain" data-id="${esc(c.id)}" title="Explain">?</button>
            <button type="button" class="ai-icon-btn" data-ai="concept-accept" data-id="${esc(c.id)}" title="Accept into my drawings">＋</button>
            <button type="button" class="ai-icon-btn" data-ai="concept-hide" data-id="${esc(c.id)}" title="Remove this AI drawing">×</button>
          </div>
        </div>`).join('')}</div>`);
    }
    host.innerHTML = rows.join('');
  }

  // --- chart inspection ------------------------------------------------------

  bindChartPick(view) {
    if (!view || view.__aiPickBound) return;
    view.__aiPickBound = true;
    view.chartEl.addEventListener('pointerdown', (e) => {
      if (!this.open || e.button !== 0 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      if (view !== this.getView() || !this.layer || view.drawings?.tool !== 'cursor') return;
      const p = view.paneCoords?.(e);
      if (!p) return;
      const id = this.layer.pickAt(p.x, p.y);
      if (id) { e.stopPropagation(); e.preventDefault(); this.showInspect(id, e.clientX, e.clientY); }
    }, true);
  }

  showInspect(id, clientX, clientY) {
    const c = this.conceptById(id);
    const box = this.root?.querySelector('[data-ai="inspect"]');
    if (!c || !box) return;
    this.inspectId = id;
    box.hidden = false;
    box.innerHTML = `
      <div class="ai-inspect-head"><span class="ai-tag">AI concept</span><button type="button" class="ai-icon-btn" data-ai="inspect-close">${ICON.close}</button></div>
      <b>${esc(c.label)}</b>
      <div class="ai-inspect-meta"><span>${esc(c.status)}</span><span>${c.dir > 0 ? 'bullish' : c.dir < 0 ? 'bearish' : 'neutral'}</span><span>${c.confirmed ? 'confirmed' : 'forming'}</span></div>
      <p>${esc(c.detail || '')}</p>
      <div class="ai-inspect-zone"><span>Zone</span><code>${c.bottom?.toFixed?.(4) ?? '—'} → ${c.top?.toFixed?.(4) ?? '—'}</code></div>
      <div class="ai-evidence">${(c.evidence || []).map((x) => `<code>${esc(x)}</code>`).join('')}</div>
      <div class="ai-inspect-actions">
        <button type="button" class="btn-ghost ai-mini" data-ai="inspect-explain">Explain</button>
        <button type="button" class="btn-ghost ai-mini" data-ai="inspect-accept">Accept</button>
        <button type="button" class="btn-ghost ai-mini" data-ai="inspect-hide">Remove</button>
      </div>`;
    const r = box.getBoundingClientRect();
    const w = 280;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, clientX + 14));
    const top = Math.max(8, Math.min(window.innerHeight - (r.height || 220) - 8, clientY + 12));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  }

  hideInspect() {
    const box = this.root?.querySelector('[data-ai="inspect"]');
    if (box) box.hidden = true;
    this.inspectId = null;
  }

  // --- chat -------------------------------------------------------------------

  async sendFromInput() {
    const input = this.root.querySelector('[data-ai="input"]');
    const text = input.value.trim();
    if (!text || this.busy) return;
    input.value = '';
    input.style.height = 'auto';
    await this.ask(text);
  }

  async ask(text) {
    if (this.busy) return;
    this.messages.push({ role: 'user', content: text, at: Date.now() });
    this.renderChat();
    this.busy = true;
    this.setBusy(true);

    const st = await this.checkStatus();
    if (!st.ok) {
      this.messages.push({
        role: 'assistant', at: Date.now(), error: true,
        content: st.code === 'ai_disabled'
          ? 'The AI service is not configured on this server. It needs a local model runtime (Ollama or an OpenAI-compatible server). Nothing was generated, because there is no model to answer.'
          : `The AI model is offline. ${st.error || ''}\n\nNo reply was invented. Start the model runtime and press Retry.`,
      });
      this.busy = false;
      this.setBusy(false);
      this.renderChat();
      return;
    }

    const v = this.getView();
    this.refreshConcepts();
    const ctx = this.includeChart ? this.buildContext() : null;
    let image = null;
    if (this.useImage && st.capabilities?.image && v) image = renderChartSnapshot(v, this.concepts);

    const memories = memory.promptItems({ strategy: this.getStrategy(), query: text, limit: 10 });
    const systemExtra = memories.length
      ? `Known trader memories (JSON; rules marked stale must not be assumed active):\n${JSON.stringify(memories)}`
      : '';

    const pending = { role: 'assistant', pending: true, at: Date.now() };
    this.messages.push(pending);
    this.renderChat();
    this.abort = new AbortController();
    try {
      const out = await api.chat({
        messages: this.messages.filter((m) => !m.pending && !m.error).slice(-20).map((m) => ({ role: m.role, content: m.content })),
        context: ctx,
        image,
        systemExtra,
        signal: this.abort.signal,
      });
      pending.pending = false;
      pending.content = out.text;
      pending.meta = { model: out.model, provider: out.provider, latencyMs: out.latencyMs };
      if (this.voiceMuted === false) this.voice.speak(out.text);
      this.saveConversation();
    } catch (e) {
      pending.pending = false;
      pending.error = true;
      pending.content = e.name === 'AbortError'
        ? 'Stopped.'
        : e.offline
          ? `The model went offline. ${e.message}`
          : `The request failed. ${e.message}`;
    } finally {
      this.busy = false;
      this.abort = null;
      this.setBusy(false);
      this.renderChat();
      this.updateContextText();
    }
  }

  buildContext() {
    const v = this.getView();
    const strategy = this.getStrategy();
    const session = v?.session || null;
    const account = this.getAccount();
    const concepts = this.concepts ? conceptSummary(this.concepts, 28) : null;
    return buildChartContext(v, { account, session, strategy, concepts, maxBars: 240 });
  }

  setBusy(busy) {
    const b = this.root?.querySelector('[data-ai="send"]');
    if (b) b.classList.toggle('busy', busy);
    const mic = this.root?.querySelector('[data-ai="mic"]');
    if (mic) mic.disabled = busy;
  }

  renderChat() {
    const log = this.root?.querySelector('[data-ai="log"]');
    if (!log) return;
    if (!this.messages.length) {
      log.innerHTML = `<div class="ai-welcome">
        <div class="ai-welcome-mark">AI</div>
        <b>Trading assistant</b>
        <p>It reads the candles, timeframe, replay clock, indicators and your drawings — and never predicts a price or invents a statistic.</p>
        <ul>
          <li>“What is the bias on this chart?”</li>
          <li>“Which fair value gaps are still unfilled?”</li>
          <li>“Review my last three trades.”</li>
        </ul>
        <small>Voice works if the browser supports speech recognition.</small>
      </div>`;
      return;
    }
    log.innerHTML = this.messages.map((m, i) => {
      if (m.role === 'user') return `<div class="ai-msg user"><div class="ai-bubble">${mdLite(m.content)}</div></div>`;
      if (m.kind === 'analysis') return `<div class="ai-msg ai"><div class="ai-bubble ai-analysis">${renderAnalysisCard(m.analysis)}</div></div>`;
      const meta = m.meta
        ? `<div class="ai-msg-meta">${esc(m.meta.model || '')}${m.meta.latencyMs ? ` · ${(m.meta.latencyMs / 1000).toFixed(1)}s` : ''}</div>` : '';
      return `<div class="ai-msg ai"><div class="ai-bubble ${m.error ? 'error' : ''}">${m.pending ? '<span class="ai-typing"><i></i><i></i><i></i></span>' : mdLite(m.content || '')}</div>${meta}${m.error ? '<button type="button" class="ai-link" data-ai="retry">Retry</button>' : ''}</div>`;
    }).join('');
    log.scrollTop = log.scrollHeight;
    const last = this.messages[this.messages.length - 1];
    if (last?.error) this._retryText = this.messages.filter((m) => m.role === 'user').at(-1)?.content || '';
  }

  retryLast() {
    if (this._retryText) {
      this.messages = this.messages.filter((m) => !(m.error));
      this.ask(this._retryText);
    }
  }

  quickAction(kind) {
    if (kind === 'analyze') return this.analyzeChart();
    if (kind === 'concepts') return this.ask('List the confirmed concepts on this chart, the unfilled zones and the nearest liquidity levels. Distinguish confirmed from possible and use only the supplied facts.');
    if (kind === 'why') return this.ask('Explain the most important level on this chart and why it matters, using only the supplied context. Say what would invalidate it.');
    if (kind === 't3') return this.ask('Review my last three closed trades from the context. For each one, say what the setup was, whether the risk was inside the plan and what the outcome was. Use only recorded data and say when something is unknown.');
    return null;
  }

  async analyzeChart() {
    if (this.busy) return;
    this.busy = true;
    this.setBusy(true);
    this.messages.push({ role: 'user', content: 'Analyse the current chart.', at: Date.now() });
    this.renderChat();
    const st = await this.checkStatus();
    if (!st.ok) {
      this.messages.push({ role: 'assistant', error: true, content: `The AI model is offline. ${st.error || ''}` });
      this.busy = false; this.setBusy(false); this.renderChat();
      return;
    }
    this.refreshConcepts();
    const v = this.getView();
    const ctx = this.buildContext();
    const image = this.useImage && st.capabilities?.image && v ? renderChartSnapshot(v, this.concepts) : null;
    const pending = { role: 'assistant', pending: true, at: Date.now() };
    this.messages.push(pending);
    this.renderChat();
    try {
      const out = await api.analyze({ context: ctx, image, question: 'Analyse the visible chart. Use confirmed concepts for facts and mark every scenario as possible.' });
      pending.pending = false;
      pending.kind = 'analysis';
      pending.analysis = out.analysis;
      if (this.voiceMuted === false) this.voice.speak(out.analysis.summary);
      api.saveAnalysis({ sessionId: v?.session?.id || null, scope: 'chart', analysis: out.analysis }).catch(() => {});
    } catch (e) {
      pending.pending = false;
      pending.error = true;
      pending.content = e.offline ? `The model went offline. ${e.message}` : `The analysis failed. ${e.message}${e.detail ? ` (${e.detail})` : ''}`;
    } finally {
      this.busy = false; this.setBusy(false); this.renderChat();
    }
  }

  newChat() {
    if (this.messages.some((m) => !m.error)) {
      this.saveConversation();
    }
    this.messages = [];
    this.conversationId = null;
    this.renderChat();
    this.flash('New conversation.');
  }

  saveConversation() {
    if (!this.messages.length) return;
    if (!this.conversationId) this.conversationId = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const v = this.getView();
    api.saveConversation({
      id: this.conversationId,
      title: this.messages.find((m) => m.role === 'user')?.content?.slice(0, 80) || 'Conversation',
      messages: this.messages.filter((m) => !m.pending).map((m) => ({ role: m.role, content: m.content, kind: m.kind || null, at: m.at })),
      context: { symbol: v?.state?.symbol || null, tf: v?.tf?.id || null },
    }).catch(() => { /* offline: the conversation stays in the panel */ });
  }

  // --- voice -------------------------------------------------------------------

  toggleMic() {
    this.root.querySelector('[data-ai="mic"]').classList.toggle('listening', this.voice.listening);
    if (!this.voice.startListening()) this.flash('Speech recognition is not available in this browser.');
  }

  onSpeech(text, { interim }) {
    const input = this.root.querySelector('[data-ai="input"]');
    if (!input) return;
    input.value = text;
    if (!interim) {
      // Commands are handled by onVoiceCommand; plain speech is sent after a short beat.
      setTimeout(() => {
        if (input.value.trim() && !this.busy) this.sendFromInput();
      }, 650);
    }
  }

  onVoiceState(state, detail) {
    const mic = this.root?.querySelector('[data-ai="mic"]');
    if (mic) mic.classList.toggle('listening', state === 'listening');
    if (state === 'speaking') this.root?.classList.add('speaking');
    else this.root?.classList.remove('speaking');
    if (state === 'error' && detail && detail !== 'no-speech') this.flash(`Voice: ${detail}`);
  }

  onVoiceCommand(cmd) {
    const input = this.root.querySelector('[data-ai="input"]');
    if (input) input.value = '';
    if (cmd.type === 'kind-show' || cmd.type === 'kind-hide') {
      const on = cmd.type === 'kind-show';
      this.aiSettings = { ...this.aiSettings, kinds: { ...(this.aiSettings.kinds || {}), [cmd.kind]: on } };
      saveAISettings(this.conceptsView?.state?.symbol, this.aiSettings);
      this.layer?.requestUpdate();
      this.renderKindChips();
      this.flash(`${cmd.kind} ${on ? 'shown' : 'hidden'}.`);
      this.show('concepts');
    } else if (cmd.type === 'hide-all') {
      this.aiSettings = { ...this.aiSettings, hidden: true };
      saveAISettings(this.conceptsView?.state?.symbol, this.aiSettings);
      this.layer?.requestUpdate();
      this.flash('AI drawings hidden. Say “show concepts” to bring them back.');
    } else if (cmd.type === 'show-concepts') {
      this.aiSettings = { ...this.aiSettings, hidden: false };
      saveAISettings(this.conceptsView?.state?.symbol, this.aiSettings);
      this.layer?.requestUpdate();
      this.show('concepts');
    } else if (cmd.type === 'analyze') {
      this.show('chat').then(() => this.analyzeChart());
    } else if (cmd.type === 'tab') {
      this.show(cmd.tab);
    } else if (cmd.type === 'observation-on') {
      this.setObservation(true);
    } else if (cmd.type === 'observation-off') {
      this.setObservation(false);
    } else if (cmd.type === 'clear-chat') {
      this.askConfirm('Clear this conversation?').then((ok) => { if (ok) this.newChat(); });
    } else if (cmd.type === 'clear-memory') {
      this.askConfirm('Forget everything the assistant remembers about you? This cannot be undone.').then((ok) => { if (ok) this.clearMemory(); });
    } else if (cmd.type === 'explain-kind') {
      this.show('chat').then(() => this.ask(`Explain the ${cmd.kind} concepts currently on the chart, using only the supplied context.`));
    } else if (cmd.type === 'remember') {
      this.show('chat').then(() => this.remember({ key: `note.${Date.now().toString(36)}`, kind: 'note', value: cmd.text, importance: 0.6, source: 'voice' }));
    }
  }

  toggleMute() {
    this.voiceMuted = !this.voiceMuted;
    settings.set(VOICE_KEY, this.voiceMuted);
    this.voice.setMuted(this.voiceMuted);
    this.root.querySelector('[data-ai="mute"]').textContent = this.voiceMuted ? 'Unmute voice' : 'Mute voice';
    this.flash(this.voiceMuted ? 'Voice replies muted.' : 'Voice replies on.');
  }

  toggleChip(field, btn) {
    this[field] = !this[field];
    btn.classList.toggle('on', this[field]);
    this.flash(field === 'useImage' ? `Chart snapshot ${this[field] ? 'on' : 'off'} (needs a vision model).` : `Chart context ${this[field] ? 'on' : 'off'}.`);
  }

  // --- memory -------------------------------------------------------------------

  async toggleMemory(force) {
    const box = this.root.querySelector('[data-ai="memory-modal"]');
    this.memoryOpen = force == null ? box.hidden : force;
    box.hidden = !this.memoryOpen;
    if (!this.memoryOpen) return;
    this.resetMemoryForm();
    box.innerHTML = '<div class="ai-memory-card"><div class="ai-empty">Loading memory…</div></div>';
    await memory.load({ force: true });
    this.memoryItems = memory.items;
    this.renderMemory();
  }

  renderMemory() {
    const box = this.root.querySelector('[data-ai="memory-modal"]');
    if (!box || box.hidden) return;
    const stg = this.getStrategy?.();
    const strategyKey = stg?.id || stg?.name || null;
    const staleOf = (m) => {
      if (m.kind !== 'rule' || !strategyKey) return false;
      const owner = m.value?.strategyId || m.value?.strategyName || null;
      return !!(owner && owner !== strategyKey);
    };
    const rows = this.memoryItems.length
      ? this.memoryItems.map((m) => `<div class="ai-memory-item">
          <div class="ai-memory-item-head"><b>${esc(m.key)}</b><span>${esc(m.kind)} · importance ${Number(m.importance).toFixed(2)}</span>${staleOf(m) ? '<span class="ai-stale" title="Written for another strategy; review before trusting it">stale</span>' : ''}<button type="button" class="ai-icon-btn" data-ai="memory-edit" data-key="${esc(m.key)}" title="Edit">✎</button><button type="button" class="ai-icon-btn" data-ai="memory-del" data-key="${esc(m.key)}" title="Delete">${ICON.close}</button></div>
          <code>${esc(typeof m.value === 'string' ? m.value : JSON.stringify(m.value))}</code>
          <small>Updated ${m.updatedAt ? new Date(m.updatedAt).toISOString().slice(0, 10) : '—'}</small>
        </div>`).join('')
      : '<div class="ai-empty">Nothing remembered yet. The assistant only stores what you tell it or what it observes with evidence.</div>';
    box.innerHTML = `<div class="ai-memory-card" role="dialog" aria-label="Assistant memory">
      <div class="ai-memory-head"><div><b>What the assistant remembers</b><small>Profile, rules, behaviour and corrections. Every item can be edited or deleted.</small></div><button type="button" class="ai-icon-btn" data-ai="memory-close">${ICON.close}</button></div>
      <div class="ai-memory-list">${rows}</div>
      <div class="ai-memory-form">
        <div class="ai-memory-form-head"><b data-ai="memory-form-title">Add a memory</b><small data-ai="memory-form-hint">e.g. “I only trade the London session”</small></div>
        <div class="ai-memory-fields">
          <input data-ai="memory-key" placeholder="key (profile.instruments)" aria-label="Memory key">
          <select data-ai="memory-kind" aria-label="Memory kind">
            <option value="profile">profile</option><option value="rule">rule</option><option value="behaviour">behaviour</option><option value="correction">correction</option><option value="outcome">outcome</option><option value="note">note</option>
          </select>
        </div>
        <textarea data-ai="memory-value" rows="2" placeholder="value (JSON or text)" aria-label="Memory value"></textarea>
        <div class="ai-memory-actions"><button type="button" class="btn-ghost ai-mini" data-ai="memory-clear">Forget all</button><button type="button" class="btn-primary ai-mini" data-ai="memory-save">Save memory</button></div>
      </div>
    </div>`;
    if (this.memoryEditingKey) this.fillMemoryForm(this.memoryEditingKey);
  }

  /** Loads an existing memory into the form so it can be corrected rather than duplicated. */
  editMemoryItem(key) {
    const item = this.memoryItems.find((m) => String(m.key) === String(key));
    if (!item) return;
    this.memoryEditingKey = String(key);
    this.fillMemoryForm(key);
  }

  fillMemoryForm(key) {
    const box = this.root.querySelector('[data-ai="memory-modal"]');
    if (!box) return;
    const item = this.memoryItems.find((m) => String(m.key) === String(key));
    if (!item) return;
    box.querySelector('[data-ai="memory-key"]').value = item.key;
    const kind = box.querySelector('[data-ai="memory-kind"]');
    if ([...kind.options].some((o) => o.value === item.kind)) kind.value = item.kind;
    box.querySelector('[data-ai="memory-value"]').value = typeof item.value === 'string' ? item.value : JSON.stringify(item.value, null, 2);
    const title = box.querySelector('[data-ai="memory-form-title"]');
    if (title) title.textContent = `Edit memory · ${item.key}`;
    const hint = box.querySelector('[data-ai="memory-form-hint"]');
    if (hint) hint.textContent = 'Change the value or kind and save. Changing the key renames it.';
    const save = box.querySelector('[data-ai="memory-save"]');
    if (save) save.textContent = 'Update memory';
    box.querySelector('.ai-memory-list')?.scrollTo?.({ top: 0 });
  }

  resetMemoryForm() {
    this.memoryEditingKey = null;
    const box = this.root.querySelector('[data-ai="memory-modal"]');
    if (!box) return;
    const key = box.querySelector('[data-ai="memory-key"]');
    const value = box.querySelector('[data-ai="memory-value"]');
    if (key) key.value = '';
    if (value) value.value = '';
    const title = box.querySelector('[data-ai="memory-form-title"]');
    if (title) title.textContent = 'Add a memory';
    const hint = box.querySelector('[data-ai="memory-form-hint"]');
    if (hint) hint.textContent = 'e.g. “I only trade the London session”';
    const save = box.querySelector('[data-ai="memory-save"]');
    if (save) save.textContent = 'Save memory';
  }

  async saveMemoryForm() {
    const box = this.root.querySelector('[data-ai="memory-modal"]');
    const key = box.querySelector('[data-ai="memory-key"]').value.trim();
    const kind = box.querySelector('[data-ai="memory-kind"]').value;
    const raw = box.querySelector('[data-ai="memory-value"]').value.trim();
    if (!key || !raw) { this.flash('A key and a value are required.'); return; }
    const editing = this.memoryEditingKey;
    let value = raw;
    if (/^[\[{]/.test(raw)) { try { value = JSON.parse(raw); } catch { this.flash('That looks like JSON but does not parse; saved as text.'); } }
    if (kind === 'rule') {
      const stg = this.getStrategy?.();
      const base = typeof value === 'string' ? { text: value } : { ...value };
      value = { ...base, strategyId: stg?.id || null, strategyName: stg?.name || null };
    }
    const saved = await this.remember({ key, kind, value, importance: kind === 'rule' ? 0.9 : 0.7, source: 'user' });
    if (!saved) return;
    if (editing && editing !== key) {
      try { await memory.remove(editing); } catch { /* the new key is what matters */ }
    }
    this.memoryItems = memory.items;
    this.resetMemoryForm();
    this.renderMemory();
    this.flash(editing ? 'Memory updated.' : 'Memory saved.');
  }

  async remember(mem) {
    try {
      const saved = await memory.upsert(mem);
      this.flash('Remembered.');
      return saved;
    } catch (e) {
      this.flash(`Could not save memory: ${e.message}`);
      return null;
    }
  }

  async deleteMemoryItem(key) {
    if (!key) return;
    try { await memory.remove(key); this.memoryItems = memory.items; this.renderMemory(); }
    catch (e) { this.flash(`Could not delete: ${e.message}`); }
  }

  async clearMemory() {
    const ok = await this.askConfirm('Forget every memory? This cannot be undone.');
    if (!ok) return;
    try { await memory.clear(); this.memoryItems = []; this.renderMemory(); this.flash('Memory cleared.'); }
    catch (e) { this.flash(`Could not clear: ${e.message}`); }
  }

  // --- observation ---------------------------------------------------------------

  renderObservationState() {
    if (!this.root) return;
    const st = this.observation.state();
    const r = this.root;
    const active = st.active;
    r.querySelectorAll('[data-ai="obs-dot"], [data-ai="obs-dot2"]').forEach((d) => { d.hidden = !active; });
    const title = r.querySelector('[data-ai="obs-title"]');
    if (title) title.textContent = active ? 'Observation is on' : 'Observation is off';
    const sw = r.querySelector('[data-ai="obs-toggle"]');
    if (sw) sw.setAttribute('aria-checked', String(!!this.observation.settings.enabled));
    const fmt = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');
    const set = (sel, v) => { const el = r.querySelector(`[data-ai="${sel}"]`); if (el) el.textContent = v; };
    set('obs-check', fmt(st.lastCheckAt));
    set('obs-event', fmt(st.lastEventAt));
    set('obs-alert', fmt(st.lastAlertAt));
    const voice = r.querySelector('[data-ai="obs-voice"]');
    if (voice) voice.checked = !!this.observation.settings.voice;
    const notify = r.querySelector('[data-ai="obs-notify"]');
    if (notify) notify.checked = !!this.observation.settings.notifications;
    const rulesEl = r.querySelector('[data-ai="obs-rules"]');
    if (rulesEl) {
      const stg = this.getStrategy();
      const parsed = parseStrategyRules(stg?.rules || null);
      const rules = { ...this.observation.settings, ...parsed.rules };
      rulesEl.innerHTML = `<span>Checks</span><code>risk ≤ ${Number(rules.maxRiskPct) || 2}%</code><code>daily stop ${Number(rules.maxDailyLossR) || 3}R</code><code>pause after ${Number(rules.maxConsecutiveLosses) || 3} losses</code><code>${parsed.source === 'none' ? 'default checks (no strategy rules)' : 'strategy rules'}</code>`;
    }
  }

  toggleObservation() { this.setObservation(!this.observation.settings.enabled); }

  async setObservation(on) {
    if (on) {
      const ok = await this.askConfirm('Turn on continuous observation? It checks trades and the replay clock locally, saves alerts, and never places orders.', { ok: 'Turn on', danger: false });
      if (!ok) return;
      await this.checkStatus(true);
    }
    this.observationSettings = { ...this.observationSettings, enabled: on };
    saveObservationSettings(this.observationSettings);
    this.observation.setSettings({ enabled: on });
    this.renderObservationState();
    this.flash(on ? 'Observation is on.' : 'Observation is off.');
  }

  checkObservationNow(silent = false) {
    if (!this.observation.active) { if (!silent) this.renderObservationState(); return; }
    const v = this.getView();
    const ctx = this.buildContext();
    const stg = this.getStrategy();
    const rules = parseStrategyRules(stg?.rules || null).rules;
    const alerts = this.observation.checkChart(ctx, rules);
    this.observationSettings = { ...this.observationSettings, ...rules };
    if (alerts.some(Boolean)) this.flash('Observation found something. See the list below.');
    this.renderObservationState();
    if (!silent) this.loadObservations();
  }

  async loadObservations() {
    try {
      this.observations = await api.listObservations({ limit: 50 });
    } catch {
      this.observations = [];
    }
    this.renderObservations();
  }

  renderObservations() {
    const host = this.root?.querySelector('[data-ai="obs-list"]');
    if (!host) return;
    if (!this.observations.length) {
      host.innerHTML = '<div class="ai-empty">No observations saved yet. Turn observation on and trade the replay.</div>';
      return;
    }
    host.innerHTML = this.observations.map((o) => `<div class="ai-obs ${o.dismissed ? 'dismissed' : ''}">
      <span class="ai-obs-sev ${esc(o.severity)}"></span>
      <div class="ai-obs-main">
        <b>${esc(o.title)}</b>
        <small>${new Date(o.createdAt).toLocaleString()} · ${esc(o.kind)}</small>
        <p>${esc(o.detail || '')}</p>
        ${o.evidence ? `<details><summary>Evidence</summary><code>${esc(JSON.stringify(o.evidence))}</code></details>` : ''}
        <div class="ai-obs-actions">
          <button type="button" class="ai-link" data-ai="obs-explain" data-id="${esc(o.id)}">Explain</button>
          <button type="button" class="ai-link" data-ai="obs-dismiss" data-id="${esc(o.id)}">${o.dismissed ? 'Dismissed' : 'Dismiss'}</button>
        </div>
      </div>
    </div>`).join('');
  }

  async onObservationAlert(a, st) {
    this.flash(a.title);
    const dot = this.root?.querySelector('.ai-fab-dot');
    if (dot) dot.hidden = false;
    if (st.voice && !this.voiceMuted) this.voice.speak(`${a.title}. ${a.detail || ''}`);
    if (st.notifications && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification('TradeReplay observation', { body: `${a.title}. ${a.detail || ''}`, tag: a.dedupeKey }); } catch { /* ignore */ }
    }
    this.observations = [{ id: null, createdAt: Date.now(), dismissed: false, ...a }, ...this.observations].slice(0, 50);
    this.renderObservations();
    this.renderObservationState();
  }

  explainObservation(id) {
    const o = this.observations.find((x) => x.id === id);
    if (!o) return;
    this.show('chat').then(() => this.ask(`Explain this observation with the evidence supplied. What happened, what rule was involved and what should the trader do differently in the next replay? Observation: ${o.title}. ${o.detail || ''}. Evidence: ${JSON.stringify(o.evidence || {})}`));
  }

  async dismissObservation(id) {
    if (!id) return;
    try { await api.dismissObservation(id); } catch { /* offline */ }
    const o = this.observations.find((x) => x.id === id);
    if (o) o.dismissed = true;
    this.renderObservations();
  }

  async clearObservations() {
    const ok = await this.askConfirm('Delete the observation history? The current session keeps watching.', { ok: 'Clear' });
    if (!ok) return;
    try { await api.clearObservations(); } catch { /* offline */ }
    this.observations = [];
    this.renderObservations();
  }

  // --- trade / replay hooks from the app -------------------------------------------

  notifyTrade(account, trade) {
    if (!this.observation.active) return;
    const v = this.getView();
    const session = v?.session || null;
    const sessionTrades = session ? (this.getSessions().find((s) => s.id === session.id)?.trades || []) : (v?.replayAccount?.trades || []);
    const sorted = [...sessionTrades].sort((a, b) => (a.exitTime || 0) - (b.exitTime || 0));
    const prev = sorted.filter((t) => t.id !== trade.id && (t.exitTime || 0) <= (trade.exitTime || 0)).at(-1) || null;
    const rules = parseStrategyRules(this.getStrategy()?.rules || null).rules;
    this.observation.checkTrade(trade, { sessionTrades }, rules, prev);
    this.renderObservationState();
  }

  notifyReplay(view, event) {
    if (!this.observation.active) return;
    this.observation.noteReplay(event, view);
    if (this.open && (event === 'clock' || event === 'bar' || event === 'start')) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => {
        this.refreshConcepts({ silent: true });
        this.updateContextText();
      }, 350);
    }
  }

  setView(view) {
    this.hideInspect();
    this.ensureLayer();
    this.bindChartPick(view);
    if (view) this.refreshConcepts({ silent: true });
    this.updateContextText();
  }

  // --- suggestions ---------------------------------------------------------------

  analyseTrades(scope = this.analysisScope) {
    this.analysisScope = scope;
    const sessions = this.getSessions() || [];
    const activeId = this.getActiveSessionId?.() || sessions[0]?.id || null;
    const v = this.getView();
    const chartSession = v?.session || null;
    const bars = v?.bars?.length && chartSession && scope === 'session' ? v.bars : null;
    return buildTradeAnalysis({
      sessions,
      scope,
      activeSessionId: chartSession?.id || activeId,
      rulesInput: this.getStrategy()?.rules || null,
      bars,
      tfSec: v?.tf?.sec || null,
    });
  }

  renderSuggestions() {
    const host = this.root?.querySelector('[data-ai="suggestions"]');
    if (!host) return;
    if (this.analysisLoading) host.innerHTML = renderSuggestionsHtml({ loading: true });
    host.innerHTML = renderSuggestionsHtml({
      analysis: this.analysis,
      loading: this.analysisLoading,
      error: this.analysisError,
      scope: this.analysisScope,
      narrative: this.narrative,
      narrativeLoading: this.narrativeLoading,
    });
    bindSuggestions(host, {
      onScope: (scope) => { this.analysisScope = scope; this.refreshAnalysis(); },
      onRefresh: () => this.refreshAnalysis(),
      onNarrate: () => this.writeNarrative(),
    });
  }

  async refreshAnalysis(scope = this.analysisScope) {
    this.analysisScope = scope;
    this.analysisLoading = true;
    this.renderSuggestions();
    try {
      this.analysis = this.analyseTrades(scope);
      this.analysisError = null;
    } catch (e) {
      this.analysis = null;
      this.analysisError = e.message;
    }
    this.analysisLoading = false;
    this.renderSuggestions();
  }

  async writeNarrative() {
    if (!this.analysis || this.narrativeLoading) return;
    const st = await this.checkStatus();
    if (!st.ok) { this.flash('The model is offline; the computed review above is still valid.'); return; }
    this.narrativeLoading = true;
    this.renderSuggestions();
    const compact = {
      sample: this.analysis.sample,
      metrics: {
        winRate: this.analysis.metrics.winRate, profitFactor: this.analysis.metrics.profitFactorLabel,
        expectancy: this.analysis.metrics.expectancy, netPnl: this.analysis.metrics.netPnl,
        maxDdPct: this.analysis.metrics.maxDdPct,
      },
      mistakes: this.analysis.mistakes.map((m) => ({ title: m.title, count: m.sampleSize, pnl: m.pnl, confidence: m.confidence })),
      positives: this.analysis.positives.map((p) => ({ title: p.title, count: p.sampleSize })),
      progress: this.analysis.progress?.direction,
      coverage: this.analysis.coverage,
    };
    try {
      const out = await api.chat({
        messages: [{ role: 'user', content: 'Write a concise, factual review of this trader using only this computed review JSON. Five short paragraphs at most: overall, main leak, main strength, one concrete action, and what the data cannot tell us. Do not invent numbers.' }],
        context: compact,
      });
      this.narrative = out.text;
      if (!this.voiceMuted) this.voice.speak(out.text);
    } catch (e) {
      this.flash(`Could not write the narrative: ${e.message}`);
    } finally {
      this.narrativeLoading = false;
      this.renderSuggestions();
    }
  }

  // --- misc -----------------------------------------------------------------------

  flash(msg) {
    const el = this.root?.querySelector('.ai-flash');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(this._flashTimer);
    this._flashTimer = setTimeout(() => el.classList.remove('on'), 3200);
  }

  /** Seeded once by index.js so flashes are visible above the panel. */
  ensureFlash() {
    if (!this.root || this.root.querySelector('.ai-flash')) return;
    const el = document.createElement('div');
    el.className = 'ai-flash';
    this.root.append(el);
  }
}

function renderAnalysisCard(a) {
  if (!a) return '<div class="ai-empty">No analysis.</div>';
  const biasCls = a.bias === 'bullish' ? 'up' : a.bias === 'bearish' ? 'down' : '';
  const conf = Math.round((a.confidence || 0) * 100);
  return `<div class="ai-analysis-card">
    <div class="ai-analysis-head"><span class="ai-tag">Structured analysis</span><span class="ai-bias ${biasCls}">${esc(a.bias)} · ${conf}% confidence</span></div>
    <p>${mdLite(a.summary)}</p>
    ${a.confirmed?.length ? `<div class="ai-analysis-sec"><b>Confirmed</b><ul>${a.confirmed.map((x) => `<li><strong>${esc(x.concept)}</strong> — ${esc(x.detail)}${x.price != null ? ` <code>${Number(x.price).toFixed(4)}</code>` : ''}</li>`).join('')}</ul></div>` : ''}
    ${a.possible?.length ? `<div class="ai-analysis-sec warn"><b>Possible, not confirmed</b><ul>${a.possible.map((x) => `<li><strong>${esc(x.scenario)}</strong> — ${esc(x.detail)}</li>`).join('')}</ul></div>` : ''}
    ${a.levels?.length ? `<div class="ai-analysis-sec"><b>Levels</b><div class="ai-rule-chips">${a.levels.map((l) => `<code>${Number(l.price).toFixed(4)} ${esc(l.kind)}</code>`).join('')}</div></div>` : ''}
    ${a.risks?.length ? `<div class="ai-analysis-sec"><b>Risks</b><ul>${a.risks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${a.watchNext?.length ? `<div class="ai-analysis-sec"><b>Watch next</b><ul>${a.watchNext.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
  </div>`;
}
